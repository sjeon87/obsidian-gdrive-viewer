import { loadPdfJs, setIcon } from "obsidian";
import type { ParsedPdfContent, SlidesLayoutMode } from "../types.ts";

interface PdfViewport {
  width: number;
  height: number;
}

interface PdfRenderTask {
  promise: Promise<void>;
  cancel?: () => void;
}

interface PdfPageProxy {
  getViewport(params: { scale: number }): PdfViewport;
  render(params: {
    canvasContext: CanvasRenderingContext2D;
    viewport: PdfViewport;
  }): PdfRenderTask;
}

interface PdfDocumentProxy {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfPageProxy>;
  destroy(): Promise<void> | void;
}

interface PdfJsLib {
  getDocument(params: { data: Uint8Array }): {
    promise: Promise<PdfDocumentProxy>;
  };
}

export interface PdfRendererOptions {
  initialLayoutMode: SlidesLayoutMode;
  onLayoutModeChange?: (mode: SlidesLayoutMode) => void;
}

/**
 * Renders PDF documents and exported Google Slides decks using Obsidian's built-in PDF.js (`loadPdfJs`).
 * Works natively on Desktop, iOS, and Android with zero extra bundle bloat.
 */
export class PdfRenderer {
  private container: HTMLElement;
  private payload: ParsedPdfContent;
  private layoutMode: SlidesLayoutMode;
  private onLayoutModeChange?: (mode: SlidesLayoutMode) => void;

  private pdfDoc: PdfDocumentProxy | null = null;
  private currentPage = 1;
  private zoomFactor = 1.0;
  private showNotes = false;
  private disposed = false;

  private stageEl: HTMLElement | null = null;
  private pageCounterEl: HTMLElement | null = null;
  private zoomLabelEl: HTMLElement | null = null;
  private layoutBtnEl: HTMLButtonElement | null = null;
  private notesPanelEl: HTMLElement | null = null;
  private activeRenderTask: PdfRenderTask | null = null;
  private observer: IntersectionObserver | null = null;
  private keydownHandler: ((e: KeyboardEvent) => void) | null = null;
  private resizeObserver: ResizeObserver | null = null;

  constructor(
    container: HTMLElement,
    payload: ParsedPdfContent,
    options: PdfRendererOptions,
  ) {
    this.container = container;
    this.payload = payload;
    this.layoutMode = payload.isPresentation ? options.initialLayoutMode : "scroll";
    this.onLayoutModeChange = options.onLayoutModeChange;
  }

  async render(): Promise<void> {
    this.container.empty();
    this.container.addClass("gdrive-pdf-viewer");
    if (this.payload.isPresentation) {
      this.container.addClass("is-presentation");
    }

    const loadingEl = this.container.createDiv({
      cls: "gdrive-loading-inline",
      text: "Initializing renderer…",
    });

    try {
      const pdfjsLib = (await loadPdfJs()) as PdfJsLib;
      if (this.disposed) return;

      // Copy bytes so PDF.js worker transfer does not detach cached Uint8Array
      const bytesCopy = new Uint8Array(this.payload.bytes);
      const task = pdfjsLib.getDocument({ data: bytesCopy });
      this.pdfDoc = await task.promise;
      if (this.disposed) {
        await this.pdfDoc.destroy();
        this.pdfDoc = null;
        return;
      }
    } catch (err) {
      loadingEl.remove();
      const msg = err instanceof Error ? err.message : String(err);
      this.container.createDiv({
        cls: "gdrive-error-inline",
        text: `Failed to render PDF/Slides: ${msg}`,
      });
      return;
    }

    loadingEl.remove();
    this.buildChrome();
    await this.renderStage();
  }

