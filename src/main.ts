import {
  MarkdownView,
  Notice,
  Plugin,
  type TFile,
  normalizePath,
  type WorkspaceLeaf,
} from "obsidian";
import {
  DEFAULT_SETTINGS,
  VIEW_TYPE_GDRIVE_FILE,
  VIEW_TYPE_GDRIVE_URL,
  type GDriveViewerSettings,
  type LoadedDocumentResult,
  type ParsedGoogleDriveUrl,
} from "./types.ts";
import { GoogleAuthManager } from "./auth/google-auth.ts";
import { GoogleDriveClient } from "./api/drive-client.ts";
import { DocumentCache } from "./utils/cache.ts";
import {
  MarkdownNoteExporter,
  isGDriveShortcutFile,
} from "./utils/note-exporter.ts";
import {
  buildBrowserUrl,
  kindToExtension,
  parseGoogleDriveUrl,
  serializeGDriveShortcut,
} from "./utils/url-parser.ts";
import type { ViewerControllerDeps } from "./renderers/viewer-controller.ts";
import { GDriveFileView } from "./views/gdrive-file-view.ts";
import { GDriveUrlView } from "./views/gdrive-url-view.ts";
import { processGDriveCodeBlock } from "./views/codeblock-processor.ts";
import {
  OpenGDriveUrlModal,
  type OpenUrlModalMode,
} from "./modals/open-url-modal.ts";
import { DriveBrowserModal } from "./modals/drive-browser-modal.ts";
import { GDriveViewerSettingTab } from "./settings.ts";

export default class GDriveViewerPlugin extends Plugin {
  settings: GDriveViewerSettings = { ...DEFAULT_SETTINGS };
  auth!: GoogleAuthManager;
  driveClient!: GoogleDriveClient;
  noteExporter!: MarkdownNoteExporter;
  cache = new DocumentCache<LoadedDocumentResult>(16);

  private settingTab: GDriveViewerSettingTab | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.auth = new GoogleAuthManager(
      () => this.settings,
      () => this.saveSettings(),
      () => {
        this.cache.clear();
      },
    );
    this.driveClient = new GoogleDriveClient(this.auth);
    this.noteExporter = new MarkdownNoteExporter({
      app: this.app,
      driveClient: this.driveClient,
      auth: this.auth,
      cache: this.cache,
      getSettings: () => this.settings,
    });

    const viewerDeps = this.createViewerDeps();

    // 1. Register .gdoc, .gsheet, .gslides custom FileView safely (per-extension in case another plugin claims one)
    this.registerView(
      VIEW_TYPE_GDRIVE_FILE,
      (leaf: WorkspaceLeaf) => new GDriveFileView(leaf, viewerDeps),
    );
    const conflictedExts: string[] = [];
    for (const ext of ["gdoc", "gsheet", "gslides"]) {
      try {
        this.registerExtensions([ext], VIEW_TYPE_GDRIVE_FILE);
      } catch (err) {
        conflictedExts.push(`.${ext}`);
        console.warn(
          `[gdrive-viewer] Extension .${ext} is already registered by another plugin:`,
          err,
        );
      }
    }
    if (conflictedExts.length > 0) {
      new Notice(
        `Google Drive Viewer: ${conflictedExts.join(", ")} already claimed by another plugin (e.g. GDocs). Disable the conflicting plugin to open those files with Google Drive Viewer.`,
        8000,
      );
    }

    // 2. Register URL tab ItemView
    this.registerView(
      VIEW_TYPE_GDRIVE_URL,
      (leaf: WorkspaceLeaf) => new GDriveUrlView(leaf, viewerDeps),
    );

    // 3. Register ```gdrive inline embed code block processor
    this.registerMarkdownCodeBlockProcessor("gdrive", (source, el, ctx) => {
      processGDriveCodeBlock(source, el, ctx, viewerDeps);
    });

    // 4. Register obsidian://gdrive-viewer-oauth protocol handler for Desktop & Mobile OAuth bridge
    this.registerObsidianProtocolHandler("gdrive-viewer-oauth", async (params) => {
      try {
        await this.auth.handleProtocolCallback(params);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        new Notice(`Google OAuth failed: ${msg}`);
      }
    });

