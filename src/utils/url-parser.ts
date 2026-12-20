import type { GoogleDocKind, ParsedGoogleDriveUrl } from "../types.ts";
import { GOOGLE_MIME_TYPES } from "../types.ts";

const GOOGLE_HOSTS = new Set([
  "docs.google.com",
  "drive.google.com",
  "sheets.google.com",
  "slides.google.com",
]);

const DOC_SEGMENT_TO_KIND: Record<string, GoogleDocKind> = {
  document: "document",
  spreadsheets: "spreadsheet",
  presentation: "presentation",
};

const EXT_TO_KIND: Record<string, GoogleDocKind> = {
  gdoc: "document",
  gsheet: "spreadsheet",
  gslides: "presentation",
};

const KIND_TO_EXT: Record<GoogleDocKind, string> = {
  document: "gdoc",
  spreadsheet: "gsheet",
  presentation: "gslides",
  pdf: "gdoc",
  unknown: "gdoc",
};

/**
 * Validate a Google Drive file ID format (alphanumeric, -, _).
 */
export function isValidFileId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{10,}$/.test(id);
}

/**
 * Infer document kind from a Google Drive MIME type.
 */
export function mimeTypeToKind(mimeType?: string): GoogleDocKind {
  if (!mimeType) return "unknown";
  const m = mimeType.toLowerCase();
  if (
    m === GOOGLE_MIME_TYPES.DOCUMENT ||
    m === GOOGLE_MIME_TYPES.DOCX ||
    m === GOOGLE_MIME_TYPES.DOC ||
    m === "application/vnd.oasis.opendocument.text" ||
    m === "application/rtf"
  ) {
    return "document";
  }
  if (
    m === GOOGLE_MIME_TYPES.SPREADSHEET ||
    m === GOOGLE_MIME_TYPES.XLSX ||
    m === GOOGLE_MIME_TYPES.XLS ||
    m === GOOGLE_MIME_TYPES.CSV ||
    m === "application/vnd.oasis.opendocument.spreadsheet"
  ) {
    return "spreadsheet";
  }
  if (
    m === GOOGLE_MIME_TYPES.PRESENTATION ||
    m === GOOGLE_MIME_TYPES.PPTX ||
    m === GOOGLE_MIME_TYPES.PPT ||
    m === "application/vnd.oasis.opendocument.presentation"
  ) {
    return "presentation";
  }
  if (m === GOOGLE_MIME_TYPES.PDF) {
    return "pdf";
  }
  return "unknown";
}

export function extensionToKind(ext?: string): GoogleDocKind {
  if (!ext) return "unknown";
  const cleaned = ext.replace(/^\./, "").toLowerCase();
  return EXT_TO_KIND[cleaned] ?? "unknown";
}

export function kindToExtension(kind: GoogleDocKind): string {
  return KIND_TO_EXT[kind] ?? "gdoc";
}

/**
 * Extract hash/query parameters like gid=12345 or slide=id.p3.
 */
function extractParamFromQueryOrHash(url: URL, key: string): string | undefined {
  const fromQuery = url.searchParams.get(key);
  if (fromQuery !== null && fromQuery.length > 0) {
    return fromQuery;
  }
  if (url.hash) {
    const hashStr = url.hash.replace(/^#/, "");
    const hashParams = new URLSearchParams(hashStr);
    const fromHash = hashParams.get(key);
    if (fromHash !== null && fromHash.length > 0) {
      return fromHash;
    }
  }
  return undefined;
}

/**
 * Parse any Google Docs / Sheets / Slides / Drive URL into structured metadata.
 * Returns null if the string is not a recognized Google Drive document URL.
 */
export function parseGoogleDriveUrl(
  rawInput: string,
  fallbackKind: GoogleDocKind = "unknown",
): ParsedGoogleDriveUrl | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return null;
  }

  const host = url.hostname.toLowerCase();
  if (!GOOGLE_HOSTS.has(host)) {
    return null;
  }

  const pathname = url.pathname;
  const resourceKey =
    url.searchParams.get("resourcekey") ??
    url.searchParams.get("resourceKey") ??
    undefined;
  const gid = extractParamFromQueryOrHash(url, "gid");
  const slideId = extractParamFromQueryOrHash(url, "slide");

  // 1. Published to web URLs:
  //    https://docs.google.com/(a/domain/)?(document|spreadsheets|presentation)/(u/0/)?d/e/2PACX-.../(pub|pubhtml|embed)
  const pubMatch = pathname.match(
    /^\/(?:a\/[^/]+\/)?(document|spreadsheets|presentation)\/(?:u\/\d+\/)?d\/e\/(2PACX-[a-zA-Z0-9_-]+)/,
  );
  if (pubMatch) {
    const kind = DOC_SEGMENT_TO_KIND[pubMatch[1]] ?? fallbackKind;
    return {
      fileId: pubMatch[2],
      kind,
      isPublished: true,
      originalUrl: trimmed,
      resourceKey,
      gid,
      slideId,
    };
  }

  // 2. Standard Google Docs / Sheets / Slides URLs:
  //    https://docs.google.com/(a/domain/)?(document|spreadsheets|presentation)/(u/0/)?d/{fileId}/...
  const workspaceMatch = pathname.match(
    /^\/(?:a\/[^/]+\/)?(document|spreadsheets|presentation)\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)/,
  );
  if (workspaceMatch && isValidFileId(workspaceMatch[2])) {
    const kind = DOC_SEGMENT_TO_KIND[workspaceMatch[1]] ?? fallbackKind;
    return {
      fileId: workspaceMatch[2],
      kind,
      isPublished: false,
      originalUrl: trimmed,
      resourceKey,
      gid,
      slideId,
    };
  }

  // 3. Google Drive file URLs:
  //    https://drive.google.com/(a/domain/)?file/(u/0/)?d/{fileId}/view
  const driveFileMatch = pathname.match(
    /^\/(?:a\/[^/]+\/)?file\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)/,
  );
  if (driveFileMatch && isValidFileId(driveFileMatch[1])) {
    return {
      fileId: driveFileMatch[1],
      kind: fallbackKind,
      isPublished: false,
      originalUrl: trimmed,
      resourceKey,
      gid,
      slideId,
    };
  }

  // 4. Legacy / shortcut open & uc URLs:
  //    https://drive.google.com/open?id={fileId}
  //    https://docs.google.com/open?id={fileId}
  //    https://drive.google.com/uc?id={fileId}&export=download
  if (/^\/(?:a\/[^/]+\/)?(?:u\/\d+\/)?(?:open|uc)\/?$/.test(pathname)) {
    const id = url.searchParams.get("id");
    if (id && isValidFileId(id)) {
      return {
        fileId: id,
        kind: fallbackKind,
        isPublished: false,
        originalUrl: trimmed,
        resourceKey,
        gid,
        slideId,
      };
    }
  }

  return null;
}

