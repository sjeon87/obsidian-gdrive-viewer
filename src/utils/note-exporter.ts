import {
  type App,
  Notice,
  TFile,
  TFolder,
  loadPdfJs,
  normalizePath,
} from "obsidian";
import type {
  DriveFileMetadata,
  GDriveViewerSettings,
  LoadedDocumentResult,
  ParsedGoogleDriveUrl,
} from "../types.ts";
import type { GoogleDriveClient } from "../api/drive-client.ts";
import type { GoogleAuthManager } from "../auth/google-auth.ts";
import type { DocumentCache } from "./cache.ts";
import { parseGDriveShortcutFile } from "./url-parser.ts";
import {
  convertLoadedDocumentToMarkdown,
  pdfTextItemsToMarkdown,
  sanitizeNoteFileName,
  type ExtractedImageAsset,
  type PdfTextItemLike,
} from "./markdown-converter.ts";

interface PdfTextContentProxy {
  items: PdfTextItemLike[];
}

interface PdfPageTextProxy {
  getTextContent(): Promise<PdfTextContentProxy>;
}

interface PdfDocumentTextProxy {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfPageTextProxy>;
  destroy(): Promise<void> | void;
}

interface PdfJsTextLib {
  getDocument(params: { data: Uint8Array }): {
    promise: Promise<PdfDocumentTextProxy>;
  };
}

export interface ConvertTarget {
  parsedUrl: ParsedGoogleDriveUrl;
  fallbackTitle?: string;
  /** Reuse already-loaded document when available (e.g. from an open tab). */
  loadedResult?: LoadedDocumentResult;
  /** Optional Drive file metadata (e.g. from DriveBrowserModal). */
  metadata?: DriveFileMetadata;
  /** Vault path of source .gdoc/.gsheet/.gslides file (used for default sibling folder). */
  sourceFilePath?: string;
}

export interface ConvertNoteOptions {
  /** Override whether to open the newly created Markdown note in a tab. */
  openAfterCreate?: boolean;
  /** Suppress per-file progress/result notices (used during batch conversion). */
  silent?: boolean;
}

export interface BatchConvertResult {
  succeeded: TFile[];
  failed: Array<{ title: string; error: string }>;
}

export interface MarkdownNoteExporterDeps {
  app: App;
  driveClient: GoogleDriveClient;
  auth: GoogleAuthManager;
  cache: DocumentCache<LoadedDocumentResult>;
  getSettings: () => GDriveViewerSettings;
}

export const SHORTCUT_EXTENSIONS = new Set(["gdoc", "gsheet", "gslides"]);

export function isGDriveShortcutFile(file: unknown): file is TFile {
  return (
    file instanceof TFile &&
    SHORTCUT_EXTENSIONS.has(file.extension.toLowerCase())
  );
}

/**
 * Extracts text from all pages of a PDF using Obsidian's built-in PDF.js.
 */
async function extractPdfPagesText(bytes: Uint8Array): Promise<string[]> {
  const pdfjsLib = (await loadPdfJs()) as PdfJsTextLib;
  // Copy bytes so PDF.js worker transfer cannot detach cached Uint8Array
  const copy = new Uint8Array(bytes);
  const pdfDoc = await pdfjsLib.getDocument({ data: copy }).promise;
  try {
    const pages: string[] = [];
    for (let p = 1; p <= pdfDoc.numPages; p++) {
      const page = await pdfDoc.getPage(p);
      const textContent = await page.getTextContent();
      pages.push(pdfTextItemsToMarkdown(textContent.items));
    }
    return pages;
  } finally {
    await Promise.resolve(pdfDoc.destroy()).catch(() => undefined);
  }
}

function getParentFolderPath(filePath: string): string {
  const normalized = normalizePath(filePath);
  const idx = normalized.lastIndexOf("/");
  return idx > 0 ? normalized.slice(0, idx) : "";
}

async function ensureFolderExists(app: App, folderPath: string): Promise<void> {
  const cleaned = folderPath.trim().replace(/^\/+|\/+$/g, "");
  if (!cleaned) return;

  const segments = normalizePath(cleaned).split("/").filter(Boolean);
  let current = "";
  for (const seg of segments) {
    current = current ? `${current}/${seg}` : seg;
    const existing = app.vault.getAbstractFileByPath(current);
    if (!existing) {
      await app.vault.createFolder(current);
    } else if (!(existing instanceof TFolder)) {
      throw new Error(`Cannot create folder "${current}": a file with that name already exists.`);
    }
  }
}

