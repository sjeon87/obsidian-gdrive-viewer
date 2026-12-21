import { Notice, setIcon } from "obsidian";
import type { DocsThemeMode, ParsedDocContent } from "../types.ts";
import {
  inlineGoogleDocsStyles,
  sanitizeDocumentHtml,
} from "../utils/html-sanitizer.ts";
import { convertHtmlToMarkdown } from "../utils/markdown-converter.ts";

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
    copyMdBtn.addEventListener("click", () => {
      void this.copyAsMarkdown();
    });

    // Scrollable reading stage
    const scrollArea = this.container.createDiv({ cls: "gdrive-doc-scroll" });
    const pageEl = scrollArea.createDiv({ cls: "gdrive-doc-content" });
    this.contentHostEl = pageEl;

    this.applyThemeMode();
    this.applyZoom();
  }

  private renderDocumentBody(): void {
    if (!this.contentHostEl) return;
    this.contentHostEl.empty();

    // Strip forced text/background colors in Theme mode so dark/light themes stay readable without !important
    const stripColors = this.themeMode === "theme";
    const sanitized = sanitizeDocumentHtml(this.doc.bodyHtml, { stripColors });
    const styledHtml = this.doc.stylesCss.trim()
      ? inlineGoogleDocsStyles(sanitized, this.doc.stylesCss, { stripColors })
      : sanitized;

    const parsed = new DOMParser().parseFromString(styledHtml, "text/html");
    const fragment = createFragment();
    while (parsed.body.firstChild) {
      fragment.appendChild(this.container.doc.adoptNode(parsed.body.firstChild));
    }
    this.contentHostEl.appendChild(fragment);
  }

  private async copyAsMarkdown(): Promise<void> {
    const { markdown } = convertHtmlToMarkdown(this.doc.bodyHtml, {
      stylesCss: this.doc.stylesCss,
      extractImages: false,
    });
    try {
      await navigator.clipboard.writeText(markdown);
      new Notice("Copied document as Markdown");
    } catch {
      new Notice("Failed to copy to clipboard");
    }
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
      this.contentHostEl.setCssProps({
        "--gdrive-font-size": `${this.fontScale}%`,
      });
    }
  }

  private applyThemeMode(): void {
    if (this.contentHostEl) {
      this.contentHostEl.toggleClass("gdrive-doc-paper", this.themeMode === "paper");
      this.contentHostEl.toggleClass("gdrive-doc-theme", this.themeMode === "theme");
      this.renderDocumentBody();
    }
    if (this.themeBtnEl) {
      this.themeBtnEl.empty();
      const iconSpan = this.themeBtnEl.createSpan({ cls: "gdrive-btn-icon" });
      setIcon(iconSpan, this.themeMode === "paper" ? "sun" : "moon");
      this.themeBtnEl.createSpan({
        text: this.themeMode === "paper" ? "Paper" : "Theme",
      });
    }
  }

  dispose(): void {
    this.contentHostEl = null;
  }
}
