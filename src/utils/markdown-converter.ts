import type {
  DriveFileMetadata,
  GoogleDocKind,
  LoadedDocumentResult,
  ParsedDocContent,
  ParsedGoogleDriveUrl,
  ParsedPptxDeck,
  ParsedSheet,
  ParsedWorkbook,
  PptxTextParagraph,
} from "../types.ts";
import {
  inlineGoogleDocsStyles,
  isSafeHref,
  isSafeImgSrc,
  sanitizeDocumentHtml,
  unwrapGoogleRedirectUrl,
} from "./html-sanitizer.ts";
import { buildBrowserUrl } from "./url-parser.ts";

export interface ExtractedImageAsset {
  /** Placeholder token present in the generated Markdown. */
  placeholder: string;
  /** Decoded image binary bytes. */
  bytes: Uint8Array;
  /** Raster image MIME type (e.g. "image/png"). */
  mimeType: string;
  /** File extension without leading dot (e.g. "png", "jpg"). */
  extension: string;
  /** Alt text for the image, if meaningful. */
  alt: string;
}

export interface MarkdownConversionOutput {
  title: string;
  markdown: string;
  assets: ExtractedImageAsset[];
}

export interface HtmlToMarkdownOptions {
  /** Optional Google Docs CSS stylesheet to inline bold/italic/strike/mono styles. */
  stylesCss?: string;
  /** When true, data:image/* base64 images are decoded into `assets` with placeholders. */
  extractImages?: boolean;
}

export interface WorkbookMarkdownOptions {
  /** Maximum number of rows exported per sheet (default 2000). */
  maxRowsPerSheet?: number;
}

export interface PptxMarkdownOptions {
  /** When true, embedded slide data:image/* assets are extracted into `assets`. */
  extractImages?: boolean;
}

export interface PdfTextItemLike {
  str?: string;
  hasEOL?: boolean;
  transform?: number[];
  width?: number;
  height?: number;
}

export interface DocumentMarkdownOptions {
  includeFrontmatter?: boolean;
  extractImages?: boolean;
  maxRowsPerSheet?: number;
  /** Pre-extracted PDF page texts (when payload.kind === "pdf"). */
  pdfPages?: string[];
  /** Override converted date string (YYYY-MM-DD) for deterministic testing. */
  convertedDate?: string;
}

const DATA_IMAGE_RE =
  /^data:(image\/(png|jpeg|jpg|gif|webp|bmp));base64,([a-zA-Z0-9+/=\s]+)$/i;

const MIME_TO_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
};

const VOID_HTML_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00A0",
  ensp: " ",
  emsp: " ",
  ndash: "\u2013",
  mdash: "\u2014",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201C",
  rdquo: "\u201D",
  hellip: "\u2026",
  bull: "\u2022",
  copy: "\u00A9",
  reg: "\u00AE",
  trade: "\u2122",
  times: "\u00D7",
  divide: "\u00F7",
  plusmn: "\u00B1",
  larr: "\u2190",
  rarr: "\u2192",
  uarr: "\u2191",
  darr: "\u2193",
};

const MONOSPACE_FONT_RE =
  /\b(?:monospace|courier(?:\s+new)?|consolas|monaco|menlo|roboto\s+mono|source\s+code\s+pro|fira\s+code|jetbrains\s+mono|ubuntu\s+mono|inconsolata|sf\s+mono|lucida\s+console)\b/i;

const GENERIC_IMAGE_ALTS = new Set([
  "",
  "image",
  "embedded image",
  "slide image",
]);

interface HtmlElementNode {
  type: "element";
  tag: string;
  attrs: Record<string, string>;
  children: HtmlNode[];
}

interface HtmlTextNode {
  type: "text";
  text: string;
}

type HtmlNode = HtmlElementNode | HtmlTextNode;

/**
 * Decode a base64 string into Uint8Array without Node Buffer (mobile safe).
 */
export function base64ToUint8Array(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, "");
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Strip known Google Drive / Office / PDF extensions from a document title
 * before generating a Markdown note filename.
 */
export function stripDocumentExtension(name: string): string {
  const trimmed = name.trim();
  const stripped = trimmed.replace(
    /\.(?:gdoc|gsheet|gslides|docx?|xlsx?|pptx?|csv|pdf|md)$/i,
    "",
  );
  return stripped.trim() || trimmed;
}

/**
 * Sanitize a document title for use as an Obsidian vault filename (without extension).
 */
export function sanitizeNoteFileName(name: string): string {
  const withoutExt = stripDocumentExtension(name);
  const cleaned = withoutExt
    .replace(/[\\/:*?"<>|#^[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, 120) || "Google Drive Note";
}

function decodeHtmlEntities(input: string): string {
  if (!input.includes("&")) return input;
  return input.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g,
    (full, entity: string) => {
      if (entity.startsWith("#x") || entity.startsWith("#X")) {
        const code = Number.parseInt(entity.slice(2), 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : full;
      }
      if (entity.startsWith("#")) {
        const code = Number.parseInt(entity.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : full;
      }
      return HTML_ENTITIES[entity.toLowerCase()] ?? full;
    },
  );
}

function parseHtmlAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe =
    /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(rawAttrs)) !== null) {
    const name = match[1].toLowerCase();
    const rawVal = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[name] = decodeHtmlEntities(rawVal);
  }
  return attrs;
}