/**
 * Check quickly if a URL string is a supported Google Drive document URL.
 */
export function isGoogleDriveDocumentUrl(url: string): boolean {
  return parseGoogleDriveUrl(url) !== null;
}

/**
 * Parse the contents of a .gdoc, .gsheet, or .gslides vault shortcut file.
 * Supports:
 *  - Google Drive for Desktop JSON format: { "doc_id": "...", "url": "...", "email": "...", "resource_key": "..." }
 *  - JSON with file_id / id
 *  - Plain-text URL
 *  - Windows .url INI format ([InternetShortcut]\nURL=...)
 */
export function parseGDriveShortcutFile(
  content: string,
  extension?: string,
): ParsedGoogleDriveUrl | null {
  const fallbackKind = extensionToKind(extension);
  const trimmed = content.trim();
  if (!trimmed) return null;

  // 1. JSON format (Google Drive Desktop / rclone / custom shortcuts)
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const rawUrl = typeof parsed.url === "string" ? parsed.url : undefined;
      const rawId =
        typeof parsed.doc_id === "string"
          ? parsed.doc_id
          : typeof parsed.file_id === "string"
            ? parsed.file_id
            : typeof parsed.id === "string"
              ? parsed.id
              : undefined;
      const resourceKey =
        typeof parsed.resource_key === "string"
          ? parsed.resource_key
          : typeof parsed.resourceKey === "string"
            ? parsed.resourceKey
            : undefined;
      const email =
        typeof parsed.email === "string" ? parsed.email : undefined;

      if (rawUrl) {
        const fromUrl = parseGoogleDriveUrl(rawUrl, fallbackKind);
        if (fromUrl) {
          return {
            ...fromUrl,
            kind: fromUrl.kind !== "unknown" ? fromUrl.kind : fallbackKind,
            resourceKey: fromUrl.resourceKey ?? resourceKey,
            email,
          };
        }
      }

      if (rawId && isValidFileId(rawId)) {
        return {
          fileId: rawId,
          kind: fallbackKind,
          isPublished: false,
          originalUrl: buildBrowserUrl({
            fileId: rawId,
            kind: fallbackKind,
            isPublished: false,
            originalUrl: "",
            resourceKey,
          }),
          resourceKey,
          email,
        };
      }
    } catch {
      // Fall through to non-JSON parsers
    }
  }

  // 2. Windows INI .url style
  const iniMatch = trimmed.match(/^URL\s*=\s*(.+)$/im);
  if (iniMatch) {
    const parsed = parseGoogleDriveUrl(iniMatch[1].trim(), fallbackKind);
    if (parsed) return parsed;
  }

  // 3. Plain URL (first matching line)
  for (const line of trimmed.split(/\r?\n/)) {
    const parsed = parseGoogleDriveUrl(line.trim(), fallbackKind);
    if (parsed) return parsed;
  }

  return null;
}

/**
 * Serialize a ParsedGoogleDriveUrl to Google Drive Desktop compatible JSON shortcut content.
 */
export function serializeGDriveShortcut(parsed: ParsedGoogleDriveUrl): string {
  const obj: Record<string, string> = {
    url: buildBrowserUrl(parsed),
    doc_id: parsed.fileId,
  };
  if (parsed.resourceKey) {
    obj.resource_key = parsed.resourceKey;
  }
  if (parsed.email) {
    obj.email = parsed.email;
  }
  return JSON.stringify(obj, null, 2) + "\n";
}

