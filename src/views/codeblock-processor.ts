import { MarkdownRenderChild, type MarkdownPostProcessorContext } from "obsidian";
import { parseGDriveCodeBlock, parseGoogleDriveUrl } from "../utils/url-parser.ts";
import {
  ViewerController,
  type ViewerControllerDeps,
} from "../renderers/viewer-controller.ts";

class GDriveCodeBlockChild extends MarkdownRenderChild {
  private readonly controller: ViewerController;

  constructor(containerEl: HTMLElement, controller: ViewerController) {
    super(containerEl);
    this.controller = controller;
  }

  onload(): void {
    void this.controller.mount();
  }

  onunload(): void {
    this.controller.dispose();
  }
}

/**
 * Registers the ```gdrive Markdown code block processor for inline document viewing.
 */
export function processGDriveCodeBlock(
  source: string,
  el: HTMLElement,
  ctx: MarkdownPostProcessorContext,
  deps: ViewerControllerDeps,
): void {
  const opts = parseGDriveCodeBlock(source);
  if (!opts) {
    const errEl = el.createDiv({ cls: "gdrive-error-inline" });
    errEl.textContent =
      "Invalid gdrive block. Paste a Google Docs, Sheets, Slides, or Drive URL.";
    return;
  }

  const parsed = parseGoogleDriveUrl(opts.url);
  if (!parsed) {
    const errEl = el.createDiv({ cls: "gdrive-error-inline" });
    errEl.textContent = `Unsupported URL in gdrive block: ${opts.url}`;
    return;
  }

  const heightPx = opts.height ?? deps.getSettings().defaultEmbedHeight;
  const wrapper = el.createDiv({ cls: "gdrive-codeblock-wrapper" });
  wrapper.setCssProps({
    "--gdrive-embed-height": `${Math.max(200, Math.min(2400, heightPx))}px`,
  });

  const controller = new ViewerController(wrapper, deps, {
    parsedUrl: parsed,
    fallbackTitle: opts.title,
    initialMode: opts.mode,
    preferredSheetName: opts.sheet,
    compact: true,
  });

  ctx.addChild(new GDriveCodeBlockChild(wrapper, controller));
}