function parseHtmlFragment(html: string): HtmlElementNode {
  const root: HtmlElementNode = {
    type: "element",
    tag: "__root__",
    attrs: {},
    children: [],
  };
  const stack: HtmlElementNode[] = [root];
  const len = html.length;
  let i = 0;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      const trailing = html.slice(i);
      if (trailing) {
        stack[stack.length - 1].children.push({
          type: "text",
          text: decodeHtmlEntities(trailing),
        });
      }
      break;
    }

    if (lt > i) {
      stack[stack.length - 1].children.push({
        type: "text",
        text: decodeHtmlEntities(html.slice(i, lt)),
      });
    }

    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    if (html.startsWith("<!", lt) || html.startsWith("<?", lt)) {
      const end = html.indexOf(">", lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // Scan to closing '>' while respecting quoted attributes
    let gt = lt + 1;
    let inQuote: string | null = null;
    while (gt < len) {
      const ch = html[gt];
      if (inQuote) {
        if (ch === inQuote) inQuote = null;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === ">") {
        break;
      }
      gt++;
    }
    if (gt >= len) break;

    const tagContent = html.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (!tagContent) continue;

    if (tagContent.startsWith("/")) {
      const closeTag = tagContent.slice(1).trim().toLowerCase();
      for (let s = stack.length - 1; s >= 1; s--) {
        if (stack[s].tag === closeTag) {
          stack.length = s;
          break;
        }
      }
      continue;
    }

    const selfClosing = tagContent.endsWith("/");
    const cleanContent = selfClosing ? tagContent.slice(0, -1).trim() : tagContent;
    const spaceIdx = cleanContent.search(/[\s\r\n\t]/);
    const rawTagName =
      spaceIdx === -1 ? cleanContent : cleanContent.slice(0, spaceIdx);
    const tag = rawTagName.toLowerCase();
    if (!/^[a-z][a-z0-9:-]*$/.test(tag)) continue;

    const attrPart = spaceIdx === -1 ? "" : cleanContent.slice(spaceIdx + 1);
    const node: HtmlElementNode = {
      type: "element",
      tag,
      attrs: attrPart ? parseHtmlAttributes(attrPart) : {},
      children: [],
    };
    stack[stack.length - 1].children.push(node);

    if (!selfClosing && !VOID_HTML_TAGS.has(tag)) {
      stack.push(node);
    }
  }

  return root;
}

function parseStyleMap(rawStyle?: string): Record<string, string> {
  const map: Record<string, string> = {};
  if (!rawStyle) return map;
  for (const decl of rawStyle.split(";")) {
    const idx = decl.indexOf(":");
    if (idx <= 0) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const val = decl.slice(idx + 1).trim();
    if (prop && val) {
      map[prop] = val;
    }
  }
  return map;
}

function isBoldStyle(style: Record<string, string>): boolean {
  const fw = style["font-weight"]?.toLowerCase();
  if (!fw) return false;
  if (fw === "bold" || fw === "bolder") return true;
  const num = Number.parseInt(fw, 10);
  return Number.isFinite(num) && num >= 600;
}

function isItalicStyle(style: Record<string, string>): boolean {
  const fs = style["font-style"]?.toLowerCase();
  return fs === "italic" || fs === "oblique";
}

function isStrikeStyle(style: Record<string, string>): boolean {
  const td = (style["text-decoration"] ?? style["text-decoration-line"] ?? "").toLowerCase();
  return td.includes("line-through");
}

function isMonoStyle(style: Record<string, string>): boolean {
  const ff = style["font-family"];
  return ff ? MONOSPACE_FONT_RE.test(ff) : false;
}

interface InlineStyleFlags {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  sup: boolean;
  sub: boolean;
}

function getElementInlineFlags(el: HtmlElementNode): InlineStyleFlags {
  const style = parseStyleMap(el.attrs.style);
  const va = style["vertical-align"]?.toLowerCase();
  return {
    bold: el.tag === "strong" || el.tag === "b" || isBoldStyle(style),
    italic: el.tag === "em" || el.tag === "i" || isItalicStyle(style),
    strike: el.tag === "s" || el.tag === "del" || isStrikeStyle(style),
    code: el.tag === "code" || isMonoStyle(style),
    sup: el.tag === "sup" || va === "super",
    sub: el.tag === "sub" || va === "sub",
  };
}

function sameInlineFlags(a: InlineStyleFlags, b: InlineStyleFlags): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.strike === b.strike &&
    a.code === b.code &&
    a.sup === b.sup &&
    a.sub === b.sub
  );
}

function isSimpleInlineSpan(node: HtmlNode): node is HtmlElementNode {
  return (
    node.type === "element" &&
    (node.tag === "span" ||
      node.tag === "strong" ||
      node.tag === "b" ||
      node.tag === "em" ||
      node.tag === "i" ||
      node.tag === "s" ||
      node.tag === "del" ||
      node.tag === "code")
  );
}

function mergeAdjacentStyledSpans(nodes: HtmlNode[]): HtmlNode[] {
  const out: HtmlNode[] = [];
  for (const node of nodes) {
    const prev = out[out.length - 1];
    if (
      prev &&
      isSimpleInlineSpan(prev) &&
      isSimpleInlineSpan(node) &&
      sameInlineFlags(getElementInlineFlags(prev), getElementInlineFlags(node))
    ) {
      prev.children.push(...node.children);
      continue;
    }
    if (node.type === "element") {
      out.push({
        ...node,
        children: [...node.children],
      });
    } else {
      out.push(node);
    }
  }
  return out;
}

function wrapInlineMarker(text: string, open: string, close = open): string {
  if (!text.trim()) return text;
  const leadMatch = text.match(/^(\s*)/);
  const trailMatch = text.match(/(\s*)$/);
  const leading = leadMatch ? leadMatch[1] : "";
  const trailing = trailMatch ? trailMatch[1] : "";
  const core = text.slice(leading.length, text.length - trailing.length);
  if (!core) return text;
  return `${leading}${open}${core}${close}${trailing}`;
}

function wrapInlineCode(text: string): string {
  if (!text.trim()) return text;
  const leadMatch = text.match(/^(\s*)/);
  const trailMatch = text.match(/(\s*)$/);
  const leading = leadMatch ? leadMatch[1] : "";
  const trailing = trailMatch ? trailMatch[1] : "";
  const core = text.slice(leading.length, text.length - trailing.length);
  if (!core) return text;
  if (!core.includes("`")) {
    return `${leading}\`${core}\`${trailing}`;
  }
  // Choose a backtick fence longer than any run of backticks inside core
  let maxRun = 0;
  let current = 0;
  for (let i = 0; i < core.length; i++) {
    if (core[i] === "`") {
      current++;
      if (current > maxRun) maxRun = current;
    } else {
      current = 0;
    }
  }
  const fence = "`".repeat(maxRun + 1);
  const needsSpace = core.startsWith("`") || core.endsWith("`");
  return needsSpace
    ? `${leading}${fence} ${core} ${fence}${trailing}`
    : `${leading}${fence}${core}${fence}${trailing}`;
}

