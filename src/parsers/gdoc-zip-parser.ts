import { strFromU8, unzipSync } from "fflate";
import type { ParsedDocContent } from "../types.ts";
import { imageMimeFromPath, uint8ToBase64 } from "./xml.ts";

const SAFE_RASTER_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
]);

function extractTagInner(html: string, tagName: string): string {
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const match = html.match(re);
  return match ? match[1] : "";
}

function extractAllStyles(html: string): string {
  const styles: string[] = [];
  const re = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    if (match[1].trim()) {
      styles.push(match[1]);
    }
  }
  return styles.join("\n");
}

function decodeBasicHtmlTitle(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .trim();
}

/**
 * Parse a direct Google Docs HTML export (`text/html`).
 */
export function parseGoogleDocHtml(
  html: string,
  fallbackTitle = "Google Document",
): ParsedDocContent {
  const rawTitle = extractTagInner(html, "title");
  const title = decodeBasicHtmlTitle(rawTitle) || fallbackTitle;
  const stylesCss = extractAllStyles(html);
  const bodyInner = extractTagInner(html, "body");
  const bodyHtml = bodyInner || html;

  return {
    kind: "html-doc",
    title,
    bodyHtml,
    stylesCss,
    sourceFormat: "gdoc-html",
  };
}

/**
 * Parse a Google Docs zipped HTML export (`application/zip`).
 * Unpacks the HTML and inlines all referenced `images/*` assets as base64 data URLs
 * so images load reliably offline and on Obsidian Mobile without cookie/auth failures.
 */
export function parseGoogleDocZip(
  zipBytes: Uint8Array,
  fallbackTitle = "Google Document",
): ParsedDocContent {
  const entries = unzipSync(zipBytes);
  const entryNames = Object.keys(entries);

  const htmlPath =
    entryNames.find((name) => /\.html?$/i.test(name) && !name.startsWith("__MACOSX/")) ??
    entryNames[0];

  if (!htmlPath) {
    throw new Error("Empty Google Docs ZIP export");
  }

  let html = strFromU8(entries[htmlPath]);

  // Build map of normalized relative asset paths -> data URLs
  const assetMap = new Map<string, string>();
  for (const name of entryNames) {
    if (name === htmlPath || name.endsWith("/") || name.startsWith("__MACOSX/")) {
      continue;
    }
    const mime = imageMimeFromPath(name);
    if (!SAFE_RASTER_MIMES.has(mime)) continue;
    const dataUrl = `data:${mime};base64,${uint8ToBase64(entries[name])}`;
    const normalized = name.replace(/^\.?\//, "");
    assetMap.set(normalized, dataUrl);
    // Also map decoded URI component & basename fallback
    try {
      assetMap.set(decodeURIComponent(normalized), dataUrl);
    } catch {
      // ignore malformed encoding
    }
  }

  if (assetMap.size > 0) {
    html = html.replace(
      /(<img\b[^>]*?\bsrc\s*=\s*)(["'])([^"']+)\2/gi,
      (full, prefix: string, quote: string, src: string) => {
        const key = src.replace(/^\.?\//, "");
        const direct = assetMap.get(key);
        if (direct) {
          return `${prefix}${quote}${direct}${quote}`;
        }
        try {
          const decoded = assetMap.get(decodeURIComponent(key));
          if (decoded) {
            return `${prefix}${quote}${decoded}${quote}`;
          }
        } catch {
          // ignore
        }
        return full;
      },
    );
  }

  const parsed = parseGoogleDocHtml(html, fallbackTitle);
  return {
    ...parsed,
    sourceFormat: "gdoc-zip",
  };
}
