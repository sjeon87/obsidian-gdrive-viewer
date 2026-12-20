import { Platform, setIcon } from "obsidian";
import type { GoogleDocKind, ParsedGoogleDriveUrl } from "../types.ts";
import { buildBrowserUrl, buildEmbedUrl } from "../utils/url-parser.ts";

export interface EmbedRendererOptions {
  resolvedKind?: GoogleDocKind;
  onSwitchNative?: () => void;
}

/**
 * Renders Google's hosted /preview or /embed iframe.
 * Ideal for public / published-to-web documents and Desktop sessions.
 */
export class EmbedRenderer {
  private container: HTMLElement;
  private parsedUrl: ParsedGoogleDriveUrl;
  private options: EmbedRendererOptions;

  constructor(
    container: HTMLElement,
    parsedUrl: ParsedGoogleDriveUrl,
    options: EmbedRendererOptions = {},
  ) {
    this.container = container;
    this.parsedUrl = parsedUrl;
    this.options = options;
  }

  render(): void {
    this.container.empty();
    this.container.addClass("gdrive-embed-viewer");

    if (Platform.isMobileApp && !this.parsedUrl.isPublished) {
      const hint = this.container.createDiv({ cls: "gdrive-embed-hint" });
      const iconSpan = hint.createSpan({ cls: "gdrive-btn-icon" });
      setIcon(iconSpan, "info");
      hint.createSpan({
        text: "Embed mode works for public links. For private docs on mobile, switch to Native mode with Google Drive sign-in.",
      });
      if (this.options.onSwitchNative) {
        const switchBtn = hint.createEl("button", {
          cls: "gdrive-btn gdrive-btn-sm",
          text: "Native View",
          attr: { type: "button" },
        });
        switchBtn.addEventListener("click", () => this.options.onSwitchNative?.());
      }
    }

    const embedUrl = buildEmbedUrl(this.parsedUrl, this.options.resolvedKind);
    const frameWrap = this.container.createDiv({ cls: "gdrive-iframe-wrap" });

    frameWrap.createEl("iframe", {
      cls: "gdrive-iframe",
      attr: {
        src: embedUrl,
        frameborder: "0",
        allowfullscreen: "true",
        referrerpolicy: "no-referrer-when-downgrade",
        sandbox:
          "allow-scripts allow-same-origin allow-popups allow-forms allow-presentation",
        title: "Google Drive Embed Preview",
      },
    });

    const footer = this.container.createDiv({ cls: "gdrive-embed-footer" });
    footer.createSpan({
      text: "Having trouble seeing this embed?",
    });
    const openBtn = footer.createEl("button", {
      cls: "gdrive-btn gdrive-btn-sm",
      text: "Open in Google Drive",
      attr: { type: "button" },
    });
    openBtn.addEventListener("click", () => {
      window.open(buildBrowserUrl(this.parsedUrl), "_blank");
    });
  }

  dispose(): void {
    this.container.empty();
  }
}
