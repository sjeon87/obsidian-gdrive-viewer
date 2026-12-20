import { setIcon } from "obsidian";
import type {
  ParsedPptxDeck,
  PptxSlide,
  SlidesLayoutMode,
} from "../types.ts";

export interface SlideRendererOptions {
  initialLayoutMode: SlidesLayoutMode;
  onLayoutModeChange?: (mode: SlidesLayoutMode) => void;
}

/**
 * Interactive Slide Deck renderer for uploaded PowerPoint (.pptx) files on Google Drive.
 * Supports Single Slide Deck mode (with touch swipe + keyboard nav) and Continuous Scroll mode.
 */
export class PptxSlideRenderer {
  private container: HTMLElement;
  private deck: ParsedPptxDeck;
  private layoutMode: SlidesLayoutMode;
  private onLayoutModeChange?: (mode: SlidesLayoutMode) => void;

  private currentIndex = 0;
  private showNotes = false;

  private stageEl: HTMLElement | null = null;
  private counterEl: HTMLElement | null = null;
  private layoutBtnEl: HTMLButtonElement | null = null;
  private notesEl: HTMLElement | null = null;
  private keydownHandler: ((e: KeyboardEvent) => void) | null = null;

  constructor(
    container: HTMLElement,
    deck: ParsedPptxDeck,
    options: SlideRendererOptions,
  ) {
    this.container = container;
    this.deck = deck;
    this.layoutMode = options.initialLayoutMode;
    this.onLayoutModeChange = options.onLayoutModeChange;
  }

  render(): void {
    this.container.empty();
    this.container.addClass("gdrive-pptx-viewer");

    if (this.deck.slides.length === 0) {
      this.container.createDiv({
        cls: "gdrive-empty-state",
        text: "This presentation contains no readable slides.",
      });
      return;
    }

    const subbar = this.container.createDiv({ cls: "gdrive-subbar" });

    const layoutBtn = subbar.createEl("button", {
      cls: "gdrive-btn gdrive-btn-sm",
      attr: { type: "button", title: "Toggle Deck vs Scroll view" },
    });
    this.layoutBtnEl = layoutBtn;
    this.updateLayoutButton();
    layoutBtn.addEventListener("click", () => {
      this.layoutMode = this.layoutMode === "deck" ? "scroll" : "deck";
      this.updateLayoutButton();
      this.onLayoutModeChange?.(this.layoutMode);
      this.renderStage();
    });

    const navGroup = subbar.createDiv({ cls: "gdrive-btn-group" });
    const prevBtn = navGroup.createEl("button", {
      cls: "gdrive-btn gdrive-btn-sm",
      attr: { type: "button", title: "Previous slide" },
    });
    setIcon(prevBtn, "chevron-left");
    prevBtn.addEventListener("click", () => this.stepSlide(-1));

    this.counterEl = navGroup.createSpan({
      cls: "gdrive-page-counter",
      text: `1 / ${this.deck.slides.length}`,
    });

    const nextBtn = navGroup.createEl("button", {
      cls: "gdrive-btn gdrive-btn-sm",
      attr: { type: "button", title: "Next slide" },
    });
    setIcon(nextBtn, "chevron-right");
    nextBtn.addEventListener("click", () => this.stepSlide(1));

    subbar.createDiv({ cls: "gdrive-spacer" });

    const hasAnyNotes = this.deck.slides.some((s) => Boolean(s.notes));
    if (hasAnyNotes) {
      const notesBtn = subbar.createEl("button", {
        cls: "gdrive-btn gdrive-btn-sm",
        attr: { type: "button", title: "Toggle speaker notes" },
      });
      const iconSpan = notesBtn.createSpan({ cls: "gdrive-btn-icon" });
      setIcon(iconSpan, "sticky-note");
      notesBtn.createSpan({ text: "Notes" });
      notesBtn.addEventListener("click", () => {
        this.showNotes = !this.showNotes;
        notesBtn.toggleClass("is-active", this.showNotes);
        this.updateNotesPanel();
      });
    }

    const body = this.container.createDiv({ cls: "gdrive-pdf-body" });
    this.stageEl = body.createDiv({
      cls: "gdrive-pptx-stage",
      attr: { tabindex: "0" },
    });
    this.notesEl = body.createDiv({ cls: "gdrive-notes-panel is-hidden" });

    // Mobile swipe navigation
    let startX = 0;
    let startY = 0;
    this.stageEl.addEventListener(
      "touchstart",
      (e: TouchEvent) => {
        if (this.layoutMode !== "deck" || e.touches.length !== 1) return;
        startX = e.touches[0].clientX;
        startY = e.touches[0].clientY;
      },
      { passive: true },
    );
    this.stageEl.addEventListener(
      "touchend",
      (e: TouchEvent) => {
        if (this.layoutMode !== "deck" || e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0].clientX - startX;
        const dy = e.changedTouches[0].clientY - startY;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.3) {
          this.stepSlide(dx < 0 ? 1 : -1);
        }
      },
      { passive: true },
    );

