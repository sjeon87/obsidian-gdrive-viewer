import { Notice, Platform, setIcon } from "obsidian";
import type {
  GDriveViewerSettings,
  GoogleDocKind,
  LoadedDocumentResult,
  ParsedGoogleDriveUrl,
  ViewerRenderMode,
} from "../types.ts";
import { DriveError, type GoogleDriveClient } from "../api/drive-client.ts";
import type { GoogleAuthManager } from "../auth/google-auth.ts";
import type { DocumentCache } from "../utils/cache.ts";
import type { ConvertTarget } from "../utils/note-exporter.ts";
import { buildBrowserUrl } from "../utils/url-parser.ts";
import { DocRenderer } from "./doc-renderer.ts";
import { SheetRenderer } from "./sheet-renderer.ts";
import { PdfRenderer } from "./pdf-renderer.ts";
import { PptxSlideRenderer } from "./slide-renderer.ts";
import { EmbedRenderer } from "./embed-renderer.ts";

export interface ViewerControllerDeps {
  driveClient: GoogleDriveClient;
  auth: GoogleAuthManager;
  cache: DocumentCache<LoadedDocumentResult>;
  getSettings: () => GDriveViewerSettings;
  saveSettings: () => Promise<void>;
  openSettings: () => void;
  openInNewTab?: (parsed: ParsedGoogleDriveUrl, title?: string) => void;
  createShortcut?: (parsed: ParsedGoogleDriveUrl, title?: string) => Promise<void>;
  convertToMarkdown?: (target: ConvertTarget) => Promise<void>;
}

export interface ViewerControllerOptions {
  parsedUrl: ParsedGoogleDriveUrl;
  fallbackTitle?: string;
  initialMode?: ViewerRenderMode;
  preferredSheetName?: string;
  /** Vault path of the opened .gdoc/.gsheet/.gslides file, if any. */
  sourceFilePath?: string;
  compact?: boolean;
  onTitleResolved?: (title: string) => void;
}

interface DisposableRenderer {
  dispose(): void;
}

const KIND_LABELS: Record<GoogleDocKind, { label: string; icon: string; badgeClass: string }> = {
  document: { label: "Docs", icon: "file-text", badgeClass: "is-doc" },
  spreadsheet: { label: "Sheets", icon: "sheet", badgeClass: "is-sheet" },
  presentation: { label: "Slides", icon: "presentation", badgeClass: "is-slide" },
  pdf: { label: "PDF", icon: "file", badgeClass: "is-pdf" },
  unknown: { label: "Drive", icon: "hard-drive", badgeClass: "is-drive" },
};

/**
 * Shared viewer orchestrator used across FileView (.gdoc/.gsheet/.gslides),
 * ItemView (URL tabs), and ```gdrive Markdown code blocks.
 */
export class ViewerController {
  private container: HTMLElement;
  private deps: ViewerControllerDeps;
  private options: ViewerControllerOptions;

  private activeMode: "native" | "pdf" | "embed";
  private resolvedKind: GoogleDocKind;
  private resolvedTitle: string;
  private activeRenderer: DisposableRenderer | null = null;
  private lastLoadedResult: LoadedDocumentResult | null = null;
  private isConverting = false;
  private disposed = false;
  private loadSequence = 0;

  private badgeEl: HTMLElement | null = null;
  private titleEl: HTMLElement | null = null;
  private bodyEl: HTMLElement | null = null;
  private convertBtnEl: HTMLButtonElement | null = null;
  private modeButtons = new Map<"native" | "pdf" | "embed", HTMLButtonElement>();

  constructor(
    container: HTMLElement,
    deps: ViewerControllerDeps,
    options: ViewerControllerOptions,
  ) {
    this.container = container;
    this.deps = deps;
    this.options = options;
    this.resolvedKind = options.parsedUrl.kind;
    this.resolvedTitle = options.fallbackTitle || "Google Drive Document";

    const requested = options.initialMode ?? deps.getSettings().defaultRenderMode;
    this.activeMode = this.resolveInitialActiveMode(requested, options.parsedUrl);
  }

  private resolveInitialActiveMode(
    requested: ViewerRenderMode,
    parsed: ParsedGoogleDriveUrl,
  ): "native" | "pdf" | "embed" {
    if (requested === "embed") return "embed";
    if (requested === "pdf") return "pdf";
    if (requested === "native") return "native";
    // "auto": published presentations use embed by default; everything else starts native
    if (parsed.isPublished && parsed.kind === "presentation") {
      return "embed";
    }
    return "native";
  }

