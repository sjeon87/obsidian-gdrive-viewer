import { type App, Modal, Notice, setIcon } from "obsidian";
import type { DriveFileMetadata, ParsedGoogleDriveUrl } from "../types.ts";
import type { GoogleDriveClient } from "../api/drive-client.ts";
import type { GoogleAuthManager } from "../auth/google-auth.ts";
import { buildBrowserUrl, mimeTypeToKind } from "../utils/url-parser.ts";

type CategoryFilter = "all" | "document" | "spreadsheet" | "presentation" | "pdf";

export interface DriveBrowserCallbacks {
  onOpenInTab: (parsed: ParsedGoogleDriveUrl, title?: string) => void;
  onInsertEmbed: (parsed: ParsedGoogleDriveUrl, title?: string) => void;
  onInsertLink: (parsed: ParsedGoogleDriveUrl, title: string) => void;
  onCreateShortcut: (parsed: ParsedGoogleDriveUrl, title?: string) => Promise<void>;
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

  private renderFiles(files: DriveFileMetadata[]): void {
    if (!this.listEl) return;
    this.listEl.empty();

    if (files.length === 0) {
      this.listEl.createDiv({
        cls: "gdrive-empty-state",
        text: "No matching documents found.",
      });
      return;
    }

    const canInsert = this.callbacks.hasActiveEditor();

    for (const file of files) {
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

      const row = this.listEl.createDiv({ cls: "gdrive-browser-row" });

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
  }

  onClose(): void {
    if (this.searchTimer !== null) {
      window.clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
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
