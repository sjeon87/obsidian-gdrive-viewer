import { type App, Modal, Notice, setIcon } from "obsidian";
import type { DriveFileMetadata, ParsedGoogleDriveUrl } from "../types.ts";
import type { GoogleDriveClient } from "../api/drive-client.ts";
import type { GoogleAuthManager } from "../auth/google-auth.ts";
import type { ConvertTarget } from "../utils/note-exporter.ts";
import { buildBrowserUrl, mimeTypeToKind } from "../utils/url-parser.ts";

type CategoryFilter = "all" | "document" | "spreadsheet" | "presentation" | "pdf";

export interface DriveBrowserCallbacks {
  onOpenInTab: (parsed: ParsedGoogleDriveUrl, title?: string) => void;
  onInsertEmbed: (parsed: ParsedGoogleDriveUrl, title?: string) => void;
  onInsertLink: (parsed: ParsedGoogleDriveUrl, title: string) => void;
  onCreateShortcut: (parsed: ParsedGoogleDriveUrl, title?: string) => Promise<void>;
  onConvertToMarkdown: (target: ConvertTarget) => Promise<void>;
  onConvertManyToMarkdown: (targets: ConvertTarget[]) => Promise<void>;
  onOpenSettings: () => void;
  onOpenUrlModal: () => void;
  hasActiveEditor: () => boolean;
}

export class DriveBrowserModal extends Modal {
  private readonly driveClient: GoogleDriveClient;
  private readonly auth: GoogleAuthManager;
  private readonly callbacks: DriveBrowserCallbacks;

  private category: CategoryFilter = "all";
  private query = "";
  private listEl: HTMLElement | null = null;
  private selectionBarEl: HTMLElement | null = null;
  private selectedFiles = new Map<string, DriveFileMetadata>();
  private currentFiles: DriveFileMetadata[] = [];
  private searchTimer: number | null = null;
  private loadSeq = 0;

  constructor(
    app: App,
    driveClient: GoogleDriveClient,
    auth: GoogleAuthManager,
    callbacks: DriveBrowserCallbacks,
  ) {
    super(app);
    this.driveClient = driveClient;
    this.auth = auth;
    this.callbacks = callbacks;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("gdrive-modal gdrive-browser-modal");

    const header = contentEl.createDiv({ cls: "gdrive-browser-header" });
    header.createEl("h2", { text: "Google Drive Documents" });
    const email = this.auth.getSignedInEmail();
    if (email) {
      header.createSpan({ cls: "gdrive-account-pill", text: email });
    }

    if (!this.auth.isSignedIn()) {
      const card = contentEl.createDiv({ cls: "gdrive-error-card" });
      card.createEl("h3", { text: "Sign in to browse your Google Drive" });
      card.createEl("p", {
        cls: "gdrive-error-msg",
        text: "Connect your Google account in plugin settings to search and open private Google Docs, Sheets, Slides, and Office files on both desktop and mobile.",
      });
      const actions = card.createDiv({ cls: "gdrive-error-actions" });
      const connectBtn = actions.createEl("button", {
        cls: "mod-cta",
        text: "Open Plugin Settings",
        attr: { type: "button" },
      });
      connectBtn.addEventListener("click", () => {
        this.close();
        this.callbacks.onOpenSettings();
      });

      const urlBtn = actions.createEl("button", {
        cls: "gdrive-btn",
        text: "Open Public URL Instead",
        attr: { type: "button" },
      });
      urlBtn.addEventListener("click", () => {
        this.close();
        this.callbacks.onOpenUrlModal();
      });
      return;
    }

    // Search input
    const searchRow = contentEl.createDiv({ cls: "gdrive-browser-search" });
    const searchInput = searchRow.createEl("input", {
      cls: "gdrive-browser-search-input",
      attr: {
        type: "search",
        placeholder: "Search Docs, Sheets, Slides, .docx, .xlsx, .pptx…",
      },
    });
    searchInput.addEventListener("input", () => {
      this.query = searchInput.value;
      if (this.searchTimer !== null) window.clearTimeout(this.searchTimer);
      this.searchTimer = window.setTimeout(() => void this.fetchFiles(), 280);
    });

    // Category filter tabs
    const filterRow = contentEl.createDiv({ cls: "gdrive-browser-filters" });
    const categories: Array<{ id: CategoryFilter; label: string }> = [
      { id: "all", label: "All" },
      { id: "document", label: "Docs / Word" },
      { id: "spreadsheet", label: "Sheets / Excel" },
      { id: "presentation", label: "Slides / PPT" },
      { id: "pdf", label: "PDF" },
    ];
    const filterButtons: HTMLButtonElement[] = [];
    for (const cat of categories) {
      const btn = filterRow.createEl("button", {
        cls: "gdrive-filter-pill",
        text: cat.label,
        attr: { type: "button" },
      });
      if (cat.id === this.category) btn.addClass("is-active");
      btn.addEventListener("click", () => {
        this.category = cat.id;
        filterButtons.forEach((b) => b.removeClass("is-active"));
        btn.addClass("is-active");
        void this.fetchFiles();
      });
      filterButtons.push(btn);
    }

    this.listEl = contentEl.createDiv({ cls: "gdrive-browser-list" });
    this.selectionBarEl = contentEl.createDiv({
      cls: "gdrive-browser-selection-bar is-hidden",
    });
    void this.fetchFiles();
    window.setTimeout(() => searchInput.focus(), 30);
  }