  private buildChrome(): void {
    const subbar = this.container.createDiv({ cls: "gdrive-subbar" });

    // Layout mode toggle (Deck vs Scroll)
    const layoutBtn = subbar.createEl("button", {
      cls: "gdrive-btn gdrive-btn-sm",
      attr: { type: "button", title: "Toggle Single Slide Deck vs Continuous Scroll" },
    });
    this.layoutBtnEl = layoutBtn;
    this.updateLayoutButton();
    layoutBtn.addEventListener("click", () => {
      this.layoutMode = this.layoutMode === "deck" ? "scroll" : "deck";
      this.updateLayoutButton();
      if (this.payload.isPresentation) {
        this.onLayoutModeChange?.(this.layoutMode);
      }
      void this.renderStage();
    });

    // Prev / Counter / Next (visible & active in deck mode)
    const navGroup = subbar.createDiv({ cls: "gdrive-btn-group" });
    const prevBtn = navGroup.createEl("button", {
      cls: "gdrive-btn gdrive-btn-sm",
      attr: { type: "button", title: "Previous page / slide" },
    });
    setIcon(prevBtn, "chevron-left");
    prevBtn.addEventListener("click", () => this.stepPage(-1));

    this.pageCounterEl = navGroup.createSpan({
      cls: "gdrive-page-counter",
      text: `1 / ${this.pdfDoc?.numPages ?? 1}`,
    });

    const nextBtn = navGroup.createEl("button", {
      cls: "gdrive-btn gdrive-btn-sm",
      attr: { type: "button", title: "Next page / slide" },
    });
    setIcon(nextBtn, "chevron-right");
    nextBtn.addEventListener("click", () => this.stepPage(1));

    // Zoom controls
    const zoomGroup = subbar.createDiv({ cls: "gdrive-btn-group" });
    const zoomOutBtn = zoomGroup.createEl("button", {
      cls: "gdrive-btn gdrive-btn-sm",
      text: "-",
      attr: { type: "button", title: "Zoom out" },
    });
    this.zoomLabelEl = zoomGroup.createSpan({
      cls: "gdrive-zoom-label",
      text: `${Math.round(this.zoomFactor * 100)}%`,
    });
    const zoomInBtn = zoomGroup.createEl("button", {
      cls: "gdrive-btn gdrive-btn-sm",
      text: "+",
      attr: { type: "button", title: "Zoom in" },
    });

    zoomOutBtn.addEventListener("click", () => this.adjustZoom(-0.2));
    zoomInBtn.addEventListener("click", () => this.adjustZoom(0.2));

    subbar.createDiv({ cls: "gdrive-spacer" });

    // Optional Text/Speaker notes toggle
    if (this.payload.notesText && this.payload.notesText.trim().length > 0) {
      const notesBtn = subbar.createEl("button", {
        cls: "gdrive-btn gdrive-btn-sm",
        attr: { type: "button", title: "Toggle slide text / speaker notes" },
      });
      const iconSpan = notesBtn.createSpan({ cls: "gdrive-btn-icon" });
      setIcon(iconSpan, "file-text");
      notesBtn.createSpan({ text: "Outline" });
      notesBtn.addEventListener("click", () => {
        this.showNotes = !this.showNotes;
        notesBtn.toggleClass("is-active", this.showNotes);
        this.notesPanelEl?.toggleClass("is-hidden", !this.showNotes);
      });
    }

    const bodyWrap = this.container.createDiv({ cls: "gdrive-pdf-body" });
    this.stageEl = bodyWrap.createDiv({
      cls: "gdrive-pdf-stage",
      attr: { tabindex: "0" },
    });

    if (this.payload.notesText && this.payload.notesText.trim().length > 0) {
      this.notesPanelEl = bodyWrap.createDiv({
        cls: "gdrive-notes-panel is-hidden",
      });
      this.notesPanelEl.createEl("h4", { text: "Slide Text & Notes" });
      this.notesPanelEl.createEl("pre", {
        cls: "gdrive-notes-pre",
        text: this.payload.notesText.trim(),
      });
    }

    // Touch swipe left/right support for mobile slides
    let touchStartX = 0;
    let touchStartY = 0;
    this.stageEl.addEventListener(
      "touchstart",
      (e: TouchEvent) => {
        if (this.layoutMode !== "deck" || e.touches.length !== 1) return;
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
      },
      { passive: true },
    );
    this.stageEl.addEventListener(
      "touchend",
      (e: TouchEvent) => {
        if (this.layoutMode !== "deck" || e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0].clientX - touchStartX;
        const dy = e.changedTouches[0].clientY - touchStartY;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.3) {
          this.stepPage(dx < 0 ? 1 : -1);
        }
      },
      { passive: true },
    );

    // Keyboard navigation when stage is focused
    this.keydownHandler = (e: KeyboardEvent) => {
      if (this.layoutMode !== "deck") return;
      if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {
        e.preventDefault();
        this.stepPage(1);
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        this.stepPage(-1);
      } else if (e.key === "Home") {
        e.preventDefault();
        this.goToPage(1);
      } else if (e.key === "End" && this.pdfDoc) {
        e.preventDefault();
        this.goToPage(this.pdfDoc.numPages);
      }
    };
    this.stageEl.addEventListener("keydown", this.keydownHandler);