/**
 * Build a clean browser URL for "Open in Google Drive / Browser".
 */
export function buildBrowserUrl(parsed: ParsedGoogleDriveUrl): string {
  if (parsed.isPublished && parsed.originalUrl) {
    return parsed.originalUrl;
  }
  const rk = parsed.resourceKey
    ? `?resourcekey=${encodeURIComponent(parsed.resourceKey)}`
    : "";
  switch (parsed.kind) {
    case "document":
      return `https://docs.google.com/document/d/${parsed.fileId}/edit${rk}`;
    case "spreadsheet": {
      const hash = parsed.gid ? `#gid=${encodeURIComponent(parsed.gid)}` : "";
      return `https://docs.google.com/spreadsheets/d/${parsed.fileId}/edit${rk}${hash}`;
    }
    case "presentation": {
      const hash = parsed.slideId
        ? `#slide=${encodeURIComponent(parsed.slideId)}`
        : "";
      return `https://docs.google.com/presentation/d/${parsed.fileId}/edit${rk}${hash}`;
    }
    default:
      return `https://drive.google.com/file/d/${parsed.fileId}/view${rk}`;
  }
}

/**
 * Build a clean iframe embed URL for public/shared/published Google Drive documents.
 */
export function buildEmbedUrl(
  parsed: ParsedGoogleDriveUrl,
  resolvedKind?: GoogleDocKind,
): string {
  const kind =
    resolvedKind && resolvedKind !== "unknown" ? resolvedKind : parsed.kind;
  const rkParam = parsed.resourceKey
    ? `resourcekey=${encodeURIComponent(parsed.resourceKey)}`
    : "";

  if (parsed.isPublished) {
    switch (kind) {
      case "document":
        return `https://docs.google.com/document/d/e/${parsed.fileId}/pub?embedded=true`;
      case "spreadsheet": {
        const gidPart = parsed.gid
          ? `&gid=${encodeURIComponent(parsed.gid)}`
          : "";
        return `https://docs.google.com/spreadsheets/d/e/${parsed.fileId}/pubhtml?widget=true&headers=false${gidPart}`;
      }
      case "presentation":
        return `https://docs.google.com/presentation/d/e/${parsed.fileId}/embed?start=false&loop=false`;
      default:
        return parsed.originalUrl;
    }
  }

  const querySuffix = rkParam ? `?${rkParam}` : "";

  switch (kind) {
    case "document":
      return `https://docs.google.com/document/d/${parsed.fileId}/preview${querySuffix}`;
    case "spreadsheet": {
      const params = new URLSearchParams();
      if (parsed.resourceKey) params.set("resourcekey", parsed.resourceKey);
      if (parsed.gid) params.set("gid", parsed.gid);
      const q = params.toString();
      return `https://docs.google.com/spreadsheets/d/${parsed.fileId}/preview${q ? `?${q}` : ""}`;
    }
    case "presentation": {
      const params = new URLSearchParams({
        start: "false",
        loop: "false",
      });
      if (parsed.resourceKey) params.set("resourcekey", parsed.resourceKey);
      const hash = parsed.slideId
        ? `#slide=${encodeURIComponent(parsed.slideId)}`
        : "";
      return `https://docs.google.com/presentation/d/${parsed.fileId}/embed?${params.toString()}${hash}`;
    }
    default:
      return `https://drive.google.com/file/d/${parsed.fileId}/preview${querySuffix}`;
  }
}

/**
 * Parse YAML-like or single-line ```gdrive code block content.
 */
export function parseGDriveCodeBlock(source: string): {
  url: string;
  mode?: "auto" | "native" | "pdf" | "embed";
  height?: number;
  title?: string;
  sheet?: string;
} | null {
  const lines = source
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));

  if (lines.length === 0) return null;

  // Single bare URL shortcut
  if (lines.length === 1 && /^https?:\/\//i.test(lines[0])) {
    return { url: lines[0] };
  }

  let url = "";
  let mode: "auto" | "native" | "pdf" | "embed" | undefined;
  let height: number | undefined;
  let title: string | undefined;
  let sheet: string | undefined;

  for (const line of lines) {
    if (!url && /^https?:\/\//i.test(line)) {
      url = line;
      continue;
    }
    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const val = line
      .slice(colonIdx + 1)
      .trim()
      .replace(/^["']|["']$/g, "");

    switch (key) {
      case "url":
      case "link":
        url = val;
        break;
      case "mode":
        if (val === "auto" || val === "native" || val === "pdf" || val === "embed") {
          mode = val;
        }
        break;
      case "height": {
        const n = Number.parseInt(val.replace(/px$/i, ""), 10);
        if (Number.isFinite(n) && n >= 160 && n <= 2400) {
          height = n;
        }
        break;
      }
      case "title":
        title = val;
        break;
      case "sheet":
        sheet = val;
        break;
    }
  }

  if (!url) return null;
  return { url, mode, height, title, sheet };
}