  private async fetchFiles(): Promise<void> {
    if (!this.listEl) return;
    const seq = ++this.loadSeq;
    this.listEl.empty();
    this.listEl.createDiv({
      cls: "gdrive-loading-inline",
      text: "Searching Google Drive…",
    });

    try {
      const files = await this.driveClient.listDocuments({
        query: this.query,
        category: this.category,
        pageSize: 40,
      });
      if (seq !== this.loadSeq || !this.listEl) return;
      this.renderFiles(files);
    } catch (err) {
      if (seq !== this.loadSeq || !this.listEl) return;
      this.listEl.empty();
      const msg = err instanceof Error ? err.message : String(err);
      this.listEl.createDiv({
        cls: "gdrive-error-inline",
        text: `Failed to list files: ${msg}`,
      });
    }
  }

  private buildConvertTarget(file: DriveFileMetadata): ConvertTarget {
    const kind = mimeTypeToKind(file.mimeType);
    const parsed: ParsedGoogleDriveUrl = {
      fileId: file.id,
      kind,
      isPublished: false,
      originalUrl:
        file.webViewLink ||
        buildBrowserUrl({
          fileId: file.id,
          kind,
          isPublished: false,
          originalUrl: "",
        }),
    };
    return {
      parsedUrl: parsed,
      fallbackTitle: file.name,
      metadata: file,
    };
  }

