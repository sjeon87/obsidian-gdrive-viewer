import { Notice, setIcon } from "obsidian";
import type { DocsThemeMode, ParsedDocContent } from "../types.ts";
import {
  htmlToMarkdown,
  sanitizeDocumentHtml,
  scopeGoogleDocsCss,
} from "../utils/html-sanitizer.ts";

export interface DocRendererOptions {
  initialThemeMode: DocsThemeMode;
  onThemeModeChange?: (mode: DocsThemeMode) => void;
}

export class DocRenderer {
  private container: HTMLElement;
  private doc: ParsedDocContent;
  private themeMode: DocsThemeMode;
  private fontScale = 100;
  private onThemeModeChange?: (mode: DocsThemeMode) => void;

  private contentHostEl: HTMLElement | null = null;
  private paperStyleEl: HTMLStyleElement | null = null;
  private zoomLabelEl: HTMLElement | null = null;
  private themeBtnEl: HTMLButtonElement | null = null;

  constructor(
    container: HTMLElement,
    doc: ParsedDocContent,
    options: DocRendererOptions,
  ) {
    this.container = container;
    this.doc = doc;
    this.themeMode = options.initialThemeMode;
    this.onThemeModeChange = options.onThemeModeChange;
  }

  render(): void {
    this.container.empty();
    this.container.addClass("gdrive-doc-viewer");

    // Sub-toolbar for Docs reading controls
    const subbar = this.container.createDiv({ cls: "gdrive-subbar" });

    // Theme vs Paper mode toggle
    const themeBtn = subbar.createEl("button", {
      cls: "gdrive-btn gdrive-btn-sm",
      attr: { type: "button", title: "Toggle Obsidian theme vs original white paper" },
    });
    this.themeBtnEl = themeBtn;
    themeBtn.addEventListener("click", () => {
      this.themeMode = this.themeMode === "theme" ? "paper" : "theme";
      this.applyThemeMode();
      this.onThemeModeChange?.(this.themeMode);
    });

    // Font zoom controls
    const zoomGroup = subbar.createDiv({ cls: "gdrive-btn-group" });
    const decBtn = zoomGroup.createEl("button", {
      cls: "gdrive-btn gdrive-btn-sm",
      text: "A-",
      attr: { type: "button", title: "Decrease text size" },
    });
    this.zoomLabelEl = zoomGroup.createSpan({
      cls: "gdrive-zoom-label",
      text: `${this.fontScale}%`,
    });
    const incBtn = zoomGroup.createEl("button", {
      cls: "gdrive-btn gdrive-btn-sm",
      text: "A+",
      attr: { type: "button", title: "Increase text size" },
    });

    decBtn.addEventListener("click", () => this.adjustZoom(-10));
    incBtn.addEventListener("click", () => this.adjustZoom(10));

    // Spacer
    subbar.createDiv({ cls: "gdrive-spacer" });

    // Copy as Markdown
    const copyMdBtn = subbar.createEl("button", {
      cls: "gdrive-btn gdrive-btn-sm",
      attr: { type: "button", title: "Copy document text as Markdown" },
    });
    const copyIcon = copyMdBtn.createSpan({ cls: "gdrive-btn-icon" });
    setIcon(copyIcon, "clipboard-copy");
    copyMdBtn.createSpan({ text: "Copy MD" });
    copyMdBtn.addEventListener("click", async () => {
      const md = htmlToMarkdown(this.doc.bodyHtml);
      try {
        await navigator.clipboard.writeText(md);
        new Notice("Copied document as Markdown");
      } catch {
        new Notice("Failed to copy to clipboard");
      }
    });

    // Scrollable reading stage
    const scrollArea = this.container.createDiv({ cls: "gdrive-doc-scroll" });
    const pageEl = scrollArea.createDiv({ cls: "gdrive-doc-content" });
    this.contentHostEl = pageEl;

    // Scoped Google Docs CSS (applied only in paper mode so dark mode stays high-contrast)
    if (this.doc.stylesCss.trim()) {
      const scoped = scopeGoogleDocsCss(
        this.doc.stylesCss,
        ".gdrive-doc-content.gdrive-doc-paper",
      );
      if (scoped) {
        const styleEl = document.createElement("style");
        styleEl.textContent = scoped;
        scrollArea.prepend(styleEl);
        this.paperStyleEl = styleEl;
      }
    }

    // Sanitize and adopt DOM cleanly using DOMParser
    const safeHtml = sanitizeDocumentHtml(this.doc.bodyHtml);
    const parsed = new DOMParser().parseFromString(safeHtml, "text/html");
    const fragment = document.createDocumentFragment();
    while (parsed.body.firstChild) {
      fragment.appendChild(document.adoptNode(parsed.body.firstChild));
    }
    pageEl.appendChild(fragment);

    this.applyThemeMode();
    this.applyZoom();
  }

  private adjustZoom(delta: number): void {
    this.fontScale = Math.max(70, Math.min(180, this.fontScale + delta));
    this.applyZoom();
  }

  private applyZoom(): void {
    if (this.zoomLabelEl) {
      this.zoomLabelEl.textContent = `${this.fontScale}%`;
    }
    if (this.contentHostEl) {
      this.contentHostEl.style.fontSize = `${this.fontScale}%`;
    }
  }

  private applyThemeMode(): void {
    if (this.contentHostEl) {
      this.contentHostEl.toggleClass("gdrive-doc-paper", this.themeMode === "paper");
      this.contentHostEl.toggleClass("gdrive-doc-theme", this.themeMode === "theme");
    }
    if (this.themeBtnEl) {
      this.themeBtnEl.empty();
      const iconSpan = this.themeBtnEl.createSpan({ cls: "gdrive-btn-icon" });
      setIcon(iconSpan, this.themeMode === "paper" ? "sun" : "moon");
      this.themeBtnEl.createSpan({
        text: this.themeMode === "paper" ? "Paper" : "Theme",
      });
    }
    if (this.paperStyleEl) {
      this.paperStyleEl.disabled = this.themeMode !== "paper";
    }
  }

  dispose(): void {
    this.contentHostEl = null;
    this.paperStyleEl = null;
  }
}