    this.keydownHandler = (e: KeyboardEvent) => {
      if (this.layoutMode !== "deck") return;
      if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {
        e.preventDefault();
        this.stepSlide(1);
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        this.stepSlide(-1);
      }
    };
    this.stageEl.addEventListener("keydown", this.keydownHandler);

    this.renderStage();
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

  private stepSlide(delta: number): void {
    this.goToSlide(this.currentIndex + delta);
  }

  private goToSlide(index: number): void {
    const clamped = Math.max(0, Math.min(this.deck.slides.length - 1, index));
    this.currentIndex = clamped;
    this.updateCounter();
    if (this.layoutMode === "deck") {
      this.renderStage();
    } else if (this.stageEl) {
      const target = this.stageEl.querySelector(
        `[data-slide-index="${clamped}"]`,
      ) as HTMLElement | null;
      target?.scrollIntoView({ behavior: "smooth", block: "start" });
      this.updateNotesPanel();
    }
  }

  private updateCounter(): void {
    if (this.counterEl) {
      this.counterEl.textContent = `${this.currentIndex + 1} / ${this.deck.slides.length}`;
    }
  }

  private updateNotesPanel(): void {
    if (!this.notesEl) return;
    this.notesEl.toggleClass("is-hidden", !this.showNotes);
    if (!this.showNotes) return;
    this.notesEl.empty();
    const slide = this.deck.slides[this.currentIndex];
    this.notesEl.createEl("h4", {
      text: `Slide ${this.currentIndex + 1} Notes`,
    });
    this.notesEl.createEl("pre", {
      cls: "gdrive-notes-pre",
      text: slide?.notes?.trim() || "(No speaker notes on this slide)",
    });
  }

  private renderStage(): void {
    if (!this.stageEl) return;
    this.stageEl.empty();
    this.stageEl.toggleClass("is-deck-mode", this.layoutMode === "deck");
    this.stageEl.toggleClass("is-scroll-mode", this.layoutMode === "scroll");
    this.updateCounter();

    const ratio =
      this.deck.slideWidthEmu > 0 && this.deck.slideHeightEmu > 0
        ? this.deck.slideWidthEmu / this.deck.slideHeightEmu
        : 16 / 9;

    if (this.layoutMode === "deck") {
      const slide = this.deck.slides[this.currentIndex];
      if (slide) {
        this.stageEl.appendChild(this.buildSlideCard(slide, ratio));
      }

      if (this.deck.slides.length > 1) {
        const strip = this.stageEl.createDiv({ cls: "gdrive-slide-strip" });
        this.deck.slides.forEach((s, idx) => {
          const pill = strip.createEl("button", {
            cls: "gdrive-slide-pill",
            text: String(s.index),
            attr: { type: "button", title: s.title ?? `Slide ${s.index}` },
          });
          if (idx === this.currentIndex) pill.addClass("is-active");
          pill.addEventListener("click", () => this.goToSlide(idx));
        });
      }
    } else {
      this.deck.slides.forEach((slide, idx) => {
        const wrap = this.stageEl!.createDiv({
          cls: "gdrive-pptx-scroll-item",
          attr: { "data-slide-index": String(idx) },
        });
        wrap.createDiv({
          cls: "gdrive-pdf-page-label",
          text: `Slide ${slide.index}${slide.title ? ` — ${slide.title}` : ""}`,
        });
        wrap.appendChild(this.buildSlideCard(slide, ratio));
        if (slide.notes) {
          const notes = wrap.createDiv({ cls: "gdrive-pptx-inline-notes" });
          notes.createEl("strong", { text: "Notes: " });
          notes.createSpan({ text: slide.notes });
        }
      });
    }

    this.updateNotesPanel();
  }