function collectPlainText(node: HtmlNode): string {
  if (node.type === "text") return node.text;
  if (node.tag === "br") return "\n";
  return node.children.map(collectPlainText).join("");
}

function normalizeAltText(rawAlt?: string): string {
  const cleaned = (rawAlt ?? "").replace(/\s+/g, " ").trim();
  if (GENERIC_IMAGE_ALTS.has(cleaned.toLowerCase())) return "";
  return cleaned.replace(/[[\]]/g, "");
}

function extractImageAsset(
  src: string,
  alt: string,
  assets: ExtractedImageAsset[],
  extractImages: boolean,
): string {
  const trimmed = src.trim();
  const dataMatch = trimmed.match(DATA_IMAGE_RE);
  if (dataMatch) {
    if (!extractImages) return "";
    const mimeType = dataMatch[1].toLowerCase();
    const extension = MIME_TO_EXT[mimeType] ?? "png";
    const base64Data = dataMatch[3];
    try {
      const bytes = base64ToUint8Array(base64Data);
      const placeholder = `{{GDRIVE_IMAGE_${assets.length}}}`;
      assets.push({
        placeholder,
        bytes,
        mimeType,
        extension,
        alt: normalizeAltText(alt),
      });
      return placeholder;
    } catch {
      return "";
    }
  }

  if (isSafeImgSrc(trimmed)) {
    const safeAlt = normalizeAltText(alt);
    return `![${safeAlt}](${trimmed})`;
  }
  return "";
}

interface HtmlRenderState {
  assets: ExtractedImageAsset[];
  extractImages: boolean;
  orderedListCounters: Map<string, number>;
}

interface InlineContext {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  sup: boolean;
  sub: boolean;
  inHeading: boolean;
  inTableCell: boolean;
}

const DEFAULT_INLINE_CTX: InlineContext = {
  bold: false,
  italic: false,
  strike: false,
  code: false,
  sup: false,
  sub: false,
  inHeading: false,
  inTableCell: false,
};

function renderInlineNodes(
  nodes: HtmlNode[],
  state: HtmlRenderState,
  ctx: InlineContext,
): string {
  const merged = mergeAdjacentStyledSpans(nodes);
  let out = "";
  for (const node of merged) {
    out += renderInlineNode(node, state, ctx);
  }
  return out;
}

function renderInlineNode(
  node: HtmlNode,
  state: HtmlRenderState,
  ctx: InlineContext,
): string {
  if (node.type === "text") {
    const cleaned = node.text.replace(/\u00A0/g, " ");
    if (ctx.code) return cleaned;
    return cleaned.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ");
  }

  const tag = node.tag;

  if (tag === "br") {
    return ctx.inTableCell ? "<br>" : "  \n";
  }

  if (tag === "img") {
    const src = node.attrs.src ?? "";
    const alt = node.attrs.alt ?? node.attrs.title ?? "";
    return extractImageAsset(src, alt, state.assets, state.extractImages);
  }

  if (tag === "a") {
    const rawHref = node.attrs.href ?? "";
    const unwrapped = rawHref ? unwrapGoogleRedirectUrl(rawHref) : "";
    const inner = renderInlineNodes(node.children, state, ctx).trim();
    if (!unwrapped || !isSafeHref(unwrapped)) {
      return inner;
    }
    // Skip internal Google Docs footnote/heading anchors when keeping clean text
    if (unwrapped.startsWith("#")) {
      return inner;
    }
    if (!inner) {
      return `[${unwrapped}](${unwrapped})`;
    }
    // Avoid wrapping an image placeholder directly if it's standalone
    if (inner.startsWith("{{GDRIVE_IMAGE_") && inner.endsWith("}}")) {
      return inner;
    }
    return `[${inner}](${unwrapped})`;
  }

  const flags = getElementInlineFlags(node);
  const applyBold = flags.bold && !ctx.bold && !ctx.inHeading && !ctx.code;
  const applyItalic = flags.italic && !ctx.italic && !ctx.code;
  const applyStrike = flags.strike && !ctx.strike && !ctx.code;
  const applyCode = flags.code && !ctx.code;
  const applySup = flags.sup && !ctx.sup && !ctx.code;
  const applySub = flags.sub && !ctx.sub && !ctx.code;

  const childCtx: InlineContext = {
    bold: ctx.bold || flags.bold,
    italic: ctx.italic || flags.italic,
    strike: ctx.strike || flags.strike,
    code: ctx.code || flags.code,
    sup: ctx.sup || flags.sup,
    sub: ctx.sub || flags.sub,
    inHeading: ctx.inHeading,
    inTableCell: ctx.inTableCell,
  };

  let inner = renderInlineNodes(node.children, state, childCtx);
  if (!inner) return "";

  if (applyCode) {
    return wrapInlineCode(inner);
  }
  if (applySup) {
    inner = wrapInlineMarker(inner, "<sup>", "</sup>");
  } else if (applySub) {
    inner = wrapInlineMarker(inner, "<sub>", "</sub>");
  }
  if (applyStrike) {
    inner = wrapInlineMarker(inner, "~~");
  }
  if (applyBold && applyItalic) {
    inner = wrapInlineMarker(inner, "***");
  } else {
    if (applyItalic) {
      inner = wrapInlineMarker(inner, "*");
    }
    if (applyBold) {
      inner = wrapInlineMarker(inner, "**");
    }
  }
  return inner;
}

function escapeTableCell(text: string): string {
  return text
    .replace(/\|/g, "\\|")
    .replace(/\r?\n+/g, "<br>")
    .replace(/ {2,}/g, " ")
    .trim();
}

function collectDirectTableRows(tableNode: HtmlElementNode): HtmlElementNode[] {
  const rows: HtmlElementNode[] = [];
  for (const child of tableNode.children) {
    if (child.type !== "element") continue;
    if (child.tag === "tr") {
      rows.push(child);
    } else if (
      child.tag === "thead" ||
      child.tag === "tbody" ||
      child.tag === "tfoot"
    ) {
      for (const grand of child.children) {
        if (grand.type === "element" && grand.tag === "tr") {
          rows.push(grand);
        }
      }
    }
  }
  return rows;
}