  async mount(): Promise<void> {
    this.container.empty();
    this.container.addClass("gdrive-viewer-root");
    if (this.options.compact) {
      this.container.addClass("is-compact");
    }

    this.buildToolbar();
    this.bodyEl = this.container.createDiv({ cls: "gdrive-viewer-body" });
    await this.loadAndRender(false);
  }

  async refresh(): Promise<void> {
    this.deps.cache.deleteByPrefix(`${this.options.parsedUrl.fileId}:`);
    this.lastLoadedResult = null;
    await this.loadAndRender(true);
  }

  async convertToMarkdown(): Promise<void> {
    if (!this.deps.convertToMarkdown || this.isConverting) return;
    this.isConverting = true;
    this.convertBtnEl?.setAttr("disabled", "true");
    this.convertBtnEl?.addClass("is-busy");
    try {
      const parsedWithKind: ParsedGoogleDriveUrl = {
        ...this.options.parsedUrl,
        kind: this.resolvedKind,
      };
      await this.deps.convertToMarkdown({
        parsedUrl: parsedWithKind,
        fallbackTitle: this.resolvedTitle,
        loadedResult: this.lastLoadedResult ?? undefined,
        sourceFilePath: this.options.sourceFilePath,
      });
    } finally {
      this.isConverting = false;
      this.convertBtnEl?.removeAttribute("disabled");
      this.convertBtnEl?.removeClass("is-busy");
    }
  }

  private buildToolbar(): void {
    const toolbar = this.container.createDiv({ cls: "gdrive-toolbar" });

    // Left: badge + title
    const left = toolbar.createDiv({ cls: "gdrive-toolbar-left" });
    this.badgeEl = left.createSpan({ cls: "gdrive-kind-badge" });
    this.titleEl = left.createSpan({
      cls: "gdrive-toolbar-title",
      text: this.resolvedTitle,
      attr: { title: this.resolvedTitle },
    });
    this.updateHeaderMeta();

    // Right: mode switcher + actions
    const right = toolbar.createDiv({ cls: "gdrive-toolbar-right" });

    const modeGroup = right.createDiv({ cls: "gdrive-mode-switch" });
    this.modeButtons.clear();
    const modes: Array<{ key: "native" | "pdf" | "embed"; label: string }> = [
      { key: "native", label: "Native" },
      { key: "pdf", label: "PDF" },
      { key: "embed", label: "Embed" },
    ];
    for (const m of modes) {
      const btn = modeGroup.createEl("button", {
        cls: "gdrive-mode-btn",
        text: m.label,
        attr: { type: "button" },
      });
      btn.addEventListener("click", () => {
        if (this.activeMode === m.key) return;
        this.activeMode = m.key;
        this.updateModeButtons();
        void this.loadAndRender(false);
      });
      this.modeButtons.set(m.key, btn);
    }
    this.updateModeButtons();

    // Refresh
    const refreshBtn = right.createEl("button", {
      cls: "gdrive-icon-btn",
      attr: { type: "button", title: "Refresh document", "aria-label": "Refresh document" },
    });
    setIcon(refreshBtn, "refresh-cw");
    refreshBtn.addEventListener("click", () => void this.refresh());

    // Expand to full tab (shown in inline code blocks)
    if (this.options.compact && this.deps.openInNewTab) {
      const expandBtn = right.createEl("button", {
        cls: "gdrive-icon-btn",
        attr: { type: "button", title: "Open in full Obsidian tab", "aria-label": "Open in tab" },
      });
      setIcon(expandBtn, "maximize-2");
      expandBtn.addEventListener("click", () => {
        this.deps.openInNewTab?.(this.options.parsedUrl, this.resolvedTitle);
      });
    }

    // Convert to Markdown note
    if (this.deps.convertToMarkdown) {
      const convertBtn = right.createEl("button", {
        cls: "gdrive-icon-btn",
        attr: {
          type: "button",
          title: "Convert to Markdown note",
          "aria-label": "Convert to Markdown note",
        },
      });
      setIcon(convertBtn, "file-down");
      convertBtn.addEventListener("click", () => {
        void this.convertToMarkdown();
      });
      this.convertBtnEl = convertBtn;
    }

    // Create shortcut file (.gdoc/.gsheet/.gslides)
    if (this.deps.createShortcut && !this.options.compact) {
      const shortcutBtn = right.createEl("button", {
        cls: "gdrive-icon-btn",
        attr: {
          type: "button",
          title: "Save .gdoc/.gsheet/.gslides shortcut in vault",
          "aria-label": "Save shortcut in vault",
        },
      });
      setIcon(shortcutBtn, "bookmark-plus");
      shortcutBtn.addEventListener("click", () => {
        const parsedWithKind: ParsedGoogleDriveUrl = {
          ...this.options.parsedUrl,
          kind: this.resolvedKind,
        };
        void this.deps.createShortcut?.(parsedWithKind, this.resolvedTitle);
      });
    }

    // Copy link
    const copyBtn = right.createEl("button", {
      cls: "gdrive-icon-btn",
      attr: { type: "button", title: "Copy Google Drive URL", "aria-label": "Copy URL" },
    });
    setIcon(copyBtn, "link");
    copyBtn.addEventListener("click", () => {
      void (async () => {
        try {
          await navigator.clipboard.writeText(buildBrowserUrl(this.options.parsedUrl));
          new Notice("Copied Google Drive link");
        } catch {
          new Notice("Failed to copy link");
        }
      })();
    });

    // Open in external browser / Google Drive app
    const extBtn = right.createEl("button", {
      cls: "gdrive-icon-btn",
      attr: {
        type: "button",
        title: "Open in browser / Google Drive",
        "aria-label": "Open in browser",
      },
    });
    setIcon(extBtn, "external-link");
    extBtn.addEventListener("click", () => {
      window.open(buildBrowserUrl(this.options.parsedUrl), "_blank");
    });
  }

