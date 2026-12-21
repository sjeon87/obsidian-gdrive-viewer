import { FileView, type TFile, type WorkspaceLeaf } from "obsidian";
import { VIEW_TYPE_GDRIVE_FILE } from "../types.ts";
import { parseGDriveShortcutFile } from "../utils/url-parser.ts";
import {
  ViewerController,
  type ViewerControllerDeps,
} from "../renderers/viewer-controller.ts";

/**
 * Custom Obsidian FileView for vault shortcut files: .gdoc, .gsheet, .gslides.
 */
export class GDriveFileView extends FileView {
  private readonly deps: ViewerControllerDeps;
  private controller: ViewerController | null = null;
  private displayTitle = "Google Drive Document";

  constructor(leaf: WorkspaceLeaf, deps: ViewerControllerDeps) {
    super(leaf);
    this.deps = deps;
  }

  getViewType(): string {
    return VIEW_TYPE_GDRIVE_FILE;
  }

  getDisplayText(): string {
    return this.file?.basename || this.displayTitle;
  }

  getIcon(): string {
    const ext = this.file?.extension.toLowerCase();
    if (ext === "gsheet") return "sheet";
    if (ext === "gslides") return "presentation";
    return "file-text";
  }

  canAcceptExtension(extension: string): boolean {
    const lower = extension.toLowerCase();
    return lower === "gdoc" || lower === "gsheet" || lower === "gslides";
  }

  async onLoadFile(file: TFile): Promise<void> {
    this.disposeController();
    this.contentEl.empty();
    this.contentEl.addClass("gdrive-view-container");
    this.displayTitle = file.basename;

    const rawContent = await this.app.vault.read(file);
    const parsed = parseGDriveShortcutFile(rawContent, file.extension);

    if (!parsed) {
      const card = this.contentEl.createDiv({ cls: "gdrive-error-card" });
      card.createEl("h3", { text: "Invalid Google Drive shortcut file" });
      card.createEl("p", {
        cls: "gdrive-error-msg",
        text: `Could not find a valid Google Drive URL or doc_id in "${file.path}".`,
      });
      card.createEl("pre", {
        cls: "gdrive-notes-pre",
        text: rawContent.slice(0, 400) || "(empty file)",
      });
      return;
    }

    this.controller = new ViewerController(this.contentEl, this.deps, {
      parsedUrl: parsed,
      fallbackTitle: file.basename,
      sourceFilePath: file.path,
      onTitleResolved: (title) => {
        this.displayTitle = title;
      },
    });
    await this.controller.mount();
  }

  async onUnloadFile(_file: TFile): Promise<void> {
    this.disposeController();
    this.contentEl.empty();
  }

  async onClose(): Promise<void> {
    this.disposeController();
    this.contentEl.empty();
  }

  async refreshDocument(): Promise<void> {
    await this.controller?.refresh();
  }

  async convertToMarkdown(): Promise<void> {
    await this.controller?.convertToMarkdown();
  }

  private disposeController(): void {
    if (this.controller) {
      this.controller.dispose();
      this.controller = null;
    }
  }
}