function renderTableCellContent(
  cellNode: HtmlElementNode,
  state: HtmlRenderState,
): string {
  const parts: string[] = [];
  const inlineBuf: HtmlNode[] = [];
  const cellCtx: InlineContext = { ...DEFAULT_INLINE_CTX, inTableCell: true };

  const flushInline = () => {
    if (inlineBuf.length === 0) return;
    const rendered = renderInlineNodes(inlineBuf, state, cellCtx).trim();
    if (rendered) parts.push(rendered);
    inlineBuf.length = 0;
  };

  for (const child of cellNode.children) {
    if (
      child.type === "element" &&
      (child.tag === "p" ||
        child.tag === "div" ||
        child.tag === "h1" ||
        child.tag === "h2" ||
        child.tag === "h3" ||
        child.tag === "h4" ||
        child.tag === "h5" ||
        child.tag === "h6" ||
        child.tag === "ul" ||
        child.tag === "ol" ||
        child.tag === "blockquote")
    ) {
      flushInline();
      if (child.tag === "ul" || child.tag === "ol") {
        for (const li of child.children) {
          if (li.type === "element" && li.tag === "li") {
            const liText = renderInlineNodes(li.children, state, cellCtx).trim();
            if (liText) parts.push(`• ${liText}`);
          }
        }
      } else {
        const pText = renderInlineNodes(child.children, state, cellCtx).trim();
        if (pText) parts.push(pText);
      }
    } else {
      inlineBuf.push(child);
    }
  }
  flushInline();

  return escapeTableCell(parts.join("<br>"));
}

function renderHtmlTable(
  tableNode: HtmlElementNode,
  state: HtmlRenderState,
): string {
  const trNodes = collectDirectTableRows(tableNode);
  if (trNodes.length === 0) return "";

  const matrix: string[][] = [];
  let maxCols = 0;

  for (const tr of trNodes) {
    const rowVals: string[] = [];
    for (const cell of tr.children) {
      if (cell.type !== "element") continue;
      if (cell.tag !== "td" && cell.tag !== "th") continue;
      const content = renderTableCellContent(cell, state);
      rowVals.push(content);
      const colSpan = Number.parseInt(cell.attrs.colspan ?? "1", 10);
      if (Number.isFinite(colSpan) && colSpan > 1) {
        const extra = Math.min(colSpan - 1, 20);
        for (let k = 0; k < extra; k++) {
          rowVals.push("");
        }
      }
    }
    if (rowVals.length > 0) {
      matrix.push(rowVals);
      if (rowVals.length > maxCols) maxCols = rowVals.length;
    }
  }

  if (matrix.length === 0 || maxCols === 0) return "";

  // Single-cell 1x1 layout table (often used as a callout box in Google Docs)
  if (matrix.length === 1 && maxCols === 1) {
    const singleCell = trNodes[0].children.find(
      (c): c is HtmlElementNode =>
        c.type === "element" && (c.tag === "td" || c.tag === "th"),
    );
    if (singleCell) {
      const innerMd = renderBlockChildren(singleCell.children, state, 0).trim();
      if (!innerMd) return "";
      return innerMd
        .split("\n")
        .map((line) => (line.trim() ? `> ${line}` : ">"))
        .join("\n");
    }
  }

  const lines: string[] = [];
  for (let r = 0; r < matrix.length; r++) {
    const padded = [...matrix[r]];
    while (padded.length < maxCols) padded.push("");
    lines.push(`| ${padded.join(" | ")} |`);
    if (r === 0) {
      lines.push(`| ${padded.map(() => "---").join(" | ")} |`);
    }
  }
  return lines.join("\n");
}

function detectListInfo(
  listEl: HtmlElementNode,
  fallbackDepth: number,
): { depth: number; kixKey?: string; isStart: boolean } {
  const cls = listEl.attrs.class ?? "";
  const kixMatch = cls.match(/\blst-kix_([a-zA-Z0-9_-]+)-(\d+)\b/);
  const isStart = /\bstart\b/.test(cls) || listEl.attrs.start !== undefined;
  if (kixMatch) {
    const level = Number.parseInt(kixMatch[2], 10);
    return {
      depth: Number.isFinite(level) ? Math.max(0, Math.min(8, level)) : fallbackDepth,
      kixKey: `${kixMatch[1]}-${kixMatch[2]}`,
      isStart,
    };
  }
  return { depth: fallbackDepth, isStart };
}

function detectLiDepthOverride(liEl: HtmlElementNode, baseDepth: number): number {
  const cls = liEl.attrs.class ?? "";
  const bulletMatch = cls.match(/\bli-bullet-(\d+)\b/);
  if (bulletMatch) {
    const level = Number.parseInt(bulletMatch[1], 10);
    if (Number.isFinite(level) && level > baseDepth) {
      return Math.min(8, level);
    }
  }
  const style = parseStyleMap(liEl.attrs.style);
  const ml = style["margin-left"];
  if (ml) {
    const emMatch = ml.match(/^([\d.]+)em$/i);
    if (emMatch) {
      const em = Number.parseFloat(emMatch[1]);
      if (Number.isFinite(em) && em > 0) {
        const docxLevel = Math.round(em / 1.25);
        if (docxLevel > baseDepth) return Math.min(8, docxLevel);
      }
    }
  }
  return baseDepth;
}