  private buildSlideCard(slide: PptxSlide, aspectRatio: number): HTMLElement {
    const card = document.createElement("div");
    card.className = "gdrive-pptx-card";
    card.style.aspectRatio = String(Math.round(aspectRatio * 1000) / 1000);
    if (slide.backgroundColor) {
      card.style.backgroundColor = slide.backgroundColor;
    }

    const inner = document.createElement("div");
    inner.className = "gdrive-pptx-card-content";
    card.appendChild(inner);

    if (slide.elements.length === 0) {
      const empty = document.createElement("div");
      empty.className = "gdrive-empty-state";
      empty.textContent = `Slide ${slide.index}`;
      inner.appendChild(empty);
      return card;
    }

    for (const el of slide.elements) {
      if (el.type === "text" && el.paragraphs) {
        const box = document.createElement("div");
        box.className = "gdrive-pptx-text-box";
        for (const para of el.paragraphs) {
          const p = document.createElement("p");
          p.className = "gdrive-pptx-para";
          if (para.isBullet) {
            p.classList.add("is-bullet");
            p.style.marginLeft = `${(para.level + 1) * 1.1}em`;
          }
          if (para.align) {
            p.style.textAlign = para.align;
          }
          for (const run of para.runs) {
            if (run.text === "\n") {
              p.appendChild(document.createElement("br"));
              continue;
            }
            const span = document.createElement("span");
            span.textContent = run.text;
            if (run.bold) span.style.fontWeight = "700";
            if (run.italic) span.style.fontStyle = "italic";
            if (run.underline) span.style.textDecoration = "underline";
            if (run.color) span.style.color = run.color;
            if (run.fontSizePt) {
              const scaled = Math.max(11, Math.min(34, Math.round(run.fontSizePt * 0.72)));
              span.style.fontSize = `${scaled}px`;
            }
            p.appendChild(span);
          }
          box.appendChild(p);
        }
        inner.appendChild(box);
      } else if (el.type === "image" && el.imageDataUrl) {
        const imgWrap = document.createElement("div");
        imgWrap.className = "gdrive-pptx-img-wrap";
        const img = document.createElement("img");
        img.src = el.imageDataUrl;
        img.alt = el.imageAlt ?? "Slide image";
        img.className = "gdrive-pptx-img";
        imgWrap.appendChild(img);
        inner.appendChild(imgWrap);
      } else if (el.type === "table" && el.tableRows) {
        const tblWrap = document.createElement("div");
        tblWrap.className = "gdrive-docx-table-wrap";
        const tbl = document.createElement("table");
        tbl.className = "gdrive-docx-table";
        el.tableRows.forEach((row, rIdx) => {
          const tr = document.createElement("tr");
          for (const cellText of row) {
            const cell = document.createElement(rIdx === 0 ? "th" : "td");
            cell.textContent = cellText;
            tr.appendChild(cell);
          }
          tbl.appendChild(tr);
        });
        tblWrap.appendChild(tbl);
        inner.appendChild(tblWrap);
      }
    }

    return card;
  }

  dispose(): void {
    if (this.stageEl && this.keydownHandler) {
      this.stageEl.removeEventListener("keydown", this.keydownHandler);
    }
    this.keydownHandler = null;
    this.stageEl = null;
  }
}