function sanitizeAssetPrefix(baseName: string): string {
  const cleaned = baseName
    .replace(/[\\/:*?"<>|#^[\]\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.slice(0, 48) || "gdrive";
}

/**
 * Converts Google Drive documents (opened in tabs/embeds, selected in Drive Browser,
 * linked by URL, or stored as .gdoc/.gsheet/.gslides shortcut files) into vault Markdown notes.
 */
export class MarkdownNoteExporter {
  private readonly deps: MarkdownNoteExporterDeps;

  constructor(deps: MarkdownNoteExporterDeps) {
    this.deps = deps;
  }

  async convertToMarkdownNote(
    target: ConvertTarget,
    options: ConvertNoteOptions = {},
  ): Promise<TFile> {
    const settings = this.deps.getSettings();
    const displayLabel =
      target.fallbackTitle ||
      target.metadata?.name ||
      target.loadedResult?.metadata?.name ||
      "Google Drive document";

    const progressNotice = options.silent
      ? null
      : new Notice(`Converting "${displayLabel}" to Markdown…`, 0);

    try {
      const loaded = await this.resolveDocumentForMarkdown(target);

      let pdfPages: string[] | undefined;
      if (loaded.payload.kind === "pdf") {
        try {
          pdfPages = await extractPdfPagesText(loaded.payload.bytes);
        } catch (err) {
          console.warn("[gdrive-viewer] PDF text extraction failed:", err);
          pdfPages = [];
        }
      }

      const converted = convertLoadedDocumentToMarkdown(loaded, {
        includeFrontmatter: settings.includeFrontmatter,
        extractImages: settings.saveImagesToVault,
        pdfPages,
      });

      const folder = this.resolveOutputFolder(target.sourceFilePath);
      await ensureFolderExists(this.deps.app, folder);

      const baseName = sanitizeNoteFileName(converted.title);
      const notePath = this.resolveUniqueNotePath(folder, baseName);

      const { markdown: finalMarkdown, savedImageCount } =
        await this.materializeImageAssets(
          converted.markdown,
          converted.assets,
          baseName,
          notePath,
        );

      const createdFile = await this.deps.app.vault.create(notePath, finalMarkdown);

      progressNotice?.hide();

      const shouldOpen = options.openAfterCreate ?? settings.openConvertedNote;
      if (shouldOpen) {
        const leaf = this.deps.app.workspace.getLeaf("tab");
        await leaf.openFile(createdFile);
      }

      if (!options.silent) {
        const imgSuffix =
          savedImageCount > 0
            ? ` (${savedImageCount} ${savedImageCount === 1 ? "image" : "images"})`
            : "";
        new Notice(`Saved Markdown note: ${createdFile.path}${imgSuffix}`);
      }

      return createdFile;
    } catch (err) {
      progressNotice?.hide();
      if (!options.silent) {
        const msg = err instanceof Error ? err.message : String(err);
        new Notice(`Markdown conversion failed: ${msg}`, 7000);
      }
      throw err;
    }
  }

  async convertShortcutFile(
    file: TFile,
    options: ConvertNoteOptions = {},
  ): Promise<TFile> {
    const rawContent = await this.deps.app.vault.read(file);
    const parsed = parseGDriveShortcutFile(rawContent, file.extension);
    if (!parsed) {
      const msg = `Invalid Google Drive shortcut file: ${file.path}`;
      if (!options.silent) {
        new Notice(msg, 6000);
      }
      throw new Error(msg);
    }

    return this.convertToMarkdownNote(
      {
        parsedUrl: parsed,
        fallbackTitle: file.basename,
        sourceFilePath: file.path,
      },
      options,
    );
  }

  async convertManyToMarkdownNotes(
    targets: ConvertTarget[],
  ): Promise<BatchConvertResult> {
    if (targets.length === 0) {
      return { succeeded: [], failed: [] };
    }
    if (targets.length === 1) {
      try {
        const created = await this.convertToMarkdownNote(targets[0]);
        return { succeeded: [created], failed: [] };
      } catch (err) {
        return {
          succeeded: [],
          failed: [
            {
              title: targets[0].fallbackTitle || targets[0].parsedUrl.fileId,
              error: err instanceof Error ? err.message : String(err),
            },
          ],
        };
      }
    }

    const succeeded: TFile[] = [];
    const failed: Array<{ title: string; error: string }> = [];
    const progress = new Notice(
      `Converting 1 / ${targets.length} to Markdown…`,
      0,
    );

    try {
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i];
        const label = t.fallbackTitle || t.metadata?.name || t.parsedUrl.fileId;
        progress.setMessage(
          `Converting ${i + 1} / ${targets.length}: ${label}…`,
        );
        try {
          const created = await this.convertToMarkdownNote(t, {
            openAfterCreate: false,
            silent: true,
          });
          succeeded.push(created);
        } catch (err) {
          failed.push({
            title: label,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    } finally {
      progress.hide();
    }

    this.notifyBatchSummary(succeeded, failed, targets.length);

    if (succeeded.length === 1 && this.deps.getSettings().openConvertedNote) {
      const leaf = this.deps.app.workspace.getLeaf("tab");
      await leaf.openFile(succeeded[0]);
    }

    return { succeeded, failed };
  }

  async convertShortcutFiles(files: TFile[]): Promise<BatchConvertResult> {
    if (files.length === 0) {
      return { succeeded: [], failed: [] };
    }
    if (files.length === 1) {
      try {
        const created = await this.convertShortcutFile(files[0]);
        return { succeeded: [created], failed: [] };
      } catch (err) {
        return {
          succeeded: [],
          failed: [
            {
              title: files[0].basename,
              error: err instanceof Error ? err.message : String(err),
            },
          ],
        };
      }
    }

    const succeeded: TFile[] = [];
    const failed: Array<{ title: string; error: string }> = [];
    const progress = new Notice(
      `Converting 1 / ${files.length} to Markdown…`,
      0,
    );

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        progress.setMessage(
          `Converting ${i + 1} / ${files.length}: ${file.basename}…`,
        );
        try {
          const created = await this.convertShortcutFile(file, {
            openAfterCreate: false,
            silent: true,
          });
          succeeded.push(created);
        } catch (err) {
          failed.push({
            title: file.basename,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    } finally {
      progress.hide();
    }

    this.notifyBatchSummary(succeeded, failed, files.length);

    if (succeeded.length === 1 && this.deps.getSettings().openConvertedNote) {
      const leaf = this.deps.app.workspace.getLeaf("tab");
      await leaf.openFile(succeeded[0]);
    }

    return { succeeded, failed };
  }

  private notifyBatchSummary(
    succeeded: TFile[],
    failed: Array<{ title: string; error: string }>,
    total: number,
  ): void {
    if (failed.length === 0) {
      new Notice(
        `Converted ${succeeded.length} ${succeeded.length === 1 ? "file" : "files"} to Markdown notes.`,
        5000,
      );
      return;
    }

    if (succeeded.length === 0) {
      const firstErr = failed[0]?.error || "Unknown error";
      new Notice(
        `Failed to convert ${failed.length} ${failed.length === 1 ? "file" : "files"}: ${firstErr}`,
        8000,
      );
      return;
    }

    const failedNames = failed
      .slice(0, 3)
      .map((f) => f.title)
      .join(", ");
    const suffix = failed.length > 3 ? ` (+${failed.length - 3} more)` : "";
    new Notice(
      `Converted ${succeeded.length} / ${total} files to Markdown. Failed: ${failedNames}${suffix}`,
      8000,
    );
  }

  private async resolveDocumentForMarkdown(
    target: ConvertTarget,
  ): Promise<LoadedDocumentResult> {
    const existing = target.loadedResult;

    // Reuse already-loaded native payload whenever it already has full rich structure
    if (existing) {
      const payload = existing.payload;
      const isRichNative =
        payload.kind === "html-doc" ||
        payload.kind === "spreadsheet" ||
        payload.kind === "pptx-deck" ||
        (payload.kind === "pdf" &&
          !payload.isPresentation &&
          existing.resolvedKind === "pdf");

      if (isRichNative) {
        return this.mergeMetadata(existing, target.metadata);
      }
    }

    const signedInTag = this.deps.auth.isSignedIn() ? "auth" : "pub";
    const isPresentationHint =
      target.parsedUrl.kind === "presentation" ||
      existing?.resolvedKind === "presentation" ||
      existing?.payload.kind === "pdf" && existing.payload.isPresentation;

    const cacheKey = isPresentationHint
      ? `${target.parsedUrl.fileId}:pptx-md:${signedInTag}`
      : `${target.parsedUrl.fileId}:native:${signedInTag}`;

    const cached = this.deps.cache.get(cacheKey);
    if (cached) {
      return this.mergeMetadata(cached, target.metadata);
    }

    const ttlMs = Math.max(0, this.deps.getSettings().cacheTtlMinutes) * 60_000;

    try {
      const loaded = await this.deps.driveClient.loadDocument(target.parsedUrl, {
        forcePdf: false,
        preferPptxForSlides: true,
        fallbackTitle: target.fallbackTitle || target.metadata?.name,
      });
      if (ttlMs > 0) {
        this.deps.cache.set(cacheKey, loaded, ttlMs);
      }
      return this.mergeMetadata(loaded, target.metadata);
    } catch (err) {
      // If we already had a loaded PDF/Slides fallback in the open tab, use it instead of failing
      if (existing) {
        return this.mergeMetadata(existing, target.metadata);
      }
      throw err;
    }
  }

  private mergeMetadata(
    result: LoadedDocumentResult,
    metadata?: DriveFileMetadata,
  ): LoadedDocumentResult {
    if (!metadata || result.metadata) return result;
    return {
      ...result,
      metadata,
    };
  }

  private resolveOutputFolder(sourceFilePath?: string): string {
    const configured = this.deps
      .getSettings()
      .markdownOutputFolder.trim()
      .replace(/^\/+|\/+$/g, "");
    if (configured) return configured;
    if (sourceFilePath) {
      return getParentFolderPath(sourceFilePath);
    }
    return "";
  }

  private resolveUniqueNotePath(folder: string, baseName: string): string {
    let candidate = normalizePath(
      folder ? `${folder}/${baseName}.md` : `${baseName}.md`,
    );
    let suffix = 1;
    while (this.deps.app.vault.getAbstractFileByPath(candidate)) {
      candidate = normalizePath(
        folder
          ? `${folder}/${baseName} (${suffix}).md`
          : `${baseName} (${suffix}).md`,
      );
      suffix++;
    }
    return candidate;
  }

  private async materializeImageAssets(
    markdown: string,
    assets: ExtractedImageAsset[],
    noteBaseName: string,
    notePath: string,
  ): Promise<{ markdown: string; savedImageCount: number }> {
    if (assets.length === 0) {
      return { markdown, savedImageCount: 0 };
    }

    let output = markdown;
    let savedImageCount = 0;
    const prefix = sanitizeAssetPrefix(noteBaseName);

    for (let i = 0; i < assets.length; i++) {
      const asset = assets[i];
      const suggestedName = `${prefix}-img-${i + 1}.${asset.extension}`;
      try {
        const attachPath = normalizePath(
          await this.deps.app.fileManager.getAvailablePathForAttachment(
            suggestedName,
            notePath,
          ),
        );
        const attachFolder = getParentFolderPath(attachPath);
        if (attachFolder) {
          await ensureFolderExists(this.deps.app, attachFolder);
        }

        const arrayBuf = asset.bytes.buffer.slice(
          asset.bytes.byteOffset,
          asset.bytes.byteOffset + asset.bytes.byteLength,
        ) as ArrayBuffer;
        const imgFile = await this.deps.app.vault.createBinary(
          attachPath,
          arrayBuf,
        );

        const rawLink = this.deps.app.fileManager.generateMarkdownLink(
          imgFile,
          notePath,
          undefined,
          asset.alt || undefined,
        );
        const embedLink = rawLink.startsWith("!") ? rawLink : `!${rawLink}`;
        output = output.split(asset.placeholder).join(embedLink);
        savedImageCount++;
      } catch (err) {
        console.warn("[gdrive-viewer] Failed to save embedded image:", err);
        output = output.split(asset.placeholder).join("");
      }
    }

    return { markdown: output, savedImageCount };
  }
}