function renderList(
  listEl: HtmlElementNode,
  state: HtmlRenderState,
  listDepth: number,
): string {
  const isOrdered = listEl.tag === "ol";
  const { depth, kixKey, isStart } = detectListInfo(listEl, listDepth);

  let counter = 1;
  const startAttr = listEl.attrs.start
    ? Number.parseInt(listEl.attrs.start, 10)
    : NaN;
  if (isOrdered) {
    if (Number.isFinite(startAttr) && startAttr >= 0) {
      counter = startAttr;
    } else if (kixKey && !isStart && state.orderedListCounters.has(kixKey)) {
      counter = state.orderedListCounters.get(kixKey)!;
    }
  }

  const lines: string[] = [];

  for (const child of listEl.children) {
    if (child.type !== "element") continue;

    if (child.tag === "ul" || child.tag === "ol") {
      const nested = renderList(child, state, depth + 1);
      if (nested) lines.push(nested);
      continue;
    }

    if (child.tag !== "li") continue;

    const itemDepth = detectLiDepthOverride(child, depth);
    const indent = "  ".repeat(itemDepth);
    const bullet = isOrdered ? `${counter}. ` : "- ";
    if (isOrdered) counter++;

    const inlineNodes: HtmlNode[] = [];
    const nestedLists: HtmlElementNode[] = [];
    const extraBlocks: string[] = [];

    for (const liChild of child.children) {
      if (
        liChild.type === "element" &&
        (liChild.tag === "ul" || liChild.tag === "ol")
      ) {
        nestedLists.push(liChild);
      } else if (liChild.type === "element" && liChild.tag === "table") {
        const tbl = renderHtmlTable(liChild, state);
        if (tbl) extraBlocks.push(tbl);
      } else if (liChild.type === "element" && liChild.tag === "p") {
        if (inlineNodes.length > 0 && liChild.children.length > 0) {
          inlineNodes.push({ type: "text", text: " " });
        }
        inlineNodes.push(...liChild.children);
      } else {
        inlineNodes.push(liChild);
      }
    }

    const itemText = renderInlineNodes(
      inlineNodes,
      state,
      DEFAULT_INLINE_CTX,
    ).trim();

    if (itemText) {
      const itemLines = itemText.split("\n");
      lines.push(`${indent}${bullet}${itemLines[0].trim()}`);
      for (let k = 1; k < itemLines.length; k++) {
        const cont = itemLines[k].trim();
        if (cont) {
          lines.push(`${indent}  ${cont}`);
        }
      }
    }

    for (const block of extraBlocks) {
      const indented = block
        .split("\n")
        .map((l) => `${indent}  ${l}`)
        .join("\n");
      lines.push(indented);
    }

    for (const sub of nestedLists) {
      const nested = renderList(sub, state, itemDepth + 1);
      if (nested) lines.push(nested);
    }
  }

  if (isOrdered && kixKey) {
    state.orderedListCounters.set(kixKey, counter);
  }

  return lines.join("\n");
}

function renderPreCode(preNode: HtmlElementNode): string {
  const raw = collectPlainText(preNode).replace(/^\n+|\n+$/g, "");
  if (!raw) return "";
  const fence = raw.includes("```") ? "````" : "```";
  return `${fence}\n${raw}\n${fence}`;
}

function isBlockTag(tag: string): boolean {
  return (
    tag === "p" ||
    tag === "div" ||
    tag === "h1" ||
    tag === "h2" ||
    tag === "h3" ||
    tag === "h4" ||
    tag === "h5" ||
    tag === "h6" ||
    tag === "ul" ||
    tag === "ol" ||
    tag === "table" ||
    tag === "blockquote" ||
    tag === "pre" ||
    tag === "hr" ||
    tag === "figure" ||
    tag === "figcaption"
  );
}

function renderBlockElement(
  el: HtmlElementNode,
  state: HtmlRenderState,
  listDepth: number,
): string {
  const tag = el.tag;

  if (/^h[1-6]$/.test(tag)) {
    const level = Number.parseInt(tag.slice(1), 10);
    const headingCtx: InlineContext = { ...DEFAULT_INLINE_CTX, inHeading: true };
    const text = renderInlineNodes(el.children, state, headingCtx)
      .replace(/\s*\n+\s*/g, " ")
      .trim();
    if (!text) return "";
    return `${"#".repeat(level)} ${text}`;
  }

  if (tag === "hr") {
    return "---";
  }

  if (tag === "pre") {
    return renderPreCode(el);
  }

  if (tag === "blockquote") {
    const inner = renderBlockChildren(el.children, state, listDepth).trim();
    if (!inner) return "";
    return inner
      .split("\n")
      .map((line) => (line.trim() ? `> ${line}` : ">"))
      .join("\n");
  }

  if (tag === "ul" || tag === "ol") {
    return renderList(el, state, listDepth);
  }

  if (tag === "table") {
    return renderHtmlTable(el, state);
  }

  if (tag === "p") {
    const cls = (el.attrs.class ?? "").toLowerCase();
    const isTitleClass = /\btitle\b/.test(cls) && !/\bsubtitle\b/.test(cls);
    const isSubtitleClass = /\bsubtitle\b/.test(cls);

    const ctx: InlineContext = isTitleClass
      ? { ...DEFAULT_INLINE_CTX, inHeading: true }
      : DEFAULT_INLINE_CTX;
    const text = renderInlineNodes(el.children, state, ctx).trim();
    if (!text) return "";

    if (isTitleClass) {
      return `# ${text.replace(/\s*\n+\s*/g, " ")}`;
    }
    if (isSubtitleClass) {
      return wrapInlineMarker(text, "*");
    }
    return text;
  }

  if (tag === "div" || tag === "figure" || tag === "figcaption") {
    return renderBlockChildren(el.children, state, listDepth);
  }

  // Fallback for unknown wrapper
  return renderInlineNodes(el.children, state, DEFAULT_INLINE_CTX).trim();
}

function renderBlockChildren(
  nodes: HtmlNode[],
  state: HtmlRenderState,
  listDepth: number,
): string {
  const blocks: Array<{ kind: "list" | "other"; text: string }> = [];
  const inlineBuf: HtmlNode[] = [];

  const flushInline = () => {
    if (inlineBuf.length === 0) return;
    const text = renderInlineNodes(
      inlineBuf,
      state,
      DEFAULT_INLINE_CTX,
    ).trim();
    inlineBuf.length = 0;
    if (text) {
      blocks.push({ kind: "other", text });
    }
  };

  for (const node of nodes) {
    if (node.type === "element" && isBlockTag(node.tag)) {
      flushInline();
      const rawRendered = renderBlockElement(node, state, listDepth);
      const isList = node.tag === "ul" || node.tag === "ol";
      const rendered = isList
        ? rawRendered.replace(/^\n+|\n+$/g, "")
        : rawRendered.trim();
      if (rendered.trim()) {
        blocks.push({ kind: isList ? "list" : "other", text: rendered });
      }
    } else {
      inlineBuf.push(node);
    }
  }
  flushInline();

  // Keep consecutive Google Docs sibling lists (<ul>/<ol>) tightly joined with single newline
  let out = "";
  for (let i = 0; i < blocks.length; i++) {
    if (i > 0) {
      const prev = blocks[i - 1];
      const curr = blocks[i];
      out += prev.kind === "list" && curr.kind === "list" ? "\n" : "\n\n";
    }
    out += blocks[i].text;
  }
  return out;
}

