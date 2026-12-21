import {
  type App,
  Notice,
  Platform,
  PluginSettingTab,
  Setting,
  type SettingDefinitionItem,
} from "obsidian";
import type GDriveViewerPlugin from "./main.ts";
import {
  DEFAULT_SETTINGS,
  type DocsThemeMode,
  type GDriveViewerSettings,
  type SlidesLayoutMode,
  type ViewerRenderMode,
} from "./types.ts";

export class GDriveViewerSettingTab extends PluginSettingTab {
  private readonly plugin: GDriveViewerPlugin;
  private manualAuthCode = "";
  private renderedViaLegacyDisplay = false;

  constructor(app: App, plugin: GDriveViewerPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  getControlValue(key: string): unknown {
    return this.plugin.settings[key as keyof GDriveViewerSettings];
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    const k = key as keyof GDriveViewerSettings;
    switch (k) {
      case "clientId":
      case "clientSecret":
      case "customRedirectUri":
        this.plugin.settings[k] = typeof value === "string" ? value.trim() : "";
        break;
      case "shortcutFolder":
      case "markdownOutputFolder":
        this.plugin.settings[k] =
          typeof value === "string"
            ? value.trim().replace(/^\/+|\/+$/g, "")
            : "";
        break;
      case "defaultRenderMode":
        this.plugin.settings.defaultRenderMode = value as ViewerRenderMode;
        break;
      case "docsThemeMode":
        this.plugin.settings.docsThemeMode = value as DocsThemeMode;
        break;
      case "slidesLayoutMode":
        this.plugin.settings.slidesLayoutMode = value as SlidesLayoutMode;
        break;
      case "interceptLinksInNotes":
      case "includeFrontmatter":
      case "saveImagesToVault":
      case "openConvertedNote":
        this.plugin.settings[k] = Boolean(value);
        break;
      case "defaultEmbedHeight": {
        const n = Number(value);
        if (Number.isFinite(n) && n >= 200 && n <= 2400) {
          this.plugin.settings.defaultEmbedHeight = Math.round(n);
        }
        break;
      }
      case "sheetRowBatchSize": {
        const n = Number(value);
        if (Number.isFinite(n) && n >= 50 && n <= 10000) {
          this.plugin.settings.sheetRowBatchSize = Math.round(n);
        }
        break;
      }
      case "cacheTtlMinutes": {
        const n = Number(value);
        if (Number.isFinite(n) && n >= 0 && n <= 1440) {
          this.plugin.settings.cacheTtlMinutes = Math.round(n);
        }
        break;
      }
      default:
        break;
    }
    await this.plugin.saveSettings();
  }

  /**
   * Declarative setting definitions for Obsidian 1.13.0+ Settings Search and rendering.
   */
  getSettingDefinitions(): SettingDefinitionItem<keyof GDriveViewerSettings>[] {
    this.renderedViaLegacyDisplay = false;
    return [
      {
        type: "group",
        heading: "Google Drive account",
        items: [
          {
            name: "Connection status",
            desc: "View whether your Google account is currently connected.",
            searchable: false,
            render: (setting) => {
              this.configureConnectionStatusSetting(setting);
            },
          },
          {
            name: "Google OAuth client ID",
            desc: "Desktop (or Web) OAuth 2.0 Client ID from Google Cloud Console with Google Drive API enabled.",
            control: {
              type: "text",
              key: "clientId",
              defaultValue: DEFAULT_SETTINGS.clientId,
              placeholder: "1234567890-xxxx.apps.googleusercontent.com",
            },
          },
          {
            name: "Google OAuth client secret",
            desc: "Client secret paired with your Google OAuth Client ID.",
            render: (setting) => {
              this.configureClientSecretSetting(setting);
            },
          },
          {
            name: "Custom OAuth redirect URI",
            desc: "Optional HTTPS redirect page (e.g. hosted oauth-bridge/index.html) that forwards back to obsidian://gdrive-viewer-oauth. Leave blank to use automatic desktop loopback or mobile paste.",
            control: {
              type: "text",
              key: "customRedirectUri",
              defaultValue: DEFAULT_SETTINGS.customRedirectUri,
              placeholder: "https://your-site.github.io/oauth-bridge/",
            },
          },
          {
            name: "Google Drive authentication",
            desc: "Sign in to view private Google Docs, Sheets, Slides, and Drive Office files.",
            render: (setting) => {
              this.configureAuthActionSetting(setting);
            },
          },
          {
            name: "Complete sign-in",
            desc: "Paste the redirected URL or authorization code from your browser.",
            visible: () => this.plugin.auth.hasPendingManualAuth(),
            render: (setting) => {
              this.configureManualAuthSetting(setting);
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Viewer preferences",
        items: [
          {
            name: "Default render mode",
            desc: "Auto uses native rendering (supports private docs and dark mode on desktop and mobile) and embed for published presentations.",
            control: {
              type: "dropdown",
              key: "defaultRenderMode",
              defaultValue: DEFAULT_SETTINGS.defaultRenderMode,
              options: {
                auto: "Auto (Recommended)",
                native: "Native renderer",
                pdf: "PDF renderer",
                embed: "Google embed (iframe)",
              },
            },
          },
          {
            name: "Google Docs and Word appearance",
            desc: "Choose between matching your Obsidian theme or original white paper layout.",
            control: {
              type: "dropdown",
              key: "docsThemeMode",
              defaultValue: DEFAULT_SETTINGS.docsThemeMode,
              options: {
                theme: "Match Obsidian theme (dark/light)",
                paper: "Original white paper",
              },
            },
          },
          {
            name: "Google Slides and PowerPoint layout",
            desc: "Deck mode lets you swipe or arrow through slides; scroll mode stacks all slides vertically.",
            control: {
              type: "dropdown",
              key: "slidesLayoutMode",
              defaultValue: DEFAULT_SETTINGS.slidesLayoutMode,
              options: {
                deck: "Single slide deck (swipe / arrows)",
                scroll: "Continuous vertical scroll",
              },
            },
          },
          {
            name: "Intercept Google Drive links in Reading View",
            desc: "Clicking a Google Docs, Sheets, Slides, or Drive link in a note opens it in a tab. Hold Shift while clicking to open externally.",
            control: {
              type: "toggle",
              key: "interceptLinksInNotes",
              defaultValue: DEFAULT_SETTINGS.interceptLinksInNotes,
            },
          },
          {
            name: "Default inline embed height (px)",
            desc: "Height for ```gdrive code blocks when no height option is specified (200-2400).",
            control: {
              type: "number",
              key: "defaultEmbedHeight",
              defaultValue: DEFAULT_SETTINGS.defaultEmbedHeight,
              min: 200,
              max: 2400,
            },
          },
          {
            name: "Spreadsheet rows per batch",
            desc: "Initial rows rendered in large spreadsheets before showing a Load more button (50-10000).",
            control: {
              type: "number",
              key: "sheetRowBatchSize",
              defaultValue: DEFAULT_SETTINGS.sheetRowBatchSize,
              min: 50,
              max: 10000,
            },
          },
          {
            name: "Default shortcut folder",
            desc: "Vault folder where newly saved .gdoc / .gsheet / .gslides shortcuts are created (blank = vault root).",
            control: {
              type: "text",
              key: "shortcutFolder",
              defaultValue: DEFAULT_SETTINGS.shortcutFolder,
              placeholder: "Google Drive",
            },
          },
          {
            name: "In-memory cache duration (minutes)",
            desc: "Caches loaded documents in memory for fast tab switching (0 disables caching).",
            control: {
              type: "number",
              key: "cacheTtlMinutes",
              defaultValue: DEFAULT_SETTINGS.cacheTtlMinutes,
              min: 0,
              max: 1440,
            },
          },
          {
            name: "Clear document cache",
            desc: "Remove cached Google Drive documents from memory.",
            render: (setting) => {
              setting.addButton((btn) =>
                btn.setButtonText("Clear cache").onClick(() => {
                  this.plugin.cache.clear();
                  new Notice("Google Drive document cache cleared.");
                }),
              );
            },
          },
        ],
      },
      {
        type: "group",
        heading: "Markdown conversion",
        items: [
          {
            name: "Default Markdown notes folder",
            desc: "Vault folder where converted Markdown notes are saved (blank = same folder as shortcut file, or vault root).",
            control: {
              type: "text",
              key: "markdownOutputFolder",
              defaultValue: DEFAULT_SETTINGS.markdownOutputFolder,
              placeholder: "Google Drive Notes",
            },
          },
          {
            name: "Include YAML frontmatter",
            desc: "Add source URL, file ID, type, author, and dates as frontmatter properties at the top of converted notes.",
            control: {
              type: "toggle",
              key: "includeFrontmatter",
              defaultValue: DEFAULT_SETTINGS.includeFrontmatter,
            },
          },
          {
            name: "Save embedded images to vault",
            desc: "Extract embedded images from Docs, Word, Slides, and PowerPoint into your vault attachment folder and embed them in the note.",
            control: {
              type: "toggle",
              key: "saveImagesToVault",
              defaultValue: DEFAULT_SETTINGS.saveImagesToVault,
            },
          },
          {
            name: "Open note after conversion",
            desc: "Automatically open the newly created Markdown note in a tab after converting a single file.",
            control: {
              type: "toggle",
              key: "openConvertedNote",
              defaultValue: DEFAULT_SETTINGS.openConvertedNote,
            },
          },
        ],
      },
    ];
  }

  /**
   * Imperative settings UI for Obsidian versions prior to 1.13.0.
   */
  display(): void {
    this.renderLegacyDisplay();
  }

  private refreshUi(): void {
    if (this.renderedViaLegacyDisplay) {
      this.renderLegacyDisplay();
      return;
    }
    const maybeUpdate = (this as unknown as { update?: () => void }).update;
    if (typeof maybeUpdate === "function") {
      maybeUpdate.call(this);
    }
  }

  private renderLegacyDisplay(): void {
    this.renderedViaLegacyDisplay = true;
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("gdrive-settings");

    // --- Account & OAuth section ---
    new Setting(containerEl).setName("Google Drive account").setHeading();

    const signedIn = this.plugin.auth.isSignedIn();
    const email = this.plugin.auth.getSignedInEmail();

    const statusBox = containerEl.createDiv({
      cls: `gdrive-auth-status ${signedIn ? "is-connected" : "is-disconnected"}`,
    });
    statusBox.createEl("strong", {
      text: signedIn ? `Connected${email ? `: ${email}` : ""}` : "Not connected",
    });
    statusBox.createDiv({
      cls: "gdrive-auth-status-desc",
      text: signedIn
        ? "Private and public Google Docs, Sheets, Slides, and Drive Office files (.docx, .xlsx, .pptx) can be opened natively on desktop and mobile."
        : "Public and link-shared documents work without signing in. Connect your Google account below to view private documents on desktop and mobile.",
    });

    new Setting(containerEl)
      .setName("Google OAuth client ID")
      .setDesc(
        "Desktop (or Web) OAuth 2.0 Client ID from Google Cloud Console with Google Drive API enabled.",
      )
      .addText((text) => {
        text
          .setPlaceholder("1234567890-xxxx.apps.googleusercontent.com")
          .setValue(this.plugin.settings.clientId)
          .onChange((value) => {
            this.plugin.settings.clientId = value.trim();
            void this.plugin.saveSettings();
          });
        text.inputEl.addClass("gdrive-full-width");
      });

    this.configureClientSecretSetting(
      new Setting(containerEl)
        .setName("Google OAuth client secret")
        .setDesc("Client secret paired with your Google OAuth Client ID."),
    );

    new Setting(containerEl)
      .setName("Custom OAuth redirect URI (optional, for mobile bridge)")
      .setDesc(
        "Optional HTTPS redirect page (e.g. hosted oauth-bridge/index.html) that forwards back to obsidian://gdrive-viewer-oauth. Leave blank to use automatic desktop loopback or mobile paste.",
      )
      .addText((text) => {
        text
          .setPlaceholder("https://your-site.github.io/oauth-bridge/")
          .setValue(this.plugin.settings.customRedirectUri)
          .onChange((value) => {
            this.plugin.settings.customRedirectUri = value.trim();
            void this.plugin.saveSettings();
          });
        text.inputEl.addClass("gdrive-full-width");
      });

    this.configureAuthActionSetting(
      new Setting(containerEl).setName("Google Drive authentication"),
    );

    if (this.plugin.auth.hasPendingManualAuth()) {
      this.configureManualAuthSetting(
        new Setting(containerEl).setName(
          "Complete sign-in (paste redirect URL or code)",
        ),
      );
    }

    // Collapsible quick guide
    const details = containerEl.createEl("details", { cls: "gdrive-setup-guide" });
    details.createEl("summary", {
      text: "Quick setup guide: creating a free Google Cloud OAuth Client ID",
    });
    const list = details.createEl("ol");
    list.createEl("li", {
      text: "Open Google Cloud Console (console.cloud.google.com) and create or select a project.",
    });
    list.createEl("li", {
      text: "Go to APIs & Services → Library → enable 'Google Drive API'.",
    });
    list.createEl("li", {
      text: "Go to Google Auth Platform (OAuth consent screen) → External → add your Google email as a Test User.",
    });
    list.createEl("li", {
      text: "Go to Clients / Credentials → Create OAuth Client ID → choose 'Desktop app', then paste the Client ID and Client Secret above.",
    });

    // --- Viewer Preferences ---
    new Setting(containerEl).setName("Viewer preferences").setHeading();

    new Setting(containerEl)
      .setName("Default render mode")
      .setDesc(
        "Auto uses native rendering (supports private docs and dark mode on desktop and mobile) and embed for published presentations.",
      )
      .addDropdown((dd) =>
        dd
          .addOption("auto", "Auto (Recommended)")
          .addOption("native", "Native renderer")
          .addOption("pdf", "PDF renderer")
          .addOption("embed", "Google embed (iframe)")
          .setValue(this.plugin.settings.defaultRenderMode)
          .onChange((val) => {
            this.plugin.settings.defaultRenderMode = val as ViewerRenderMode;
            void this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Google Docs and Word appearance")
      .setDesc(
        "Choose between matching your Obsidian theme or original white paper layout.",
      )
      .addDropdown((dd) =>
        dd
          .addOption("theme", "Match Obsidian theme (dark/light)")
          .addOption("paper", "Original white paper")
          .setValue(this.plugin.settings.docsThemeMode)
          .onChange((val) => {
            this.plugin.settings.docsThemeMode = val as DocsThemeMode;
            void this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Google Slides and PowerPoint layout")
      .setDesc(
        "Deck mode lets you swipe or arrow through slides; scroll mode stacks all slides vertically.",
      )
      .addDropdown((dd) =>
        dd
          .addOption("deck", "Single slide deck (swipe / arrows)")
          .addOption("scroll", "Continuous vertical scroll")
          .setValue(this.plugin.settings.slidesLayoutMode)
          .onChange((val) => {
            this.plugin.settings.slidesLayoutMode = val as SlidesLayoutMode;
            void this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Intercept Google Drive links in Reading View")
      .setDesc(
        "Clicking a Google Docs, Sheets, Slides, or Drive link in a note opens it inside a tab. Hold Shift while clicking to open in your external browser.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.interceptLinksInNotes)
          .onChange((val) => {
            this.plugin.settings.interceptLinksInNotes = val;
            void this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Default inline embed height (px)")
      .setDesc(
        "Height for ```gdrive code blocks when no height option is specified (200-2400).",
      )
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.defaultEmbedHeight))
          .onChange((val) => {
            const parsed = Number.parseInt(val, 10);
            if (Number.isFinite(parsed) && parsed >= 200 && parsed <= 2400) {
              this.plugin.settings.defaultEmbedHeight = parsed;
              void this.plugin.saveSettings();
            }
          }),
      );

    new Setting(containerEl)
      .setName("Spreadsheet rows per batch")
      .setDesc(
        "Initial rows rendered in large spreadsheets before showing a Load more button.",
      )
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.sheetRowBatchSize))
          .onChange((val) => {
            const parsed = Number.parseInt(val, 10);
            if (Number.isFinite(parsed) && parsed >= 50 && parsed <= 10000) {
              this.plugin.settings.sheetRowBatchSize = parsed;
              void this.plugin.saveSettings();
            }
          }),
      );

    new Setting(containerEl)
      .setName("Default shortcut folder")
      .setDesc(
        "Vault folder where newly saved .gdoc / .gsheet / .gslides shortcuts are created (blank = vault root).",
      )
      .addText((text) =>
        text
          .setPlaceholder("Google Drive")
          .setValue(this.plugin.settings.shortcutFolder)
          .onChange((val) => {
            this.plugin.settings.shortcutFolder = val
              .trim()
              .replace(/^\/+|\/+$/g, "");
            void this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("In-memory cache duration (minutes)")
      .setDesc(
        "Caches loaded documents in memory for fast tab switching (0 disables caching).",
      )
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.cacheTtlMinutes))
          .onChange((val) => {
            const parsed = Number.parseInt(val, 10);
            if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1440) {
              this.plugin.settings.cacheTtlMinutes = parsed;
              void this.plugin.saveSettings();
            }
          }),
      )
      .addButton((btn) =>
        btn.setButtonText("Clear cache").onClick(() => {
          this.plugin.cache.clear();
          new Notice("Google Drive document cache cleared.");
        }),
      );

    // --- Markdown Conversion ---
    new Setting(containerEl).setName("Markdown conversion").setHeading();

    new Setting(containerEl)
      .setName("Default Markdown notes folder")
      .setDesc(
        "Vault folder where converted Markdown notes are saved (blank = same folder as shortcut file, or vault root).",
      )
      .addText((text) =>
        text
          .setPlaceholder("Google Drive Notes")
          .setValue(this.plugin.settings.markdownOutputFolder)
          .onChange((val) => {
            this.plugin.settings.markdownOutputFolder = val
              .trim()
              .replace(/^\/+|\/+$/g, "");
            void this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Include YAML frontmatter")
      .setDesc(
        "Add source URL, file ID, type, author, and dates as frontmatter properties at the top of converted notes.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.includeFrontmatter)
          .onChange((val) => {
            this.plugin.settings.includeFrontmatter = val;
            void this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Save embedded images to vault")
      .setDesc(
        "Extract embedded images from Docs, Word, Slides, and PowerPoint into your vault attachment folder and embed them in the note.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.saveImagesToVault)
          .onChange((val) => {
            this.plugin.settings.saveImagesToVault = val;
            void this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Open note after conversion")
      .setDesc(
        "Automatically open the newly created Markdown note in a tab after converting a single file.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.openConvertedNote)
          .onChange((val) => {
            this.plugin.settings.openConvertedNote = val;
            void this.plugin.saveSettings();
          }),
      );
  }

  private configureConnectionStatusSetting(setting: Setting): void {
    const signedIn = this.plugin.auth.isSignedIn();
    const email = this.plugin.auth.getSignedInEmail();
    setting
      .setName(signedIn ? `Connected${email ? `: ${email}` : ""}` : "Not connected")
      .setDesc(
        signedIn
          ? "Private and public Google Docs, Sheets, Slides, and Drive Office files can be opened natively on desktop and mobile."
          : "Public and link-shared documents work without signing in. Connect your Google account below to view private documents.",
      );
  }

  private configureClientSecretSetting(setting: Setting): void {
    setting.addText((text) => {
      text.inputEl.type = "password";
      text
        .setPlaceholder("GOCSPX-...")
        .setValue(this.plugin.settings.clientSecret)
        .onChange((value) => {
          this.plugin.settings.clientSecret = value.trim();
          void this.plugin.saveSettings();
        });
      text.inputEl.addClass("gdrive-full-width");
    });
  }

  private configureAuthActionSetting(setting: Setting): void {
    const signedIn = this.plugin.auth.isSignedIn();
    setting.setDesc(
      Platform.isMobileApp
        ? "On mobile, sign in via your browser, then return automatically (if using a redirect bridge) or paste the redirected URL below. Tip: signing in on desktop also syncs tokens if your vault syncs plugin data."
        : "Opens your browser to grant read-only access (drive.readonly) to Google Drive.",
    );

    if (!signedIn) {
      setting.addButton((btn) =>
        btn
          .setButtonText("Sign in with Google")
          .setCta()
          .onClick(() => {
            void this.handleSignIn();
          }),
      );
    } else {
      setting.addButton((btn) =>
        btn.setButtonText("Reconnect").onClick(() => {
          void this.handleReconnect();
        }),
      );
      setting.addButton((btn) =>
        btn
          .setButtonText("Sign out")
          .setClass("mod-warning")
          .onClick(() => {
            void this.handleSignOut();
          }),
      );
    }
  }

  private configureManualAuthSetting(setting: Setting): void {
    setting
      .setDesc(
        "After clicking Allow in your browser, copy the redirected URL (http://127.0.0.1:18539/callback?code=...) or authorization code and paste it here.",
      )
      .addText((text) => {
        text
          .setPlaceholder("http://127.0.0.1:18539/callback?code=4/0A...")
          .setValue(this.manualAuthCode)
          .onChange((val) => {
            this.manualAuthCode = val;
          });
        text.inputEl.addClass("gdrive-full-width");
      })
      .addButton((btn) =>
        btn
          .setButtonText("Verify & connect")
          .setCta()
          .onClick(() => {
            void this.handleCompleteManualAuth();
          }),
      );
  }

  private async handleSignIn(): Promise<void> {
    try {
      const res = await this.plugin.auth.startSignIn();
      if (res.mode === "loopback") {
        new Notice("Browser opened — complete Google sign-in to connect.");
      } else if (res.mode === "bridge") {
        new Notice("Browser opened — you will return automatically.");
      } else {
        new Notice(
          "After approving in your browser, copy the redirected address bar URL and paste it below.",
        );
      }
      this.refreshUi();
    } catch (err) {
      new Notice(err instanceof Error ? err.message : String(err));
    }
  }

  private async handleReconnect(): Promise<void> {
    try {
      await this.plugin.auth.startSignIn();
      this.refreshUi();
    } catch (err) {
      new Notice(err instanceof Error ? err.message : String(err));
    }
  }

  private async handleSignOut(): Promise<void> {
    await this.plugin.auth.signOut();
    new Notice("Signed out of Google Drive.");
    this.refreshUi();
  }

  private async handleCompleteManualAuth(): Promise<void> {
    try {
      await this.plugin.auth.completeManualAuth(this.manualAuthCode);
      this.manualAuthCode = "";
      new Notice("Google Drive connected!");
      this.refreshUi();
    } catch (err) {
      new Notice(err instanceof Error ? err.message : String(err));
    }
  }
}
