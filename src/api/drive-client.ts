import { requestUrl, type RequestUrlResponse } from "obsidian";
import { unzipSync } from "fflate";
import type {
  DriveFileMetadata,
  GoogleDocKind,
  LoadedDocumentPayload,
  LoadedDocumentResult,
  ParsedGoogleDriveUrl,
} from "../types.ts";
import { GOOGLE_MIME_TYPES } from "../types.ts";
import type { GoogleAuthManager } from "../auth/google-auth.ts";
import { mimeTypeToKind } from "../utils/url-parser.ts";
import { parseGoogleDocHtml, parseGoogleDocZip } from "../parsers/gdoc-zip-parser.ts";
import { parseCsv, parseXlsx } from "../parsers/xlsx-parser.ts";
import { parseDocx } from "../parsers/docx-parser.ts";
import { parsePptx } from "../parsers/pptx-parser.ts";

export type DriveErrorCode =
  | "AUTH_REQUIRED"
  | "ACCESS_DENIED"
  | "NOT_FOUND"
  | "EXPORT_TOO_LARGE"
  | "UNSUPPORTED_FORMAT"
  | "NETWORK_ERROR";

export class DriveError extends Error {
  readonly code: DriveErrorCode;
  readonly httpStatus?: number;

  constructor(code: DriveErrorCode, message: string, httpStatus?: number) {
    super(message);
    this.name = "DriveError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";

const SUPPORTED_LIST_MIME_TYPES = [
  GOOGLE_MIME_TYPES.DOCUMENT,
  GOOGLE_MIME_TYPES.SPREADSHEET,
  GOOGLE_MIME_TYPES.PRESENTATION,
  GOOGLE_MIME_TYPES.DOCX,
  GOOGLE_MIME_TYPES.XLSX,
  GOOGLE_MIME_TYPES.CSV,
  GOOGLE_MIME_TYPES.PPTX,
  GOOGLE_MIME_TYPES.PDF,
];

function startsWithMagic(bytes: Uint8Array, ascii: string): boolean {
  if (bytes.length < ascii.length) return false;
  for (let i = 0; i < ascii.length; i++) {
    if (bytes[i] !== ascii.charCodeAt(i)) return false;
  }
  return true;
}

function isZipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function isPdfBytes(bytes: Uint8Array): boolean {
  return startsWithMagic(bytes, "%PDF");
}

function looksLikeGoogleAuthWallHtml(text: string): boolean {
  const sample = text.slice(0, 8000);
  return (
    sample.includes("accounts.google.com/ServiceLogin") ||
    sample.includes("accounts.google.com/v3/signin") ||
    sample.includes("gaia_loginform") ||
    sample.includes("Sign in - Google Accounts") ||
    sample.includes("Google Docs: Sign-in") ||
    sample.includes("Google Drive: Sign-in") ||
    sample.includes("You need access") ||
    sample.includes("액세스 권한이 필요합니다")
  );
}

function extractDriveApiErrorMessage(text: string): { reason?: string; message: string } {
  try {
    const parsed = JSON.parse(text) as {
      error?: {
        message?: string;
        errors?: Array<{ reason?: string; message?: string }>;
      };
    };
    const reason = parsed.error?.errors?.[0]?.reason;
    const message = parsed.error?.message ?? text.slice(0, 200);
    return { reason, message };
  } catch {
    return { message: text.slice(0, 200) };
  }
}

export interface LoadDocumentOptions {
  forcePdf?: boolean;
  /** Prefer exporting Google Slides as .pptx for structured Markdown conversion. */
  preferPptxForSlides?: boolean;
  fallbackTitle?: string;
}

export class GoogleDriveClient {
  private readonly auth: GoogleAuthManager;

  constructor(auth: GoogleAuthManager) {
    this.auth = auth;
  }

  private async authedRequest(
    url: string,
    resourceKey?: string,
    fileId?: string,
    retryOn401 = true,
  ): Promise<RequestUrlResponse> {
    const token = await this.auth.getValidAccessToken(false);
    if (!token) {
      throw new DriveError("AUTH_REQUIRED", "Google account is not signed in.");
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
    };
    if (resourceKey && fileId) {
      headers["X-Goog-Drive-Resource-Keys"] = `${fileId}/${resourceKey}`;
    }

    const resp = await requestUrl({
      url,
      method: "GET",
      headers,
      throw: false,
    });

    if (resp.status === 401 && retryOn401) {
      const refreshed = await this.auth.getValidAccessToken(true);
      if (refreshed) {
        return this.authedRequest(url, resourceKey, fileId, false);
      }
    }

    return resp;
  }

  private assertApiSuccess(resp: RequestUrlResponse): void {
    if (resp.status >= 200 && resp.status < 300) return;

    const { reason, message } = extractDriveApiErrorMessage(resp.text);
    if (resp.status === 401) {
      throw new DriveError("AUTH_REQUIRED", message || "Authentication expired.", 401);
    }
    if (resp.status === 404) {
      throw new DriveError("NOT_FOUND", message || "Document not found on Google Drive.", 404);
    }
    if (resp.status === 403 && reason === "exportSizeLimitExceeded") {
      throw new DriveError(
        "EXPORT_TOO_LARGE",
        "This document exceeds Google Drive's 10 MB export limit. Switch to Embed view or open it in Google Drive.",
        403,
      );
    }
    if (resp.status === 403) {
      throw new DriveError(
        "ACCESS_DENIED",
        message || "You do not have permission to access this document.",
        403,
      );
    }
    throw new DriveError(
      "NETWORK_ERROR",
      message || `Google Drive request failed (HTTP ${resp.status}).`,
      resp.status,
    );
  }

  async getFileMetadata(
    fileId: string,
    resourceKey?: string,
  ): Promise<DriveFileMetadata> {
    const fields = encodeURIComponent(
      "id,name,mimeType,modifiedTime,size,webViewLink,iconLink,owners(displayName,emailAddress)",
    );
    const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=${fields}&supportsAllDrives=true`;
    const resp = await this.authedRequest(url, resourceKey, fileId);
    this.assertApiSuccess(resp);
    return resp.json as DriveFileMetadata;
  }

  /**
   * Search and list supported Google Drive documents (Docs, Sheets, Slides, Office, PDF).
   */
  async listDocuments(options: {
    query?: string;
    category?: "all" | "document" | "spreadsheet" | "presentation" | "pdf";
    pageSize?: number;
  } = {}): Promise<DriveFileMetadata[]> {
    const { query = "", category = "all", pageSize = 40 } = options;

    let mimeFilter: string[];
    switch (category) {
      case "document":
        mimeFilter = [GOOGLE_MIME_TYPES.DOCUMENT, GOOGLE_MIME_TYPES.DOCX];
        break;
      case "spreadsheet":
        mimeFilter = [
          GOOGLE_MIME_TYPES.SPREADSHEET,
          GOOGLE_MIME_TYPES.XLSX,
          GOOGLE_MIME_TYPES.CSV,
        ];
        break;
      case "presentation":
        mimeFilter = [GOOGLE_MIME_TYPES.PRESENTATION, GOOGLE_MIME_TYPES.PPTX];
        break;
      case "pdf":
        mimeFilter = [GOOGLE_MIME_TYPES.PDF];
        break;
      default:
        mimeFilter = SUPPORTED_LIST_MIME_TYPES;
    }

    const mimeClause = mimeFilter.map((m) => `mimeType='${m}'`).join(" or ");
    const clauses = [`trashed=false`, `(${mimeClause})`];
    const trimmedQuery = query.trim();
    if (trimmedQuery) {
      const escaped = trimmedQuery.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
      clauses.push(`name contains '${escaped}'`);
    }

    const params = new URLSearchParams({
      q: clauses.join(" and "),
      orderBy: "modifiedTime desc",
      pageSize: String(pageSize),
      fields:
        "files(id,name,mimeType,modifiedTime,size,webViewLink,iconLink,owners(displayName,emailAddress))",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });

    const resp = await this.authedRequest(
      `${DRIVE_API_BASE}/files?${params.toString()}`,
    );
    this.assertApiSuccess(resp);
    const json = resp.json as { files?: DriveFileMetadata[] };
    return json.files ?? [];
  }

  /**
   * Load and parse a Google Drive document (either via Drive API when signed in,
   * or via public export URLs when unauthenticated / published).
   */
  async loadDocument(
    parsedUrl: ParsedGoogleDriveUrl,
    options: LoadDocumentOptions = {},
  ): Promise<LoadedDocumentResult> {
    if (this.auth.isSignedIn() && !parsedUrl.isPublished) {
      try {
        return await this.loadAuthenticated(parsedUrl, options);
      } catch (err) {
        // If Drive API fails because the file is a public link outside Drive scope or auth failed,
        // still let callers see the real DriveError (or try public fallback only if auth token missing).
        if (err instanceof DriveError && err.code === "AUTH_REQUIRED") {
          return this.loadPublic(parsedUrl, options);
        }
        throw err;
      }
    }

    return this.loadPublic(parsedUrl, options);
  }

  private async loadAuthenticated(
    parsedUrl: ParsedGoogleDriveUrl,
    options: LoadDocumentOptions,
  ): Promise<LoadedDocumentResult> {
    const metadata = await this.getFileMetadata(
      parsedUrl.fileId,
      parsedUrl.resourceKey,
    );
    const title = metadata.name || options.fallbackTitle || "Google Drive Document";
    const resolvedKind = mimeTypeToKind(metadata.mimeType);
    const forcePdf = Boolean(options.forcePdf);

    let payload: LoadedDocumentPayload;

    switch (metadata.mimeType) {
      case GOOGLE_MIME_TYPES.DOCUMENT: {
        if (forcePdf) {
          const pdfBytes = await this.exportAuthedBytes(
            parsedUrl,
            GOOGLE_MIME_TYPES.PDF,
          );
          payload = {
            kind: "pdf",
            title,
            bytes: pdfBytes,
            isPresentation: false,
          };
        } else {
          try {
            const zipBytes = await this.exportAuthedBytes(
              parsedUrl,
              "application/zip",
            );
            payload = parseGoogleDocZip(zipBytes, title);
          } catch (err) {
            // Fallback to plain HTML export if zip fails
            if (err instanceof DriveError && err.code === "EXPORT_TOO_LARGE") {
              throw err;
            }
            const htmlResp = await this.exportAuthedResponse(
              parsedUrl,
              "text/html",
            );
            payload = parseGoogleDocHtml(htmlResp.text, title);
          }
        }
        break;
      }

      case GOOGLE_MIME_TYPES.SPREADSHEET: {
        if (forcePdf) {
          const pdfBytes = await this.exportAuthedBytes(
            parsedUrl,
            GOOGLE_MIME_TYPES.PDF,
          );
          payload = {
            kind: "pdf",
            title,
            bytes: pdfBytes,
            isPresentation: false,
          };
        } else {
          const xlsxBytes = await this.exportAuthedBytes(
            parsedUrl,
            GOOGLE_MIME_TYPES.XLSX,
          );
          payload = parseXlsx(xlsxBytes, title);
        }
        break;
      }

      case GOOGLE_MIME_TYPES.PRESENTATION: {
        if (options.preferPptxForSlides && !forcePdf) {
          try {
            const pptxBytes = await this.exportAuthedBytes(
              parsedUrl,
              GOOGLE_MIME_TYPES.PPTX,
            );
            payload = parsePptx(pptxBytes, title);
            break;
          } catch (err) {
            if (err instanceof DriveError && err.code === "AUTH_REQUIRED") {
              throw err;
            }
            // Fall back to PDF + plain-text notes export below
          }
        }
        const [pdfBytes, notesText] = await Promise.all([
          this.exportAuthedBytes(parsedUrl, GOOGLE_MIME_TYPES.PDF),
          this.exportAuthedResponse(parsedUrl, "text/plain")
            .then((r) => r.text)
            .catch(() => undefined),
        ]);
        payload = {
          kind: "pdf",
          title,
          bytes: pdfBytes,
          isPresentation: true,
          notesText,
        };
        break;
      }

      case GOOGLE_MIME_TYPES.DOCX: {
        const bytes = await this.downloadAuthedMedia(parsedUrl);
        payload = parseDocx(bytes, title);
        break;
      }

      case GOOGLE_MIME_TYPES.XLSX: {
        const bytes = await this.downloadAuthedMedia(parsedUrl);
        payload = parseXlsx(bytes, title);
        break;
      }

      case GOOGLE_MIME_TYPES.CSV: {
        const resp = await this.downloadAuthedMediaResponse(parsedUrl);
        payload = parseCsv(resp.text, title);
        break;
      }

      case GOOGLE_MIME_TYPES.PPTX: {
        const bytes = await this.downloadAuthedMedia(parsedUrl);
        payload = parsePptx(bytes, title);
        break;
      }

      case GOOGLE_MIME_TYPES.PDF: {
        const bytes = await this.downloadAuthedMedia(parsedUrl);
        payload = {
          kind: "pdf",
          title,
          bytes,
          isPresentation: false,
        };
        break;
      }

      default:
        throw new DriveError(
          "UNSUPPORTED_FORMAT",
          `File type "${metadata.mimeType}" is not supported for native rendering. Switch to Embed view or open it in Google Drive.`,
        );
    }

    return {
      parsedUrl,
      resolvedKind: resolvedKind !== "unknown" ? resolvedKind : parsedUrl.kind,
      metadata,
      payload,
      fetchedAt: Date.now(),
      authenticated: true,
    };
  }

  private async exportAuthedResponse(
    parsedUrl: ParsedGoogleDriveUrl,
    mimeType: string,
  ): Promise<RequestUrlResponse> {
    const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(parsedUrl.fileId)}/export?mimeType=${encodeURIComponent(mimeType)}`;
    const resp = await this.authedRequest(url, parsedUrl.resourceKey, parsedUrl.fileId);
    this.assertApiSuccess(resp);
    return resp;
  }

  private async exportAuthedBytes(
    parsedUrl: ParsedGoogleDriveUrl,
    mimeType: string,
  ): Promise<Uint8Array> {
    const resp = await this.exportAuthedResponse(parsedUrl, mimeType);
    return new Uint8Array(resp.arrayBuffer);
  }

  private async downloadAuthedMediaResponse(
    parsedUrl: ParsedGoogleDriveUrl,
  ): Promise<RequestUrlResponse> {
    const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(parsedUrl.fileId)}?alt=media&supportsAllDrives=true`;
    const resp = await this.authedRequest(url, parsedUrl.resourceKey, parsedUrl.fileId);
    this.assertApiSuccess(resp);
    return resp;
  }

  private async downloadAuthedMedia(
    parsedUrl: ParsedGoogleDriveUrl,
  ): Promise<Uint8Array> {
    const resp = await this.downloadAuthedMediaResponse(parsedUrl);
    return new Uint8Array(resp.arrayBuffer);
  }

  /**
   * Public / "Anyone with the link" / "Published to web" native loader without OAuth.
   */
  private async loadPublic(
    parsedUrl: ParsedGoogleDriveUrl,
    options: LoadDocumentOptions,
  ): Promise<LoadedDocumentResult> {
    const title = options.fallbackTitle || "Google Drive Document";
    const rkQuery = parsedUrl.resourceKey
      ? `&resourcekey=${encodeURIComponent(parsedUrl.resourceKey)}`
      : "";
    const forcePdf = Boolean(options.forcePdf);

    // Published-to-web (/d/e/2PACX-...) URLs
    if (parsedUrl.isPublished) {
      if (parsedUrl.kind === "document") {
        const resp = await this.fetchPublic(
          `https://docs.google.com/document/d/e/${parsedUrl.fileId}/pub?embedded=true`,
        );
        if (looksLikeGoogleAuthWallHtml(resp.text)) {
          throw new DriveError(
            "AUTH_REQUIRED",
            "This document is private. Sign in with Google Drive in settings to view it.",
          );
        }
        return {
          parsedUrl,
          resolvedKind: "document",
          payload: parseGoogleDocHtml(resp.text, title),
          fetchedAt: Date.now(),
          authenticated: false,
        };
      }