  private updateHeaderMeta(): void {
    const info = KIND_LABELS[this.resolvedKind] ?? KIND_LABELS.unknown;
    if (this.badgeEl) {
      this.badgeEl.empty();
      this.badgeEl.className = `gdrive-kind-badge ${info.badgeClass}`;
      const iconSpan = this.badgeEl.createSpan({ cls: "gdrive-btn-icon" });
      setIcon(iconSpan, info.icon);
      this.badgeEl.createSpan({ text: info.label });
    }
    if (this.titleEl) {
      this.titleEl.textContent = this.resolvedTitle;
      this.titleEl.setAttr("title", this.resolvedTitle);
    }
  }

  private updateModeButtons(): void {
    for (const [mode, btn] of this.modeButtons.entries()) {
      btn.toggleClass("is-active", mode === this.activeMode);
    }
  }

  private disposeActiveRenderer(): void {
    if (this.activeRenderer) {
      this.activeRenderer.dispose();
      this.activeRenderer = null;
    }
  }

  private async loadAndRender(bypassCache: boolean): Promise<void> {
    if (!this.bodyEl || this.disposed) return;

    const seq = ++this.loadSequence;
    this.disposeActiveRenderer();
    this.bodyEl.empty();

    if (this.activeMode === "embed") {
      const embed = new EmbedRenderer(this.bodyEl, this.options.parsedUrl, {
        resolvedKind: this.resolvedKind,
        onSwitchNative: () => {
          this.activeMode = "native";
          this.updateModeButtons();
          void this.loadAndRender(false);
        },
      });
      embed.render();
      this.activeRenderer = embed;
      return;
    }

    // Loading state
    const loader = this.bodyEl.createDiv({ cls: "gdrive-loading" });
    loader.createDiv({ cls: "gdrive-spinner" });
    loader.createDiv({
      cls: "gdrive-loading-text",
      text: this.deps.auth.isSignedIn()
        ? "Loading document from Google Drive…"
        : "Fetching public document…",
    });

    const forcePdf = this.activeMode === "pdf";
    const cacheKey = `${this.options.parsedUrl.fileId}:${forcePdf ? "pdf" : "native"}:${this.deps.auth.isSignedIn() ? "auth" : "pub"}`;
    const ttlMs = Math.max(0, this.deps.getSettings().cacheTtlMinutes) * 60_000;

    try {
      let result: LoadedDocumentResult | undefined = bypassCache
        ? undefined
        : this.deps.cache.get(cacheKey);

      if (!result) {
        result = await this.deps.driveClient.loadDocument(this.options.parsedUrl, {
          forcePdf,
          fallbackTitle: this.resolvedTitle,
        });
        if (ttlMs > 0) {
          this.deps.cache.set(cacheKey, result, ttlMs);
        }
      }

      if (this.disposed || seq !== this.loadSequence || !this.bodyEl) return;

      this.lastLoadedResult = result;
      this.resolvedKind = result.resolvedKind;
      const newTitle =
        result.metadata?.name || result.payload.title || this.resolvedTitle;
      if (newTitle && newTitle !== this.resolvedTitle) {
        this.resolvedTitle = newTitle;
        this.options.onTitleResolved?.(newTitle);
      }
      this.updateHeaderMeta();

      this.bodyEl.empty();
      await this.mountPayloadRenderer(result);
    } catch (err) {
      if (this.disposed || seq !== this.loadSequence || !this.bodyEl) return;
      this.renderErrorState(err);
    }
  }

