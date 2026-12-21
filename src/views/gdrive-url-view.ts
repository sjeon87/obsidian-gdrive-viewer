import {
  ItemView,
  type Menu,
  type ViewStateResult,
  type WorkspaceLeaf,
} from "obsidian";
import { VIEW_TYPE_GDRIVE_URL, type GoogleDocKind } from "../types.ts";
import { parseGoogleDriveUrl } from "../utils/url-parser.ts";
import {
  ViewerController,
  type ViewerControllerDeps,
} from "../renderers/viewer-controller.ts";

export interface GDriveUrlViewState {
  url?: string;
  title?: string;
  kind?: GoogleDocKind;
}

/**
 * Custom Obsidian ItemView for opening any Google Docs / Sheets / Slides / Drive URL
 * directly in an Obsidian tab (persists URL across Obsidian restarts).
 */
export class GDriveUrlView extends ItemView {
  private readonly deps: ViewerControllerDeps;
  private controller: ViewerController | null = null;
  private state: GDriveUrlViewState = {};

  constructor(leaf: WorkspaceLeaf, deps: ViewerControllerDeps) {
    super(leaf);
    this.deps = deps;
  }

  getViewType(): string {
    return VIEW_TYPE_GDRIVE_URL;
  }

  getDisplayText(): string {
    return this.state.title || "Google Drive Document";
  }

  getIcon(): string {
    if (this.state.kind === "spreadsheet") return "sheet";
    if (this.state.kind === "presentation") return "presentation";
    return "file-text";
  }

  getState(): Record<string, unknown> {
    return {
      url: this.state.url,
      title: this.state.title,
      kind: this.state.kind,
    };
  }

  async setState(
    state: GDriveUrlViewState,
    result: ViewStateResult,
  ): Promise<void> {
    this.state = {
      url: typeof state?.url === "string" ? state.url : undefined,
      title: typeof state?.title === "string" ? state.title : undefined,
      kind: state?.kind,
    };
    await this.renderFromState();
    await super.setState(state, result);
  }

  async onOpen(): Promise<void> {
    this.contentEl.addClass("gdrive-view-container");
    if (this.state.url) {
      await this.renderFromState();
    }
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

  onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source);
    if (!this.controller) return;
    menu.addItem((item) =>
      item
        .setTitle("Convert to Markdown note")
        .setIcon("file-down")
        .onClick(() => {
          void this.convertToMarkdown();
        }),
    );
    menu.addItem((item) =>
      item
        .setTitle("Refresh document")
        .setIcon("refresh-cw")
        .onClick(() => {
          void this.refreshDocument();
        }),
    );
  }

  private async renderFromState(): Promise<void> {
    this.disposeController();
    this.contentEl.empty();
    this.contentEl.addClass("gdrive-view-container");

    if (!this.state.url) {
      const card = this.contentEl.createDiv({ cls: "gdrive-error-card" });
      card.createEl("h3", { text: "No Google Drive URL specified" });
      card.createEl("p", {
        cls: "gdrive-error-msg",
        text: "Use the 'Open Google Drive URL' or 'Browse Google Drive documents' command to view a document.",
      });
      return;
    }

    const parsed = parseGoogleDriveUrl(this.state.url, this.state.kind ?? "unknown");
    if (!parsed) {
      const card = this.contentEl.createDiv({ cls: "gdrive-error-card" });
      card.createEl("h3", { text: "Unrecognized Google Drive URL" });
      card.createEl("p", {
        cls: "gdrive-error-msg",
        text: this.state.url,
      });
      return;
    }

    this.state.kind = parsed.kind;
    this.controller = new ViewerController(this.contentEl, this.deps, {
      parsedUrl: parsed,
      fallbackTitle: this.state.title,
      onTitleResolved: (title) => {
        this.state.title = title;
        // Update leaf tab title dynamically when supported at runtime
        (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
      },
    });
    await this.controller.mount();
  }

  private disposeController(): void {
    if (this.controller) {
      this.controller.dispose();
      this.controller = null;
    }
  }
}