      if (parsedUrl.kind === "spreadsheet") {
        const xlsxResp = await this.fetchPublic(
          `https://docs.google.com/spreadsheets/d/e/${parsedUrl.fileId}/pub?output=xlsx`,
        );
        const bytes = new Uint8Array(xlsxResp.arrayBuffer);
        if (isZipBytes(bytes)) {
          return {
            parsedUrl,
            resolvedKind: "spreadsheet",
            payload: parseXlsx(bytes, title),
            fetchedAt: Date.now(),
            authenticated: false,
          };
        }
        const csvResp = await this.fetchPublic(
          `https://docs.google.com/spreadsheets/d/e/${parsedUrl.fileId}/pub?output=csv`,
        );
        if (!looksLikeGoogleAuthWallHtml(csvResp.text)) {
          return {
            parsedUrl,
            resolvedKind: "spreadsheet",
            payload: parseCsv(csvResp.text, title),
            fetchedAt: Date.now(),
            authenticated: false,
          };
        }
        throw new DriveError(
          "AUTH_REQUIRED",
          "Unable to fetch published spreadsheet natively. Try Embed view.",
        );
      }

      throw new DriveError(
        "UNSUPPORTED_FORMAT",
        "Published presentations should be viewed in Embed mode.",
      );
    }

    // Standard link-shared Google Docs / Sheets / Slides URLs
    if (parsedUrl.kind === "document") {
      if (forcePdf) {
        const resp = await this.fetchPublic(
          `https://docs.google.com/document/d/${parsedUrl.fileId}/export?format=pdf${rkQuery}`,
        );
        const bytes = new Uint8Array(resp.arrayBuffer);
        this.assertPublicBinary(bytes, resp.text, isPdfBytes);
        return {
          parsedUrl,
          resolvedKind: "document",
          payload: { kind: "pdf", title, bytes, isPresentation: false },
          fetchedAt: Date.now(),
          authenticated: false,
        };
      }

      const zipResp = await this.fetchPublic(
        `https://docs.google.com/document/d/${parsedUrl.fileId}/export?format=zip${rkQuery}`,
      );
      const zipBytes = new Uint8Array(zipResp.arrayBuffer);
      if (isZipBytes(zipBytes)) {
        return {
          parsedUrl,
          resolvedKind: "document",
          payload: parseGoogleDocZip(zipBytes, title),
          fetchedAt: Date.now(),
          authenticated: false,
        };
      }

      // Fallback to direct HTML export
      const htmlResp = await this.fetchPublic(
        `https://docs.google.com/document/d/${parsedUrl.fileId}/export?format=html${rkQuery}`,
      );
      if (looksLikeGoogleAuthWallHtml(htmlResp.text)) {
        throw new DriveError(
          "AUTH_REQUIRED",
          "This Google Doc is private. Sign in with Google Drive in settings to view it on desktop & mobile.",
        );
      }
      return {
        parsedUrl,
        resolvedKind: "document",
        payload: parseGoogleDocHtml(htmlResp.text, title),
        fetchedAt: Date.now(),
        authenticated: false,
      };
    }

    if (parsedUrl.kind === "spreadsheet") {
      if (forcePdf) {
        const resp = await this.fetchPublic(
          `https://docs.google.com/spreadsheets/d/${parsedUrl.fileId}/export?format=pdf${rkQuery}`,
        );
        const bytes = new Uint8Array(resp.arrayBuffer);
        this.assertPublicBinary(bytes, resp.text, isPdfBytes);
        return {
          parsedUrl,
          resolvedKind: "spreadsheet",
          payload: { kind: "pdf", title, bytes, isPresentation: false },
          fetchedAt: Date.now(),
          authenticated: false,
        };
      }

      const resp = await this.fetchPublic(
        `https://docs.google.com/spreadsheets/d/${parsedUrl.fileId}/export?format=xlsx${rkQuery}`,
      );
      const bytes = new Uint8Array(resp.arrayBuffer);
      this.assertPublicBinary(bytes, resp.text, isZipBytes);
      return {
        parsedUrl,
        resolvedKind: "spreadsheet",
        payload: parseXlsx(bytes, title),
        fetchedAt: Date.now(),
        authenticated: false,
      };
    }

    if (parsedUrl.kind === "presentation") {
      if (options.preferPptxForSlides && !forcePdf) {
        try {
          const pptxResp = await this.fetchPublic(
            `https://docs.google.com/presentation/d/${parsedUrl.fileId}/export/pptx${rkQuery ? `?${rkQuery.slice(1)}` : ""}`,
          );
          const pptxBytes = new Uint8Array(pptxResp.arrayBuffer);
          if (isZipBytes(pptxBytes)) {
            return {
              parsedUrl,
              resolvedKind: "presentation",
              payload: parsePptx(pptxBytes, title),
              fetchedAt: Date.now(),
              authenticated: false,
            };
          }
        } catch (err) {
          if (
            err instanceof DriveError &&
            (err.code === "AUTH_REQUIRED" || err.code === "NOT_FOUND")
          ) {
            throw err;
          }
          // Fall back to PDF + plain-text notes export below
        }
      }

      const resp = await this.fetchPublic(
        `https://docs.google.com/presentation/d/${parsedUrl.fileId}/export/pdf${rkQuery ? `?${rkQuery.slice(1)}` : ""}`,
      );
      const bytes = new Uint8Array(resp.arrayBuffer);
      this.assertPublicBinary(bytes, resp.text, isPdfBytes);

      const notesText = await this.fetchPublic(
        `https://docs.google.com/presentation/d/${parsedUrl.fileId}/export/txt${rkQuery ? `?${rkQuery.slice(1)}` : ""}`,
      )
        .then((r) => (looksLikeGoogleAuthWallHtml(r.text) ? undefined : r.text))
        .catch(() => undefined);

      return {
        parsedUrl,
        resolvedKind: "presentation",
        payload: {
          kind: "pdf",
          title,
          bytes,
          isPresentation: true,
          notesText,
        },
        fetchedAt: Date.now(),
        authenticated: false,
      };
    }

    // Generic drive.google.com/file/d/{id} URL — try direct public download and sniff file signature
    const dlResp = await this.fetchPublic(
      `https://drive.google.com/uc?export=download&id=${encodeURIComponent(parsedUrl.fileId)}${rkQuery}`,
    );
    const bytes = new Uint8Array(dlResp.arrayBuffer);

    if (isPdfBytes(bytes)) {
      return {
        parsedUrl,
        resolvedKind: "pdf",
        payload: { kind: "pdf", title, bytes, isPresentation: false },
        fetchedAt: Date.now(),
        authenticated: false,
      };
    }

    if (isZipBytes(bytes)) {
      const sniffed = sniffZipOfficeDocument(bytes, title);
      if (sniffed) {
        return {
          parsedUrl,
          resolvedKind: sniffed.kind,
          payload: sniffed.payload,
          fetchedAt: Date.now(),
          authenticated: false,
        };
      }
    }

    if (looksLikeGoogleAuthWallHtml(dlResp.text)) {
      throw new DriveError(
        "AUTH_REQUIRED",
        "This Google Drive file is private or requires sign-in. Connect Google Drive in plugin settings to view it.",
      );
    }

    throw new DriveError(
      "UNSUPPORTED_FORMAT",
      "Could not determine the document format without Google Drive sign-in. Sign in in settings or switch to Embed mode.",
    );
  }

  private async fetchPublic(url: string): Promise<RequestUrlResponse> {
    const resp = await requestUrl({
      url,
      method: "GET",
      throw: false,
    });
    if (resp.status === 401 || resp.status === 403) {
      throw new DriveError(
        "AUTH_REQUIRED",
        "This document is private. Sign in with Google Drive in settings to view it.",
        resp.status,
      );
    }
    if (resp.status === 404) {
      throw new DriveError(
        "NOT_FOUND",
        "Document not found or link has expired.",
        404,
      );
    }
    if (resp.status < 200 || resp.status >= 300) {
      throw new DriveError(
        "NETWORK_ERROR",
        `Failed to fetch document (HTTP ${resp.status}).`,
        resp.status,
      );
    }
    return resp;
  }

  private assertPublicBinary(
    bytes: Uint8Array,
    textFallback: string,
    validator: (b: Uint8Array) => boolean,
  ): void {
    if (validator(bytes)) return;
    if (looksLikeGoogleAuthWallHtml(textFallback)) {
      throw new DriveError(
        "AUTH_REQUIRED",
        "This document is private. Sign in with Google Drive in settings to view it on desktop & mobile.",
      );
    }
    throw new DriveError(
      "ACCESS_DENIED",
      "Unable to export this document publicly (it may be private or have download/export disabled). Sign in with Google Drive or switch to Embed mode.",
    );
  }
}

function sniffZipOfficeDocument(
  bytes: Uint8Array,
  title: string,
): { kind: GoogleDocKind; payload: LoadedDocumentPayload } | null {
  try {
    const entries = unzipSync(bytes);
    const names = Object.keys(entries).map((k) => k.toLowerCase());
    if (names.includes("word/document.xml")) {
      return { kind: "document", payload: parseDocx(bytes, title) };
    }
    if (names.includes("xl/workbook.xml")) {
      return { kind: "spreadsheet", payload: parseXlsx(bytes, title) };
    }
    if (names.includes("ppt/presentation.xml")) {
      return { kind: "presentation", payload: parsePptx(bytes, title) };
    }
    if (names.some((n) => n.endsWith(".html") || n.endsWith(".htm"))) {
      return { kind: "document", payload: parseGoogleDocZip(bytes, title) };
    }
  } catch {
    // not a valid zip
  }
  return null;
}