    // 5. Intercept clicks on Google Docs/Sheets/Slides/Drive links in Reading View
    this.registerDomEvent(
      activeDocument,
      "click",
      (evt: MouseEvent) => {
        if (!this.settings.interceptLinksInNotes) return;
        // Let Shift/Alt/Middle-click open externally as normal
        if (evt.button !== 0 || evt.shiftKey || evt.altKey) return;

        const target = evt.target as HTMLElement | null;
        if (!target) return;
        const anchor = target.closest("a.external-link");
        if (!anchor) return;
        // Do not hijack links inside our own viewer toolbar/content
        if (anchor.closest(".gdrive-viewer-root")) return;
        // Only intercept inside rendered Markdown views
        if (!anchor.closest(".markdown-preview-view, .markdown-rendered")) return;

        const href = anchor.getAttribute("href");
        if (!href) return;
        const parsed = parseGoogleDriveUrl(href);
        if (!parsed) return;

        evt.preventDefault();
        evt.stopPropagation();
        const linkTitle = anchor.textContent?.trim();
        const title =
          linkTitle && !/^https?:\/\//i.test(linkTitle) ? linkTitle : undefined;
        void this.openUrlInTab(parsed, title, evt.metaKey || evt.ctrlKey);
      },
      { capture: true },
    );

    // 6. Editor context menu for Google Drive URLs in Live Preview / Source mode
    this.registerEvent(
      this.app.workspace.on("editor-menu", (menu, editor) => {
        const selected = editor.getSelection().trim();
        const candidateUrl =
          extractGoogleUrlFromText(selected) ||
          extractGoogleUrlFromText(editor.getLine(editor.getCursor().line));
        if (!candidateUrl) return;
        const parsed = parseGoogleDriveUrl(candidateUrl);
        if (!parsed) return;

        menu.addItem((item) =>
          item
            .setTitle("Open Google Drive document in Obsidian")
            .setIcon("file-text")
            .onClick(() => {
              void this.openUrlInTab(parsed);
            }),
        );
        menu.addItem((item) =>
          item
            .setTitle("Convert Google Drive document to Markdown note")
            .setIcon("file-down")
            .onClick(() => {
              void this.noteExporter
                .convertToMarkdownNote({ parsedUrl: parsed })
                .catch(() => undefined);
            }),
        );
      }),
    );

    // 6b. Context menu on external Google Drive URLs in Reading View
    this.registerEvent(
      this.app.workspace.on("url-menu", (menu, url) => {
        const parsed = parseGoogleDriveUrl(url);
        if (!parsed) return;

        menu.addItem((item) =>
          item
            .setTitle("Open Google Drive document in Obsidian")
            .setIcon("file-text")
            .onClick(() => {
              void this.openUrlInTab(parsed);
            }),
        );
        menu.addItem((item) =>
          item
            .setTitle("Convert Google Drive document to Markdown note")
            .setIcon("file-down")
            .onClick(() => {
              void this.noteExporter
                .convertToMarkdownNote({ parsedUrl: parsed })
                .catch(() => undefined);
            }),
        );
      }),
    );