    // Re-fit slide cleanly on container resize (e.g. mobile rotation or split pane resize)
    let resizeTimer: number | null = null;
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.disposed) return;
        if (resizeTimer !== null) window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => {
          if (!this.disposed && this.layoutMode === "deck") {
            void this.renderDeckSlide();
          }
        }, 180);
      });
      this.resizeObserver.observe(this.stageEl);
    }
  }

  private updateLayoutButton(): void {
    if (!this.layoutBtnEl) return;
    this.layoutBtnEl.empty();
    const iconSpan = this.layoutBtnEl.createSpan({ cls: "gdrive-btn-icon" });
    setIcon(iconSpan, this.layoutMode === "deck" ? "presentation" : "scroll-text");
    this.layoutBtnEl.createSpan({
      text: this.layoutMode === "deck" ? "Deck" : "Scroll",
    });
  }

  private stepPage(delta: number): void {
    if (!this.pdfDoc) return;
    this.goToPage(this.currentPage + delta);
  }

  private goToPage(page: number): void {
    if (!this.pdfDoc) return;
    const clamped = Math.max(1, Math.min(this.pdfDoc.numPages, page));
    if (clamped === this.currentPage && this.layoutMode === "deck") return;
    this.currentPage = clamped;
    this.updateCounter();

    if (this.layoutMode === "deck") {
      void this.renderDeckSlide();
    } else if (this.stageEl) {
      const target = this.stageEl.querySelector(
        `[data-page-number="${clamped}"]`,
      ) as HTMLElement | null;
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  private adjustZoom(delta: number): void {
    this.zoomFactor = Math.max(0.5, Math.min(2.4, Math.round((this.zoomFactor + delta) * 10) / 10));
    if (this.zoomLabelEl) {
      this.zoomLabelEl.textContent = `${Math.round(this.zoomFactor * 100)}%`;
    }
    void this.renderStage();
  }

  private updateCounter(): void {
    if (this.pageCounterEl && this.pdfDoc) {
      this.pageCounterEl.textContent = `${this.currentPage} / ${this.pdfDoc.numPages}`;
    }
  }

  private async renderStage(): Promise<void> {
    if (!this.stageEl || !this.pdfDoc || this.disposed) return;

    this.observer?.disconnect();
    this.observer = null;
    this.activeRenderTask?.cancel?.();
    this.activeRenderTask = null;

    this.stageEl.empty();
    this.stageEl.toggleClass("is-deck-mode", this.layoutMode === "deck");
    this.stageEl.toggleClass("is-scroll-mode", this.layoutMode === "scroll");
    this.updateCounter();

    if (this.layoutMode === "deck") {
      await this.renderDeckSlide();
    } else {
      this.renderContinuousScroll();
    }
  }

  private async renderDeckSlide(): Promise<void> {
    if (!this.stageEl || !this.pdfDoc || this.disposed) return;

    this.activeRenderTask?.cancel?.();
    this.activeRenderTask = null;

    const stage = this.stageEl;
    stage.empty();

    const frame = stage.createDiv({ cls: "gdrive-slide-frame" });
    const canvas = frame.createEl("canvas", { cls: "gdrive-pdf-canvas" });

    // Tap left/right edges on mobile or desktop for easy navigation
    frame.addEventListener("click", (e: MouseEvent) => {
      const rect = frame.getBoundingClientRect();
      const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
      if (relX < 0.25) {
        this.stepPage(-1);
      } else if (relX > 0.75) {
        this.stepPage(1);
      }
    });

    await this.renderPageIntoCanvas(this.currentPage, canvas, true);

    // Compact slide filmstrip dots / numbers at bottom
    if (this.pdfDoc && this.pdfDoc.numPages > 1) {
      const strip = stage.createDiv({ cls: "gdrive-slide-strip" });
      const total = this.pdfDoc.numPages;
      for (let p = 1; p <= total; p++) {
        const pill = strip.createEl("button", {
          cls: "gdrive-slide-pill",
          text: String(p),
          attr: { type: "button" },
        });
        if (p === this.currentPage) pill.addClass("is-active");
        pill.addEventListener("click", () => this.goToPage(p));
      }
    }
  }

  private renderContinuousScroll(): void {
    if (!this.stageEl || !this.pdfDoc) return;
    const stage = this.stageEl;
    const total = this.pdfDoc.numPages;

    const placeholders: HTMLElement[] = [];
    for (let p = 1; p <= total; p++) {
      const pageWrap = stage.createDiv({
        cls: "gdrive-pdf-page-wrap",
        attr: { "data-page-number": String(p) },
      });
      pageWrap.createDiv({
        cls: "gdrive-pdf-page-label",
        text: this.payload.isPresentation ? `Slide ${p} / ${total}` : `Page ${p} / ${total}`,
      });
      const canvas = pageWrap.createEl("canvas", { cls: "gdrive-pdf-canvas" });
      canvas.setAttr("data-rendered", "0");
      placeholders.push(pageWrap);
    }

    if (typeof IntersectionObserver !== "undefined") {
      this.observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const wrap = entry.target as HTMLElement;
            const pageNum = Number.parseInt(
              wrap.getAttribute("data-page-number") ?? "1",
              10,
            );
            this.currentPage = pageNum;
            this.updateCounter();

            const canvas = wrap.querySelector("canvas") as HTMLCanvasElement | null;
            if (canvas && canvas.getAttribute("data-rendered") !== "1") {
              canvas.setAttribute("data-rendered", "1");
              void this.renderPageIntoCanvas(pageNum, canvas, false);
            }
          }
        },
        { root: stage, rootMargin: "300px 0px" },
      );

      for (const el of placeholders) {
        this.observer.observe(el);
      }
    } else {
      // Fallback: render first 15 pages immediately
      const limit = Math.min(total, 15);
      for (let p = 1; p <= limit; p++) {
        const canvas = placeholders[p - 1].querySelector("canvas") as HTMLCanvasElement | null;
        if (canvas) {
          void this.renderPageIntoCanvas(p, canvas, false);
        }
      }
    }
  }

  private async renderPageIntoCanvas(
    pageNum: number,
    canvas: HTMLCanvasElement,
    fitHeight: boolean,
  ): Promise<void> {
    if (!this.pdfDoc || !this.stageEl || this.disposed) return;

    try {
      const page = await this.pdfDoc.getPage(pageNum);
      if (this.disposed) return;

      const baseViewport = page.getViewport({ scale: 1 });
      const availableWidth = Math.max(260, this.stageEl.clientWidth - 28);
      const availableHeight = Math.max(220, this.stageEl.clientHeight - 72);

      let cssScale = availableWidth / baseViewport.width;
      if (fitHeight && availableHeight > 220) {
        cssScale = Math.min(cssScale, availableHeight / baseViewport.height);
      }
      cssScale = Math.max(0.25, cssScale * this.zoomFactor);

      // Clamp DPR and max pixel dimensions to protect iOS WKWebView canvas memory
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const maxDim = 2400;
      let renderScale = cssScale * dpr;
      const projectedW = baseViewport.width * renderScale;
      const projectedH = baseViewport.height * renderScale;
      if (projectedW > maxDim || projectedH > maxDim) {
        const shrink = maxDim / Math.max(projectedW, projectedH);
        renderScale *= shrink;
      }

      const renderViewport = page.getViewport({ scale: renderScale });
      const cssWidth = Math.round(baseViewport.width * cssScale);
      const cssHeight = Math.round(baseViewport.height * cssScale);

      canvas.width = Math.max(1, Math.floor(renderViewport.width));
      canvas.height = Math.max(1, Math.floor(renderViewport.height));
      canvas.style.width = `${cssWidth}px`;
      canvas.style.height = `${cssHeight}px`;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      const task = page.render({ canvasContext: ctx, viewport: renderViewport });
      if (fitHeight) {
        this.activeRenderTask = task;
      }
      await task.promise;
    } catch (err) {
      // Ignore expected cancellation when flipping slides rapidly
      const name = err instanceof Error ? err.name : "";
      if (name !== "RenderingCancelledException") {
        console.error("[gdrive-viewer] PDF page render error:", err);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.observer?.disconnect();
    this.observer = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.activeRenderTask?.cancel?.();
    this.activeRenderTask = null;
    if (this.stageEl && this.keydownHandler) {
      this.stageEl.removeEventListener("keydown", this.keydownHandler);
    }
    this.keydownHandler = null;
    if (this.pdfDoc) {
      void Promise.resolve(this.pdfDoc.destroy()).catch(() => undefined);
      this.pdfDoc = null;
    }
    this.stageEl = null;
  }
}