  private async mountPayloadRenderer(result: LoadedDocumentResult): Promise<void> {
    if (!this.bodyEl) return;
    const settings = this.deps.getSettings();
    const payload = result.payload;

    switch (payload.kind) {
      case "html-doc": {
        const renderer = new DocRenderer(this.bodyEl, payload, {
          initialThemeMode: settings.docsThemeMode,
          onThemeModeChange: (mode) => {
            settings.docsThemeMode = mode;
            void this.deps.saveSettings();
          },
        });
        renderer.render();
        this.activeRenderer = renderer;
        break;
      }

      case "spreadsheet": {
        const renderer = new SheetRenderer(this.bodyEl, payload, {
          initialGid: this.options.parsedUrl.gid,
          initialSheetName: this.options.preferredSheetName,
          rowBatchSize: settings.sheetRowBatchSize,
        });
        renderer.render();
        this.activeRenderer = renderer;
        break;
      }

      case "pptx-deck": {
        const renderer = new PptxSlideRenderer(this.bodyEl, payload, {
          initialLayoutMode: settings.slidesLayoutMode,
          onLayoutModeChange: (mode) => {
            settings.slidesLayoutMode = mode;
            void this.deps.saveSettings();
          },
        });
        renderer.render();
        this.activeRenderer = renderer;
        break;
      }

      case "pdf": {
        const renderer = new PdfRenderer(this.bodyEl, payload, {
          initialLayoutMode: settings.slidesLayoutMode,
          onLayoutModeChange: (mode) => {
            settings.slidesLayoutMode = mode;
            void this.deps.saveSettings();
          },
        });
        this.activeRenderer = renderer;
        await renderer.render();
        break;
      }
    }
  }

  private renderErrorState(err: unknown): void {
    if (!this.bodyEl) return;
    this.bodyEl.empty();

    const isDriveErr = err instanceof DriveError;
    const code = isDriveErr ? err.code : "NETWORK_ERROR";
    const message = err instanceof Error ? err.message : String(err);

    const card = this.bodyEl.createDiv({ cls: "gdrive-error-card" });
    const iconEl = card.createDiv({ cls: "gdrive-error-icon" });
    setIcon(iconEl, code === "AUTH_REQUIRED" ? "lock" : "alert-circle");

    const titleText =
      code === "AUTH_REQUIRED"
        ? "Sign in to view this private document"
        : code === "ACCESS_DENIED"
          ? "Access denied"
          : code === "NOT_FOUND"
            ? "Document not found"
            : code === "EXPORT_TOO_LARGE"
              ? "Document exceeds 10 MB export limit"
              : "Could not load document";

    card.createEl("h3", { text: titleText });
    card.createEl("p", { cls: "gdrive-error-msg", text: message });

    if (code === "AUTH_REQUIRED" && Platform.isMobileApp) {
      card.createEl("p", {
        cls: "gdrive-error-hint",
        text: "Mobile browsers block Google login inside iframes. Connect Google Drive OAuth once in plugin settings to view all private Docs, Sheets, and Slides natively on iOS & Android.",
      });
    }

    const actions = card.createDiv({ cls: "gdrive-error-actions" });

    if (code === "AUTH_REQUIRED" || code === "ACCESS_DENIED") {
      const settingsBtn = actions.createEl("button", {
        cls: "mod-cta",
        text: this.deps.auth.isSignedIn()
          ? "Check Google Account Settings"
          : "Connect Google Drive",
        attr: { type: "button" },
      });
      settingsBtn.addEventListener("click", () => this.deps.openSettings());
    }

    const embedBtn = actions.createEl("button", {
      cls: "gdrive-btn",
      text: "Try Embed View",
      attr: { type: "button" },
    });
    embedBtn.addEventListener("click", () => {
      this.activeMode = "embed";
      this.updateModeButtons();
      void this.loadAndRender(false);
    });

    const retryBtn = actions.createEl("button", {
      cls: "gdrive-btn",
      text: "Retry",
      attr: { type: "button" },
    });
    retryBtn.addEventListener("click", () => void this.refresh());

    const extBtn = actions.createEl("button", {
      cls: "gdrive-btn",
      text: "Open in Browser",
      attr: { type: "button" },
    });
    extBtn.addEventListener("click", () => {
      window.open(buildBrowserUrl(this.options.parsedUrl), "_blank");
    });
  }

  dispose(): void {
    this.disposed = true;
    this.disposeActiveRenderer();
    this.lastLoadedResult = null;
    this.convertBtnEl = null;
    this.modeButtons.clear();
    this.bodyEl = null;
  }
}