/**
 * Convert HTML (Google Docs export or parsed .docx) into clean Obsidian Markdown
 * plus optional extracted raster image assets.
 */
export function convertHtmlToMarkdown(
  rawHtml: string,
  options: HtmlToMarkdownOptions = {},
): { markdown: string; assets: ExtractedImageAsset[] } {
  const sanitized = sanitizeDocumentHtml(rawHtml, { stripColors: true });
  const styledHtml = options.stylesCss?.trim()
    ? inlineGoogleDocsStyles(sanitized, options.stylesCss, { stripColors: true })
    : sanitized;

  const root = parseHtmlFragment(styledHtml);
  const state: HtmlRenderState = {
    assets: [],
    extractImages: Boolean(options.extractImages),
    orderedListCounters: new Map<string, number>(),
  };

  const md = renderBlockChildren(root.children, state, 0)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+|\s+$/g, "");

  return {
    markdown: md,
    assets: state.assets,
  };
}

/**
 * Convert a single ParsedSheet into a clean GFM Markdown table,
 * preserving cell hyperlinks, alignment, and trimming trailing empty rows/columns.
 */
export function sheetToRichMarkdownTable(
  sheet: ParsedSheet,
  maxRows = 2000,
): string {
  if (sheet.rows.length === 0 || sheet.colCount === 0) return "";

  // Determine effective bounds (trim trailing completely empty rows & cols)
  let lastNonEmptyRow = -1;
  let lastNonEmptyCol = -1;
  for (let r = 0; r < sheet.rows.length; r++) {
    const row = sheet.rows[r];
    for (let c = 0; c < Math.min(row.length, sheet.colCount); c++) {
      const cell = row[c];
      if (!cell || cell.mergedHidden) continue;
      if (cell.value.trim() !== "" || cell.hyperlink) {
        if (r > lastNonEmptyRow) lastNonEmptyRow = r;
        if (c > lastNonEmptyCol) lastNonEmptyCol = c;
      }
    }
  }

  if (lastNonEmptyRow < 0 || lastNonEmptyCol < 0) return "";

  const totalRows = lastNonEmptyRow + 1;
  const colCount = lastNonEmptyCol + 1;
  const limit = Math.min(totalRows, Math.max(1, maxRows));

  // Infer column alignments from data rows (or all rows if single row)
  const alignments: string[] = [];
  for (let c = 0; c < colCount; c++) {
    let numericCount = 0;
    let centerCount = 0;
    let rightCount = 0;
    let dataCount = 0;
    const startRow = limit > 1 ? 1 : 0;
    for (let r = startRow; r < Math.min(limit, startRow + 50); r++) {
      const cell = sheet.rows[r]?.[c];
      if (!cell || cell.mergedHidden || !cell.value.trim()) continue;
      dataCount++;
      if (cell.align === "center") centerCount++;
      else if (cell.align === "right") rightCount++;
      else if (cell.isNumeric) numericCount++;
    }
    if (dataCount > 0 && centerCount > dataCount / 2) {
      alignments.push(":---:");
    } else if (dataCount > 0 && (rightCount + numericCount) > dataCount / 2) {
      alignments.push("---:");
    } else {
      alignments.push("---");
    }
  }

  const lines: string[] = [];
  for (let r = 0; r < limit; r++) {
    const row = sheet.rows[r];
    const cells: string[] = [];
    for (let c = 0; c < colCount; c++) {
      const cell = row?.[c];
      if (!cell || cell.mergedHidden) {
        cells.push("");
        continue;
      }
      if (cell.hyperlink && isSafeHref(cell.hyperlink)) {
        const label = escapeTableCell(cell.value || cell.hyperlink);
        cells.push(`[${label}](${cell.hyperlink})`);
      } else {
        cells.push(escapeTableCell(cell.value));
      }
    }
    lines.push(`| ${cells.join(" | ")} |`);
    if (r === 0) {
      lines.push(`| ${alignments.join(" | ")} |`);
    }
  }

  if (totalRows > limit) {
    lines.push("");
    lines.push(`> *Showing ${limit} of ${totalRows} rows.*`);
  }

  return lines.join("\n");
}

/**
 * Convert a multi-sheet ParsedWorkbook into Markdown.
 */
export function workbookToMarkdown(
  workbook: ParsedWorkbook,
  options: WorkbookMarkdownOptions = {},
): string {
  const maxRows = options.maxRowsPerSheet ?? 2000;
  if (workbook.sheets.length === 0) {
    return "_Empty spreadsheet._";
  }

  const multiSheet = workbook.sheets.length > 1;
  const sections: string[] = [];

  for (const sheet of workbook.sheets) {
    const table = sheetToRichMarkdownTable(sheet, maxRows);
    if (multiSheet) {
      sections.push(`## ${sheet.name}\n\n${table || "_Empty sheet._"}`);
    } else {
      sections.push(table || "_Empty sheet._");
    }
  }

  return sections.join("\n\n").trim();
}

