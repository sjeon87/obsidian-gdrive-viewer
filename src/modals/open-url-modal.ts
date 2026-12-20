import { type App, Modal, Notice, Setting } from "obsidian";
import type { ParsedGoogleDriveUrl } from "../types.ts";
import { parseGoogleDriveUrl } from "../utils/url-parser.ts";

export interface OpenUrlModalCallbacks {
  onOpenInTab: (parsed: ParsedGoogleDriveUrl, title?: string) => void;
  onInsertEmbed: (parsed: ParsedGoogleDriveUrl, title?: string) => void;
  onCreateShortcut: (parsed: ParsedGoogleDriveUrl, title?: string) => Promise<void>;
  hasActiveEditor: () => boolean;
}

export class OpenGDriveUrlModal extends Modal {
  private readonly callbacks: OpenUrlModalCallbacks;
  private urlValue = "";
  private titleValue = "";
  private initialMode: "open" | "shortcut";

  constructor(
    app: App,
    callbacks: OpenUrlModalCallbacks,
    initialMode: "open" | "shortcut" = "open",
  ) {
    super(app);
    this.callbacks = callbacks;
    this.initialMode = initialMode;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("gdrive-modal");

    contentEl.createEl("h2", {
      text:
        this.initialMode === "shortcut"
          ? "Create Google Drive Shortcut File"
          : "Open Google Drive Document",
    });

    contentEl.createEl("p", {
      cls: "gdrive-modal-desc",
      text: "Paste a Google Docs, Google Sheets, Google Slides, or Google Drive file link.",
    });

    let urlInputEl: HTMLInputElement | null = null;

    new Setting(contentEl)
      .setName("Google Drive URL")
      .setDesc("Supports Docs, Sheets, Slides, Drive file links, and published links.")
      .addText((text) => {
        urlInputEl = text.inputEl;
        text
          .setPlaceholder("https://docs.google.com/document/d/...")
          .onChange((val) => {
            this.urlValue = val.trim();
          });
        text.inputEl.addClass("gdrive-full-width");
        text.inputEl.addEventListener("keydown", (e: KeyboardEvent) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (this.initialMode === "shortcut") {
              void this.submitShortcut();
            } else {
              this.submitOpen();
            }
          }
        });
      });

    new Setting(contentEl)
      .setName("Custom title (optional)")
      .setDesc("Used as the tab title or .gdoc/.gsheet/.gslides file name.")
      .addText((text) => {
        text
          .setPlaceholder("Leave blank to auto-detect")
          .onChange((val) => {
            this.titleValue = val.trim();
          });
        text.inputEl.addClass("gdrive-full-width");
      });

    const actions = contentEl.createDiv({ cls: "gdrive-modal-actions" });

    const openBtn = actions.createEl("button", {
      cls: this.initialMode === "open" ? "mod-cta" : "gdrive-btn",
      text: "Open in Tab",
      attr: { type: "button" },
    });
    openBtn.addEventListener("click", () => this.submitOpen());

    if (this.callbacks.hasActiveEditor()) {
      const embedBtn = actions.createEl("button", {
        cls: "gdrive-btn",
        text: "Insert Embed Block",
        attr: { type: "button" },
      });
      embedBtn.addEventListener("click", () => this.submitEmbed());
    }

    const shortcutBtn = actions.createEl("button", {
      cls: this.initialMode === "shortcut" ? "mod-cta" : "gdrive-btn",
      text: "Save Shortcut (.gdoc/.gsheet/.gslides)",
      attr: { type: "button" },
    });
    shortcutBtn.addEventListener("click", () => void this.submitShortcut());

    if (urlInputEl) {
      window.setTimeout(() => urlInputEl?.focus(), 30);
    }
  }

  private parseOrWarn(): ParsedGoogleDriveUrl | null {
    const parsed = parseGoogleDriveUrl(this.urlValue);
    if (!parsed) {
      new Notice("Please enter a valid Google Docs, Sheets, Slides, or Drive URL.");
      return null;
    }
    return parsed;
  }

  private submitOpen(): void {
    const parsed = this.parseOrWarn();
    if (!parsed) return;
    this.close();
    this.callbacks.onOpenInTab(parsed, this.titleValue || undefined);
  }

  private submitEmbed(): void {
    const parsed = this.parseOrWarn();
    if (!parsed) return;
    this.close();
    this.callbacks.onInsertEmbed(parsed, this.titleValue || undefined);
  }

  private async submitShortcut(): Promise<void> {
    const parsed = this.parseOrWarn();
    if (!parsed) return;
    this.close();
    await this.callbacks.onCreateShortcut(parsed, this.titleValue || undefined);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
