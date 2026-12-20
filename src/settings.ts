import {
  type App,
  Notice,
  Platform,
  PluginSettingTab,
  Setting,
} from "obsidian";
import type GDriveViewerPlugin from "./main.ts";
import type {
  DocsThemeMode,
  SlidesLayoutMode,
  ViewerRenderMode,
} from "./types.ts";

export class GDriveViewerSettingTab extends PluginSettingTab {
  private readonly plugin: GDriveViewerPlugin;
  private manualAuthCode = "";

  constructor(app: App, plugin: GDriveViewerPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("gdrive-settings");

    containerEl.createEl("h2", { text: "Google Drive Document Viewer" });

    // --- Account & OAuth section ---
    containerEl.createEl("h3", { text: "Google Drive Account (Private Documents)" });

    const signedIn = this.plugin.auth.isSignedIn();
    const email = this.plugin.auth.getSignedInEmail();

    const statusBox = containerEl.createDiv({
      cls: `gdrive-auth-status ${signedIn ? "is-connected" : "is-disconnected"}`,
    });
    statusBox.createEl("strong", {
      text: signedIn
        ? `Connected${email ? `: ${email}` : ""}`
        : "Not connected",
    });
    statusBox.createDiv({
      cls: "gdrive-auth-status-desc",
      text: signedIn
        ? "Private and public Google Docs, Sheets, Slides, and Drive Office files (.docx, .xlsx, .pptx) can be opened natively on Desktop and Mobile."
        : "Public / link-shared documents work without signing in. Connect your Google account below to view private documents on Desktop and Mobile.",
    });

    new Setting(containerEl)
      .setName("Google OAuth Client ID")
      .setDesc("Desktop (or Web) OAuth 2.0 Client ID from Google Cloud Console with Google Drive API enabled.")
      .addText((text) => {
        text
          .setPlaceholder("1234567890-xxxx.apps.googleusercontent.com")
          .setValue(this.plugin.settings.clientId)
          .onChange(async (value) => {
            this.plugin.settings.clientId = value.trim();
            await this.plugin.saveSettings();
          });
        text.inputEl.style.width = "100%";
      });

    new Setting(containerEl)
      .setName("Google OAuth Client Secret")
      .setDesc("Client Secret paired with your Google OAuth Client ID.")
      .addText((text) => {
        text.inputEl.type = "password";
        text
          .setPlaceholder("GOCSPX-...")
          .setValue(this.plugin.settings.clientSecret)
          .onChange(async (value) => {
            this.plugin.settings.clientSecret = value.trim();
            await this.plugin.saveSettings();
          });
        text.inputEl.style.width = "100%";
      });

    new Setting(containerEl)
      .setName("Custom OAuth Redirect URI (optional, for mobile bridge)")
      .setDesc(
        "Optional HTTPS redirect page (e.g. hosted oauth-bridge/index.html) that forwards back to obsidian://gdrive-viewer-oauth. Leave blank to use automatic desktop loopback or mobile paste.",
      )
      .addText((text) => {
        text
          .setPlaceholder("https://your-site.github.io/oauth-bridge/")
          .setValue(this.plugin.settings.customRedirectUri)
          .onChange(async (value) => {
            this.plugin.settings.customRedirectUri = value.trim();
            await this.plugin.saveSettings();
          });
        text.inputEl.style.width = "100%";
      });

    const authActionSetting = new Setting(containerEl)
      .setName("Google Drive Authentication")
      .setDesc(
        Platform.isMobileApp
          ? "On mobile, sign in via your browser, then return automatically (if using a redirect bridge) or paste the redirected URL below. Tip: signing in on Desktop also syncs tokens if your vault syncs plugin data."
          : "Opens your browser to grant read-only access (drive.readonly) to Google Drive.",
      );

    if (!signedIn) {
      authActionSetting.addButton((btn) =>
        btn
          .setButtonText("Sign in with Google")
          .setCta()
          .onClick(async () => {
            try {
              const res = await this.plugin.auth.startSignIn();
              if (res.mode === "loopback") {
                new Notice("Browser opened — complete Google sign-in to connect.");
              } else if (res.mode === "bridge") {
                new Notice("Browser opened — you will return to Obsidian automatically.");
              } else {
                new Notice(
                  "After approving in your browser, copy the redirected address bar URL and paste it below.",
                );
              }
              this.display();
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              new Notice(msg);
            }
          }),
      );
    } else {
      authActionSetting.addButton((btn) =>
        btn.setButtonText("Reconnect").onClick(async () => {
          try {
            await this.plugin.auth.startSignIn();
            this.display();
          } catch (err) {
            new Notice(err instanceof Error ? err.message : String(err));
          }
        }),
      );
      authActionSetting.addButton((btn) =>
        btn
          .setButtonText("Sign out")
          .setWarning()
          .onClick(async () => {
            await this.plugin.auth.signOut();
            new Notice("Signed out of Google Drive.");
            this.display();
          }),
      );
    }

    // Manual / Mobile OAuth completion box (shown when a manual/bridge session is pending)
    if (this.plugin.auth.hasPendingManualAuth()) {
      new Setting(containerEl)
        .setName("Complete Sign-in (Paste Redirect URL or Code)")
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
          text.inputEl.style.width = "100%";
        })
        .addButton((btn) =>
          btn
            .setButtonText("Verify & Connect")
            .setCta()
            .onClick(async () => {
              try {
                await this.plugin.auth.completeManualAuth(this.manualAuthCode);
                this.manualAuthCode = "";
                new Notice("Google Drive connected!");
                this.display();
              } catch (err) {
                new Notice(err instanceof Error ? err.message : String(err));
              }
            }),
        );
    }

    // Collapsible quick guide
    const details = containerEl.createEl("details", { cls: "gdrive-setup-guide" });
    details.createEl("summary", {
      text: "Quick setup guide: Creating a free Google Cloud OAuth Client ID",
    });
    const list = details.createEl("ol");
    list.createEl("li", {
      text: "Open Google Cloud Console (console.cloud.google.com) and create/select a project.",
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
    containerEl.createEl("h3", { text: "Viewer Preferences" });

    new Setting(containerEl)
      .setName("Default render mode")
      .setDesc(
        "Auto uses Native rendering (best for Desktop & Mobile, supports private docs & dark mode) and Embed for published presentations.",
      )
      .addDropdown((dd) =>
        dd
          .addOption("auto", "Auto (Recommended)")
          .addOption("native", "Native Renderer")
          .addOption("pdf", "PDF Renderer")
          .addOption("embed", "Google Embed (iframe)")
          .setValue(this.plugin.settings.defaultRenderMode)
          .onChange(async (val) => {
            this.plugin.settings.defaultRenderMode = val as ViewerRenderMode;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Google Docs / Word appearance")
      .setDesc("Choose between adapting to your Obsidian theme or original white paper layout.")
      .addDropdown((dd) =>
        dd
          .addOption("theme", "Match Obsidian Theme (Dark/Light)")
          .addOption("paper", "Original White Paper")
          .setValue(this.plugin.settings.docsThemeMode)
          .onChange(async (val) => {
            this.plugin.settings.docsThemeMode = val as DocsThemeMode;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Google Slides / PowerPoint layout")
      .setDesc("Deck mode lets you swipe/arrow through slides; Scroll mode stacks all slides vertically.")
      .addDropdown((dd) =>
        dd
          .addOption("deck", "Single Slide Deck (Swipe / Arrows)")
          .addOption("scroll", "Continuous Vertical Scroll")
          .setValue(this.plugin.settings.slidesLayoutMode)
          .onChange(async (val) => {
            this.plugin.settings.slidesLayoutMode = val as SlidesLayoutMode;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Intercept Google Drive links in Reading View")
      .setDesc(
        "Clicking a Google Docs, Sheets, Slides, or Drive link in a note opens it inside Obsidian. Hold Shift while clicking to open in your external browser.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.interceptLinksInNotes)
          .onChange(async (val) => {
            this.plugin.settings.interceptLinksInNotes = val;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Default inline embed height (px)")
      .setDesc("Height for ```gdrive code blocks when no height option is specified (200–2400).")
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.defaultEmbedHeight))
          .onChange(async (val) => {
            const parsed = Number.parseInt(val, 10);
            if (Number.isFinite(parsed) && parsed >= 200 && parsed <= 2400) {
              this.plugin.settings.defaultEmbedHeight = parsed;
              await this.plugin.saveSettings();
            }
          }),
      );

    new Setting(containerEl)
      .setName("Spreadsheet rows per batch")
      .setDesc("Initial rows rendered in large spreadsheets before showing a 'Load more' button.")
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.sheetRowBatchSize))
          .onChange(async (val) => {
            const parsed = Number.parseInt(val, 10);
            if (Number.isFinite(parsed) && parsed >= 50 && parsed <= 10000) {
              this.plugin.settings.sheetRowBatchSize = parsed;
              await this.plugin.saveSettings();
            }
          }),
      );

    new Setting(containerEl)
      .setName("Default shortcut folder")
      .setDesc("Vault folder where newly saved .gdoc / .gsheet / .gslides shortcuts are created (blank = vault root).")
      .addText((text) =>
        text
          .setPlaceholder("Google Drive")
          .setValue(this.plugin.settings.shortcutFolder)
          .onChange(async (val) => {
            this.plugin.settings.shortcutFolder = val.trim().replace(/^\/+|\/+$/g, "");
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("In-memory cache duration (minutes)")
      .setDesc("Caches loaded documents in memory for fast tab switching (0 disables caching).")
      .addText((text) =>
        text
          .setValue(String(this.plugin.settings.cacheTtlMinutes))
          .onChange(async (val) => {
            const parsed = Number.parseInt(val, 10);
            if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1440) {
              this.plugin.settings.cacheTtlMinutes = parsed;
              await this.plugin.saveSettings();
            }
          }),
      )
      .addButton((btn) =>
        btn.setButtonText("Clear Cache").onClick(() => {
          this.plugin.cache.clear();
          new Notice("Google Drive document cache cleared.");
        }),
      );
  }
}