function formatPptxParagraph(para: PptxTextParagraph): string {
  // Merge consecutive runs with identical bold/italic styling before formatting
  const mergedRuns: Array<{ text: string; bold: boolean; italic: boolean }> = [];
  for (const run of para.runs) {
    const bold = Boolean(run.bold);
    const italic = Boolean(run.italic);
    const prev = mergedRuns[mergedRuns.length - 1];
    if (prev && prev.bold === bold && prev.italic === italic) {
      prev.text += run.text;
    } else {
      mergedRuns.push({ text: run.text, bold, italic });
    }
  }

  let line = "";
  for (const run of mergedRuns) {
    if (run.text === "\n") {
      line += "  \n";
      continue;
    }
    let piece = run.text;
    if (run.bold && run.italic) {
      piece = wrapInlineMarker(piece, "***");
    } else if (run.bold) {
      piece = wrapInlineMarker(piece, "**");
    } else if (run.italic) {
      piece = wrapInlineMarker(piece, "*");
    }
    line += piece;
  }

  const trimmed = line.trim();
  if (!trimmed) return "";

  if (para.isBullet) {
    const indent = "  ".repeat(Math.max(0, Math.min(8, para.level)));
    return `${indent}- ${trimmed}`;
  }
  return trimmed;
}

function pptxTableToMarkdown(rows: string[][]): string {
  if (rows.length === 0) return "";
  let maxCols = 0;
  for (const r of rows) {
    if (r.length > maxCols) maxCols = r.length;
  }
  if (maxCols === 0) return "";

  const lines: string[] = [];
  for (let r = 0; r < rows.length; r++) {
    const padded: string[] = [];
    for (let c = 0; c < maxCols; c++) {
      padded.push(escapeTableCell(rows[r][c] ?? ""));
    }
    lines.push(`| ${padded.join(" | ")} |`);
    if (r === 0) {
      lines.push(`| ${padded.map(() => "---").join(" | ")} |`);
    }
  }
  return lines.join("\n");
}

/**
 * Convert a ParsedPptxDeck into structured slide-by-slide Markdown + extracted images.
 */
export function pptxDeckToMarkdown(
  deck: ParsedPptxDeck,
  options: PptxMarkdownOptions = {},
): { markdown: string; assets: ExtractedImageAsset[] } {
  const assets: ExtractedImageAsset[] = [];
  const extractImages = Boolean(options.extractImages);

  if (deck.slides.length === 0) {
    return { markdown: "_Empty presentation._", assets };
  }

  const slideBlocks: string[] = [];

  for (const slide of deck.slides) {
    const parts: string[] = [];
    const heading = slide.title
      ? `## Slide ${slide.index}: ${slide.title}`
      : `## Slide ${slide.index}`;
    parts.push(heading);

    const normalizedTitle = slide.title
      ? slide.title.replace(/\s+/g, " ").trim().toLowerCase()
      : "";
    let skippedTitleBox = false;

    for (const el of slide.elements) {
      if (el.type === "text" && el.paragraphs && el.paragraphs.length > 0) {
        const boxPlain = el.paragraphs
          .map((p) => p.text)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim()
          .toLowerCase();

        // Avoid repeating the slide title directly below the slide heading
        if (normalizedTitle && !skippedTitleBox && boxPlain === normalizedTitle) {
          skippedTitleBox = true;
          continue;
        }

        const paraLines: string[] = [];
        for (const para of el.paragraphs) {
          const formatted = formatPptxParagraph(para);
          if (formatted) paraLines.push(formatted);
        }
        if (paraLines.length > 0) {
          parts.push(paraLines.join("\n"));
        }
      } else if (el.type === "image" && el.imageDataUrl) {
        const imgMd = extractImageAsset(
          el.imageDataUrl,
          el.imageAlt ?? "",
          assets,
          extractImages,
        );
        if (imgMd) parts.push(imgMd);
      } else if (el.type === "table" && el.tableRows) {
        const tbl = pptxTableToMarkdown(el.tableRows);
        if (tbl) parts.push(tbl);
      }
    }

    if (slide.notes && slide.notes.trim()) {
      const noteLines = slide.notes
        .trim()
        .split(/\r?\n/)
        .map((line) => (line.trim() ? `> ${line}` : ">"));
      parts.push(`> [!note] Speaker notes\n${noteLines.join("\n")}`);
    }

    slideBlocks.push(parts.join("\n\n"));
  }

  return {
    markdown: slideBlocks.join("\n\n---\n\n").trim(),
    assets,
  };
}

/**
 * Reconstruct clean paragraphs from PDF.js `page.getTextContent().items`.
 */
export function pdfTextItemsToMarkdown(items: PdfTextItemLike[]): string {
  interface LineEntry {
    text: string;
    y: number | null;
    height: number;
  }

  const lines: LineEntry[] = [];
  let currentLine = "";
  let currentY: number | null = null;
  let currentHeight = 12;
  let prevEndX: number | null = null;

  const pushCurrentLine = () => {
    const trimmed = currentLine.replace(/[ \t]+/g, " ").trim();
    if (trimmed) {
      lines.push({
        text: trimmed,
        y: currentY,
        height: currentHeight,
      });
    }
    currentLine = "";
    prevEndX = null;
  };

  for (const item of items) {
    const str = item.str ?? "";
    const hasCoords = Array.isArray(item.transform) && item.transform.length >= 6;
    const x = hasCoords ? item.transform![4] : null;
    const y = hasCoords ? item.transform![5] : null;
    const itemHeight =
      typeof item.height === "number" && item.height > 0
        ? item.height
        : hasCoords
          ? Math.abs(item.transform![3]) || Math.abs(item.transform![0]) || 12
          : 12;

    // Start a new line if Y jumped significantly from current line
    if (
      currentLine.length > 0 &&
      currentY !== null &&
      y !== null &&
      Math.abs(y - currentY) > Math.max(currentHeight, itemHeight) * 0.6
    ) {
      pushCurrentLine();
      currentY = y;
      currentHeight = itemHeight;
    }

    if (currentLine.length === 0 && y !== null) {
      currentY = y;
      currentHeight = itemHeight;
    }

    if (str) {
      // Insert space between horizontally separated chunks on the same line
      if (
        currentLine.length > 0 &&
        !currentLine.endsWith(" ") &&
        !str.startsWith(" ") &&
        x !== null &&
        prevEndX !== null &&
        x - prevEndX > Math.max(2, itemHeight * 0.2)
      ) {
        currentLine += " ";
      }
      currentLine += str;

      if (x !== null) {
        const width = typeof item.width === "number" && item.width >= 0 ? item.width : 0;
        prevEndX = x + width;
      }
    }

    if (item.hasEOL) {
      pushCurrentLine();
      currentY = null;
    }
  }
  pushCurrentLine();

  if (lines.length === 0) return "";

  const paragraphs: string[] = [];
  let paraLines: string[] = [lines[0].text];

  for (let i = 1; i < lines.length; i++) {
    const prev = lines[i - 1];
    const curr = lines[i];
    const lineH = Math.max(prev.height, curr.height, 10);
    const isParagraphGap =
      prev.y !== null &&
      curr.y !== null &&
      Math.abs(prev.y - curr.y) > lineH * 1.45;

    if (isParagraphGap) {
      paragraphs.push(paraLines.join("\n"));
      paraLines = [curr.text];
    } else {
      paraLines.push(curr.text);
    }
  }
  paragraphs.push(paraLines.join("\n"));

  return paragraphs.join("\n\n").trim();
}