    // 6c. File Explorer & FileView pane menu for .gdoc/.gsheet/.gslides files
    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file, _source, leaf) => {
        if (!isGDriveShortcutFile(file)) return;

        menu.addItem((item) =>
          item
            .setTitle("Convert to Markdown note")
            .setIcon("file-down")
            .onClick(() => {
              if (
                leaf?.view instanceof GDriveFileView &&
                leaf.view.file?.path === file.path
              ) {
                void leaf.view.convertToMarkdown();
              } else {
                void this.noteExporter
                  .convertShortcutFile(file)
                  .catch(() => undefined);
              }
            }),
        );
      }),
    );

    // 6d. Multi-file selection menu in File Explorer for .gdoc/.gsheet/.gslides files
    this.registerEvent(
      this.app.workspace.on("files-menu", (menu, files) => {
        const shortcutFiles = files.filter((f): f is TFile =>
          isGDriveShortcutFile(f),
        );
        if (shortcutFiles.length === 0) return;

        const title =
          shortcutFiles.length === 1
            ? "Convert to Markdown note"
            : `Convert ${shortcutFiles.length} Google Drive files to Markdown notes`;

        menu.addItem((item) =>
          item
            .setTitle(title)
            .setIcon("file-down")
            .onClick(() => {
              void this.noteExporter.convertShortcutFiles(shortcutFiles);
            }),
        );
      }),
    );

    // 7. Ribbon icon (accessible on Desktop sidebar & Mobile drawer)
    this.addRibbonIcon("hard-drive", "Google Drive Document Viewer", () => {
      if (this.auth.isSignedIn()) {
        this.openDriveBrowserModal();
      } else {
        this.openUrlModal("open");
      }
    });

    // 8. Command palette commands
    this.addCommand({
      id: "browse-google-drive-documents",
      name: "Browse Google Drive documents",
      callback: () => this.openDriveBrowserModal(),
    });

    this.addCommand({
      id: "open-google-drive-url",
      name: "Open Google Drive URL in tab",
      callback: () => this.openUrlModal("open"),
    });

    this.addCommand({
      id: "create-google-drive-shortcut",
      name: "Create Google Drive shortcut file (.gdoc / .gsheet / .gslides)",
      callback: () => this.openUrlModal("shortcut"),
    });

    this.addCommand({
      id: "refresh-active-google-drive-document",
      name: "Refresh active Google Drive document",
      checkCallback: (checking) => {
        const activeView = this.app.workspace.getActiveViewOfType(GDriveFileView) ??
          this.app.workspace.getActiveViewOfType(GDriveUrlView);
        if (!activeView) return false;
        if (!checking) {
          void activeView.refreshDocument();
        }
        return true;
      },
    });

    this.addCommand({
      id: "convert-active-document-to-markdown",
      name: "Convert active Google Drive document to Markdown note",
      checkCallback: (checking) => {
        const activeView =
          this.app.workspace.getActiveViewOfType(GDriveFileView) ??
          this.app.workspace.getActiveViewOfType(GDriveUrlView);
        if (activeView) {
          if (!checking) {
            void activeView.convertToMarkdown();
          }
          return true;
        }
        const activeFile = this.app.workspace.getActiveFile();
        if (isGDriveShortcutFile(activeFile)) {
          if (!checking) {
            void this.noteExporter
              .convertShortcutFile(activeFile)
              .catch(() => undefined);
          }
          return true;
        }
        return false;
      },
    });

    this.addCommand({
      id: "convert-url-to-markdown",
      name: "Convert Google Drive URL to Markdown note",
      callback: () => this.openUrlModal("markdown"),
    });

    // 9. Settings tab
    this.settingTab = new GDriveViewerSettingTab(this.app, this);
    this.addSettingTab(this.settingTab);
  }

  onunload(): void {
    this.auth?.dispose();
    this.cache.clear();
  }

  async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<GDriveViewerSettings> | null;
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...(loaded ?? {}),
    };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private createViewerDeps(): ViewerControllerDeps {
    return {
      driveClient: this.driveClient,
      auth: this.auth,
      cache: this.cache,
      getSettings: () => this.settings,
      saveSettings: () => this.saveSettings(),
      openSettings: () => this.openPluginSettings(),
      openInNewTab: (parsed, title) => {
        void this.openUrlInTab(parsed, title, true);
      },
      createShortcut: (parsed, title) => this.createVaultShortcut(parsed, title),
      convertToMarkdown: async (target) => {
        try {
          await this.noteExporter.convertToMarkdownNote(target);
        } catch {
          // Exporter already presents a Notice with the error details
        }
      },
    };
  }

  private openPluginSettings(): void {
    const settingManager = (
      this.app as unknown as {
        setting?: {
          open: () => void;
          openTabById: (id: string) => void;
        };
      }
    ).setting;
    if (settingManager) {
      settingManager.open();
      settingManager.openTabById(this.manifest.id);
    }
  }

  async openUrlInTab(
    parsed: ParsedGoogleDriveUrl,
    title?: string,
    newLeaf = true,
  ): Promise<void> {
    const leaf = this.app.workspace.getLeaf(newLeaf ? "tab" : false);
    await leaf.setViewState({
      type: VIEW_TYPE_GDRIVE_URL,
      active: true,
      state: {
        url: parsed.originalUrl || buildBrowserUrl(parsed),
        title,
        kind: parsed.kind,
      },
    });
    await this.app.workspace.revealLeaf(leaf);
  }

  private hasActiveMarkdownEditor(): boolean {
    return this.app.workspace.getActiveViewOfType(MarkdownView) !== null;
  }

  private insertEmbedIntoActiveEditor(
    parsed: ParsedGoogleDriveUrl,
    title?: string,
  ): void {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view) {
      new Notice("Open a Markdown note first to insert an embed block.");
      return;
    }
    const url = parsed.originalUrl || buildBrowserUrl(parsed);
    const lines = ["```gdrive", `url: ${url}`];
    if (title) lines.push(`title: ${title}`);
    lines.push("```", "");
    view.editor.replaceSelection(lines.join("\n"));
  }

  private insertLinkIntoActiveEditor(
    parsed: ParsedGoogleDriveUrl,
    title: string,
  ): void {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view) {
      new Notice("Open a Markdown note first to insert a link.");
      return;
    }
    const url = parsed.originalUrl || buildBrowserUrl(parsed);
    const safeTitle = title.replace(/[[\]]/g, "");
    view.editor.replaceSelection(`[${safeTitle}](${url})`);
  }

  async createVaultShortcut(
    parsed: ParsedGoogleDriveUrl,
    title?: string,
  ): Promise<void> {
    const ext = kindToExtension(parsed.kind);
    const baseName = sanitizeFileName(
      title || `Google Drive ${parsed.fileId.slice(0, 8)}`,
    );
    const folder = this.settings.shortcutFolder.trim().replace(/^\/+|\/+$/g, "");

    if (folder) {
      const normalizedFolder = normalizePath(folder);
      const existingFolder = this.app.vault.getAbstractFileByPath(normalizedFolder);
      if (!existingFolder) {
        await this.app.vault.createFolder(normalizedFolder);
      }
    }

    let filePath = normalizePath(
      folder ? `${folder}/${baseName}.${ext}` : `${baseName}.${ext}`,
    );
    let suffix = 1;
    while (this.app.vault.getAbstractFileByPath(filePath)) {
      filePath = normalizePath(
        folder
          ? `${folder}/${baseName} (${suffix}).${ext}`
          : `${baseName} (${suffix}).${ext}`,
      );
      suffix++;
    }

    const content = serializeGDriveShortcut(parsed);
    const created = await this.app.vault.create(filePath, content);
    new Notice(`Created shortcut: ${created.path}`);

    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.openFile(created);
  }

  private openUrlModal(mode: OpenUrlModalMode): void {
    new OpenGDriveUrlModal(
      this.app,
      {
        onOpenInTab: (parsed, title) => {
          void this.openUrlInTab(parsed, title, true);
        },
        onInsertEmbed: (parsed, title) => {
          this.insertEmbedIntoActiveEditor(parsed, title);
        },
        onCreateShortcut: (parsed, title) =>
          this.createVaultShortcut(parsed, title),
        onConvertToMarkdown: async (parsed, title) => {
          try {
            await this.noteExporter.convertToMarkdownNote({
              parsedUrl: parsed,
              fallbackTitle: title,
            });
          } catch {
            // Exporter already presents a Notice with the error details
          }
        },
        hasActiveEditor: () => this.hasActiveMarkdownEditor(),
      },
      mode,
    ).open();
  }

  private openDriveBrowserModal(): void {
    new DriveBrowserModal(this.app, this.driveClient, this.auth, {
      onOpenInTab: (parsed, title) => {
        void this.openUrlInTab(parsed, title, true);
      },
      onInsertEmbed: (parsed, title) => {
        this.insertEmbedIntoActiveEditor(parsed, title);
      },
      onInsertLink: (parsed, title) => {
        this.insertLinkIntoActiveEditor(parsed, title);
      },
      onCreateShortcut: (parsed, title) =>
        this.createVaultShortcut(parsed, title),
      onConvertToMarkdown: async (target) => {
        await this.noteExporter.convertToMarkdownNote(target);
      },
      onConvertManyToMarkdown: async (targets) => {
        await this.noteExporter.convertManyToMarkdownNotes(targets);
      },
      onOpenSettings: () => this.openPluginSettings(),
      onOpenUrlModal: () => this.openUrlModal("open"),
      hasActiveEditor: () => this.hasActiveMarkdownEditor(),
    }).open();
  }
}

function sanitizeFileName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|#^[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, 120) || "Google Drive Document";
}

function extractGoogleUrlFromText(text: string): string | null {
  const match = text.match(
    /https?:\/\/(?:docs|drive|sheets|slides)\.google\.com\/[^\s)>\]]+/i,
  );
  return match ? match[0] : null;
}