  private renderFiles(files: DriveFileMetadata[]): void {
    if (!this.listEl) return;
    this.listEl.empty();
    this.currentFiles = files;

    if (files.length === 0) {
      this.listEl.createDiv({
        cls: "gdrive-empty-state",
        text: "No matching documents found.",
      });
      this.updateSelectionBar();
      return;
    }

    const canInsert = this.callbacks.hasActiveEditor();

    for (const file of files) {
      const target = this.buildConvertTarget(file);
      const parsed = target.parsedUrl;
      const kind = parsed.kind;
      const isSelected = this.selectedFiles.has(file.id);

      const row = this.listEl.createDiv({
        cls: `gdrive-browser-row${isSelected ? " is-selected" : ""}`,
      });

      const checkbox = row.createEl("input", {
        cls: "gdrive-browser-checkbox",
        attr: {
          type: "checkbox",
          "aria-label": `Select ${file.name}`,
        },
      });
      checkbox.checked = isSelected;
      checkbox.addEventListener("click", (e) => {
        e.stopPropagation();
      });
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) {
          this.selectedFiles.set(file.id, file);
          row.addClass("is-selected");
        } else {
          this.selectedFiles.delete(file.id);
          row.removeClass("is-selected");
        }
        this.updateSelectionBar();
      });

      const mainArea = row.createDiv({ cls: "gdrive-browser-row-main" });
      const iconBadge = mainArea.createSpan({
        cls: `gdrive-kind-dot is-${kind}`,
      });
      setIcon(
        iconBadge,
        kind === "spreadsheet"
          ? "sheet"
          : kind === "presentation"
            ? "presentation"
            : kind === "pdf"
              ? "file"
              : "file-text",
      );

      const textWrap = mainArea.createDiv({ cls: "gdrive-browser-row-text" });
      textWrap.createDiv({ cls: "gdrive-browser-row-name", text: file.name });

      const metaParts: string[] = [formatMimeShortLabel(file.mimeType)];
      if (file.modifiedTime) {
        metaParts.push(formatShortDate(file.modifiedTime));
      }
      if (file.owners?.[0]?.displayName) {
        metaParts.push(file.owners[0].displayName);
      }
      textWrap.createDiv({
        cls: "gdrive-browser-row-meta",
        text: metaParts.join(" · "),
      });

      mainArea.addEventListener("click", () => {
        this.close();
        this.callbacks.onOpenInTab(parsed, file.name);
      });

      const actions = row.createDiv({ cls: "gdrive-browser-row-actions" });

      if (canInsert) {
        const embedBtn = actions.createEl("button", {
          cls: "gdrive-icon-btn",
          attr: { type: "button", title: "Insert ```gdrive embed at cursor" },
        });
        setIcon(embedBtn, "code-2");
        embedBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.close();
          this.callbacks.onInsertEmbed(parsed, file.name);
        });

        const linkBtn = actions.createEl("button", {
          cls: "gdrive-icon-btn",
          attr: { type: "button", title: "Insert Markdown link at cursor" },
        });
        setIcon(linkBtn, "link");
        linkBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.close();
          this.callbacks.onInsertLink(parsed, file.name);
        });
      }

      const convertBtn = actions.createEl("button", {
        cls: "gdrive-icon-btn",
        attr: {
          type: "button",
          title: "Convert to Markdown note",
          "aria-label": "Convert to Markdown note",
        },
      });
      setIcon(convertBtn, "file-down");
      convertBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.close();
        void this.callbacks.onConvertToMarkdown(target).catch(() => {
          // Exporter displays error notice
        });
      });

      const shortcutBtn = actions.createEl("button", {
        cls: "gdrive-icon-btn",
        attr: { type: "button", title: "Save .gdoc/.gsheet/.gslides shortcut in vault" },
      });
      setIcon(shortcutBtn, "bookmark-plus");
      shortcutBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.close();
        void this.callbacks.onCreateShortcut(parsed, file.name).catch((err) => {
          new Notice(`Failed to save shortcut: ${String(err)}`);
        });
      });
    }

    this.updateSelectionBar();
  }

  private updateSelectionBar(): void {
    if (!this.selectionBarEl) return;
    const count = this.selectedFiles.size;
    this.selectionBarEl.empty();

    if (count === 0) {
      this.selectionBarEl.addClass("is-hidden");
      return;
    }

    this.selectionBarEl.removeClass("is-hidden");
    this.selectionBarEl.createSpan({
      cls: "gdrive-browser-selection-count",
      text: `${count} ${count === 1 ? "file" : "files"} selected`,
    });

    const actions = this.selectionBarEl.createDiv({
      cls: "gdrive-browser-selection-actions",
    });

    const allVisibleSelected =
      this.currentFiles.length > 0 &&
      this.currentFiles.every((f) => this.selectedFiles.has(f.id));

    if (this.currentFiles.length > 0 && !allVisibleSelected) {
      const selectAllBtn = actions.createEl("button", {
        cls: "gdrive-btn gdrive-btn-sm",
        text: "Select all shown",
        attr: { type: "button" },
      });
      selectAllBtn.addEventListener("click", () => {
        for (const f of this.currentFiles) {
          this.selectedFiles.set(f.id, f);
        }
        this.renderFiles(this.currentFiles);
      });
    }

    const clearBtn = actions.createEl("button", {
      cls: "gdrive-btn gdrive-btn-sm",
      text: "Clear",
      attr: { type: "button" },
    });
    clearBtn.addEventListener("click", () => {
      this.selectedFiles.clear();
      this.renderFiles(this.currentFiles);
    });

    const convertSelectedBtn = actions.createEl("button", {
      cls: "mod-cta gdrive-btn-sm",
      text: `Convert to Markdown (${count})`,
      attr: { type: "button" },
    });
    convertSelectedBtn.addEventListener("click", () => {
      const targets = Array.from(this.selectedFiles.values()).map((f) =>
        this.buildConvertTarget(f),
      );
      this.close();
      void this.callbacks.onConvertManyToMarkdown(targets);
    });
  }

  onClose(): void {
    if (this.searchTimer !== null) {
      window.clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.selectedFiles.clear();
    this.currentFiles = [];
    this.selectionBarEl = null;
    this.contentEl.empty();
  }
}

function formatMimeShortLabel(mimeType: string): string {
  switch (mimeType) {
    case "application/vnd.google-apps.document":
      return "Google Docs";
    case "application/vnd.google-apps.spreadsheet":
      return "Google Sheets";
    case "application/vnd.google-apps.presentation":
      return "Google Slides";
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
      return "Word (.docx)";
    case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
      return "Excel (.xlsx)";
    case "application/vnd.openxmlformats-officedocument.presentationml.presentation":
      return "PowerPoint (.pptx)";
    case "text/csv":
      return "CSV";
    case "application/pdf":
      return "PDF";
    default:
      return "Drive File";
  }
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}