/**
 * Format extracted per-page PDF text (and optional presentation notes) into Markdown.
 */
export function pdfPagesToMarkdown(
  pages: string[],
  options: {
    isPresentation?: boolean;
    notesText?: string;
    sourceUrl?: string;
  } = {},
): string {
  const nonEmptyPages = pages
    .map((text, idx) => ({ pageNum: idx + 1, text: text.trim() }))
    .filter((p) => p.text.length > 0);

  const label = options.isPresentation ? "Slide" : "Page";
  const sections: string[] = [];

  if (nonEmptyPages.length === 1 && pages.length === 1) {
    sections.push(nonEmptyPages[0].text);
  } else if (nonEmptyPages.length > 0) {
    for (const p of nonEmptyPages) {
      sections.push(`## ${label} ${p.pageNum}\n\n${p.text}`);
    }
  } else if (options.notesText && options.notesText.trim()) {
    sections.push(options.notesText.trim());
  } else {
    const linkSuffix = options.sourceUrl
      ? ` [Open original in Google Drive](${options.sourceUrl})`
      : "";
    sections.push(
      `> [!info] No selectable text was found in this PDF.${linkSuffix}`,
    );
  }

  return sections.join("\n\n").trim();
}

function escapeYamlString(value: string): string {
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, " ");
  return `"${escaped}"`;
}

function formatTodayIso(): string {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export interface FrontmatterInput {
  title: string;
  parsedUrl: ParsedGoogleDriveUrl;
  resolvedKind: GoogleDocKind;
  metadata?: DriveFileMetadata;
  convertedDate?: string;
}

/**
 * Build Obsidian-compatible YAML frontmatter for a converted Google Drive note.
 */
export function buildNoteFrontmatter(input: FrontmatterInput): string {
  const sourceUrl = buildBrowserUrl(input.parsedUrl);
  const lines: string[] = [
    "---",
    `title: ${escapeYamlString(input.title)}`,
    `source: ${escapeYamlString(sourceUrl)}`,
    `gdrive_id: ${escapeYamlString(input.parsedUrl.fileId)}`,
    `gdrive_type: ${input.resolvedKind}`,
  ];

  const owner = input.metadata?.owners?.[0];
  const author = owner?.displayName || owner?.emailAddress;
  if (author) {
    lines.push(`author: ${escapeYamlString(author)}`);
  }

  if (input.metadata?.modifiedTime) {
    lines.push(`modified: ${escapeYamlString(input.metadata.modifiedTime)}`);
  }

  lines.push(`converted: ${input.convertedDate ?? formatTodayIso()}`);
  lines.push("---");

  return lines.join("\n");
}

function convertDocPayload(
  doc: ParsedDocContent,
  extractImages: boolean,
): { markdown: string; assets: ExtractedImageAsset[] } {
  return convertHtmlToMarkdown(doc.bodyHtml, {
    stylesCss: doc.stylesCss,
    extractImages,
  });
}

/**
 * Unified pure conversion entry point turning any LoadedDocumentResult
 * into a complete Markdown note string + extracted image assets.
 */
export function convertLoadedDocumentToMarkdown(
  result: LoadedDocumentResult,
  options: DocumentMarkdownOptions = {},
): MarkdownConversionOutput {
  const includeFrontmatter = options.includeFrontmatter ?? true;
  const extractImages = options.extractImages ?? true;
  const title =
    stripDocumentExtension(
      result.metadata?.name || result.payload.title || "Google Drive Document",
    ) || "Google Drive Document";

  let bodyMd = "";
  let assets: ExtractedImageAsset[] = [];

  switch (result.payload.kind) {
    case "html-doc": {
      const converted = convertDocPayload(result.payload, extractImages);
      bodyMd = converted.markdown;
      assets = converted.assets;
      break;
    }
    case "spreadsheet": {
      bodyMd = workbookToMarkdown(result.payload, {
        maxRowsPerSheet: options.maxRowsPerSheet,
      });
      break;
    }
    case "pptx-deck": {
      const converted = pptxDeckToMarkdown(result.payload, { extractImages });
      bodyMd = converted.markdown;
      assets = converted.assets;
      break;
    }
    case "pdf": {
      bodyMd = pdfPagesToMarkdown(options.pdfPages ?? [], {
        isPresentation: result.payload.isPresentation,
        notesText: result.payload.notesText,
        sourceUrl: buildBrowserUrl(result.parsedUrl),
      });
      break;
    }
  }

  const parts: string[] = [];
  if (includeFrontmatter) {
    parts.push(
      buildNoteFrontmatter({
        title,
        parsedUrl: result.parsedUrl,
        resolvedKind: result.resolvedKind,
        metadata: result.metadata,
        convertedDate: options.convertedDate,
      }),
    );
  }

  // Add top-level H1 heading if the body does not already begin with an H1
  const trimmedBody = bodyMd.trim();
  if (!/^#\s+/.test(trimmedBody)) {
    parts.push(`# ${title}`);
  }

  if (trimmedBody) {
    parts.push(trimmedBody);
  }

  return {
    title,
    markdown: `${parts.join("\n\n")}\n`,
    assets,
  };
}
