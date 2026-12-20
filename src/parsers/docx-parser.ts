import { strFromU8, unzipSync } from "fflate";
import type { ParsedDocContent } from "../types.ts";
import {
  childElements,
  findAll,
  firstChild,
  imageMimeFromPath,
  parseRelationships,
  parseXml,
  resolveZipPath,
  textContent,
  uint8ToBase64,
  type OoxmlRel,
  type XmlNode,
} from "./xml.ts";

const SAFE_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
]);

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeColorHex(val?: string): string | undefined {
  if (!val || val === "auto") return undefined;
  const cleaned = val.replace(/^#/, "");
  return /^[0-9a-fA-F]{6}$/.test(cleaned) ? `#${cleaned}` : undefined;
}

const HIGHLIGHT_MAP: Record<string, string> = {
  yellow: "#fff59d",
  green: "#c8e6c9",
  cyan: "#b2ebf2",
  magenta: "#f8bbd0",
  blue: "#bbdefb",
  red: "#ffcdd2",
  lightGray: "#e0e0e0",
  darkYellow: "#ffe082",
};

interface NumberingMap {
  /** numId -> Set of ordered levels ("ol" | "ul") */
  orderedByNumId: Map<string, Map<number, "ol" | "ul">>;
}

function parseNumberingXml(xml: string | undefined): NumberingMap {
  const orderedByNumId = new Map<string, Map<number, "ol" | "ul">>();
  if (!xml) return { orderedByNumId };
  const root = parseXml(xml);
  if (!root) return { orderedByNumId };

  const abstractFormats = new Map<string, Map<number, "ol" | "ul">>();
  for (const abs of childElements(root, "abstractNum")) {
    const absId = abs.attrs.abstractNumId;
    if (!absId) continue;
    const lvlMap = new Map<number, "ol" | "ul">();
    for (const lvl of childElements(abs, "lvl")) {
      const ilvl = Number.parseInt(lvl.attrs.ilvl ?? "0", 10) || 0;
      const numFmt = firstChild(lvl, "numFmt")?.attrs.val ?? "bullet";
      lvlMap.set(ilvl, numFmt === "bullet" ? "ul" : "ol");
    }
    abstractFormats.set(absId, lvlMap);
  }

  for (const num of childElements(root, "num")) {
    const numId = num.attrs.numId;
    const absRef = firstChild(num, "abstractNumId")?.attrs.val;
    if (numId && absRef && abstractFormats.has(absRef)) {
      orderedByNumId.set(numId, abstractFormats.get(absRef)!);
    }
  }

  return { orderedByNumId };
}

function parseHeadingStyleLevels(xml: string | undefined): Map<string, number> {
  const map = new Map<string, number>();
  if (!xml) return map;
  const root = parseXml(xml);
  if (!root) return map;

  for (const style of childElements(root, "style")) {
    const id = style.attrs.styleId;
    if (!id) continue;
    const pPr = firstChild(style, "pPr");
    const outlineLvl = pPr ? firstChild(pPr, "outlineLvl")?.attrs.val : undefined;
    if (outlineLvl !== undefined) {
      const n = Number.parseInt(outlineLvl, 10);
      if (Number.isFinite(n) && n >= 0 && n <= 5) {
        map.set(id, n + 1);
        continue;
      }
    }
    const name = firstChild(style, "name")?.attrs.val ?? "";
    const headingMatch = name.match(/^(?:heading|제목)\s*([1-6])$/i);
    if (headingMatch) {
      map.set(id, Number.parseInt(headingMatch[1], 10));
    }
  }
  return map;
}

function readZipEntry(
  entries: Record<string, Uint8Array>,
  path: string,
): Uint8Array | undefined {
  if (entries[path]) return entries[path];
  const lower = path.toLowerCase();
  for (const key of Object.keys(entries)) {
    if (key.toLowerCase() === lower) return entries[key];
  }
  return undefined;
}

function renderRun(
  runNode: XmlNode,
  entries: Record<string, Uint8Array>,
  rels: Map<string, OoxmlRel>,
): string {
  const rPr = firstChild(runNode, "rPr");
  let bold = false;
  let italic = false;
  let underline = false;
  let strike = false;
  let vertAlign: string | undefined;
  let color: string | undefined;
  let highlight: string | undefined;
  let fontSizePt: number | undefined;

  if (rPr) {
    const b = firstChild(rPr, "b");
    if (b && b.attrs.val !== "0" && b.attrs.val !== "false") bold = true;
    const i = firstChild(rPr, "i");
    if (i && i.attrs.val !== "0" && i.attrs.val !== "false") italic = true;
    const u = firstChild(rPr, "u");
    if (u && u.attrs.val !== "none") underline = true;
    const s = firstChild(rPr, "strike");
    if (s && s.attrs.val !== "0" && s.attrs.val !== "false") strike = true;
    vertAlign = firstChild(rPr, "vertAlign")?.attrs.val;
    color = sanitizeColorHex(firstChild(rPr, "color")?.attrs.val);
    const hlVal = firstChild(rPr, "highlight")?.attrs.val;
    if (hlVal && HIGHLIGHT_MAP[hlVal]) {
      highlight = HIGHLIGHT_MAP[hlVal];
    }
    const sz = firstChild(rPr, "sz")?.attrs.val;
    if (sz) {
      const halfPts = Number.parseInt(sz, 10);
      if (Number.isFinite(halfPts) && halfPts >= 12 && halfPts <= 144) {
        fontSizePt = halfPts / 2;
      }
    }
  }

  let inner = "";
  for (const child of runNode.children) {
    if (typeof child === "string") continue;
    switch (child.localName) {
      case "t":
        inner += escapeHtml(textContent(child));
        break;
      case "br":
        inner += "<br />";
        break;
      case "tab":
        inner += "&emsp;";
        break;
      case "drawing":
      case "pict": {
        const blips = findAll(child, "blip");
        for (const blip of blips) {
          const embedId = blip.attrs["r:embed"] ?? blip.attrs.embed;
          if (!embedId) continue;
          const rel = rels.get(embedId);
          if (!rel) continue;
          const imgPath = resolveZipPath("word/", rel.target);
          const bytes = readZipEntry(entries, imgPath);
          if (!bytes) continue;
          const mime = imageMimeFromPath(imgPath);
          if (!SAFE_IMAGE_MIMES.has(mime)) continue;
          const dataUrl = `data:${mime};base64,${uint8ToBase64(bytes)}`;
          inner += `<img src="${dataUrl}" class="gdrive-docx-img" alt="Embedded image" />`;
        }
        break;
      }
    }
  }

  if (!inner) return "";

  const styles: string[] = [];
  if (color) styles.push(`color:${color}`);
  if (highlight) styles.push(`background-color:${highlight}`);
  if (fontSizePt && Math.abs(fontSizePt - 11) > 1.5) {
    styles.push(`font-size:${fontSizePt}pt`);
  }

  let html = inner;
  if (vertAlign === "superscript") html = `<sup>${html}</sup>`;
  else if (vertAlign === "subscript") html = `<sub>${html}</sub>`;
  if (strike) html = `<s>${html}</s>`;
  if (underline) html = `<u>${html}</u>`;
  if (italic) html = `<em>${html}</em>`;
  if (bold) html = `<strong>${html}</strong>`;
  if (styles.length > 0) {
    html = `<span style="${styles.join(";")}">${html}</span>`;
  }
  return html;
}

function renderParagraphInner(
  pNode: XmlNode,
  entries: Record<string, Uint8Array>,
  rels: Map<string, OoxmlRel>,
): string {
  let html = "";
  for (const child of pNode.children) {
    if (typeof child === "string") continue;
    if (child.localName === "r") {
      html += renderRun(child, entries, rels);
    } else if (child.localName === "hyperlink") {
      const rId = child.attrs["r:id"] ?? child.attrs.id;
      const rel = rId ? rels.get(rId) : undefined;
      const href = rel?.target;
      let linkContent = "";
      for (const run of childElements(child, "r")) {
        linkContent += renderRun(run, entries, rels);
      }
      if (href && /^https?:|^mailto:/i.test(href)) {
        html += `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${linkContent || escapeHtml(href)}</a>`;
      } else {
        html += linkContent;
      }
    }
  }
  return html;
}

function inferHeadingLevel(
  pNode: XmlNode,
  headingStyles: Map<string, number>,
): number {
  const pPr = firstChild(pNode, "pPr");
  if (!pPr) return 0;
  const pStyle = firstChild(pPr, "pStyle")?.attrs.val;
  if (pStyle) {
    const mapped = headingStyles.get(pStyle);
    if (mapped) return mapped;
    const direct = pStyle.match(/^(?:Heading|Title|제목)\s*([1-6])?$/i);
    if (direct) {
      if (pStyle.toLowerCase() === "title") return 1;
      return direct[1] ? Number.parseInt(direct[1], 10) : 1;
    }
  }
  const outlineLvl = firstChild(pPr, "outlineLvl")?.attrs.val;
  if (outlineLvl !== undefined) {
    const n = Number.parseInt(outlineLvl, 10);
    if (Number.isFinite(n) && n >= 0 && n <= 5) return n + 1;
  }
  return 0;
}

function renderTable(
  tblNode: XmlNode,
  entries: Record<string, Uint8Array>,
  rels: Map<string, OoxmlRel>,
  headingStyles: Map<string, number>,
): string {
  const rowsHtml: string[] = [];
  const trNodes = childElements(tblNode, "tr");

  for (let rIdx = 0; rIdx < trNodes.length; rIdx++) {
    const tr = trNodes[rIdx];
    const trPr = firstChild(tr, "trPr");
    const isHeaderRow = rIdx === 0 && trPr !== undefined && firstChild(trPr, "tblHeader") !== undefined;
    const cellTag = isHeaderRow ? "th" : "td";
    const cellsHtml: string[] = [];

    for (const tc of childElements(tr, "tc")) {
      const tcPr = firstChild(tc, "tcPr");
      const gridSpanRaw = tcPr ? firstChild(tcPr, "gridSpan")?.attrs.val : undefined;
      const colSpan = gridSpanRaw ? Number.parseInt(gridSpanRaw, 10) : 1;
      const shdFill = tcPr ? sanitizeColorHex(firstChild(tcPr, "shd")?.attrs.fill) : undefined;

      const paras: string[] = [];
      for (const p of childElements(tc, "p")) {
        const inner = renderParagraphInner(p, entries, rels);
        if (inner) paras.push(`<p>${inner}</p>`);
      }

      const attrs: string[] = [];
      if (colSpan > 1) attrs.push(`colspan="${colSpan}"`);
      if (shdFill && shdFill.toUpperCase() !== "#FFFFFF") {
        attrs.push(`style="background-color:${shdFill}"`);
      }

      const attrStr = attrs.length > 0 ? " " + attrs.join(" ") : "";
      cellsHtml.push(`<${cellTag}${attrStr}>${paras.join("") || "&nbsp;"}</${cellTag}>`);
    }

    rowsHtml.push(`<tr>${cellsHtml.join("")}</tr>`);
  }

  void headingStyles;
  return `<div class="gdrive-docx-table-wrap"><table class="gdrive-docx-table">${rowsHtml.join("")}</table></div>`;
}

/**
 * Parse a .docx Word document archive into sanitized HTML for viewing inside Obsidian.
 */
export function parseDocx(
  bytes: Uint8Array,
  fallbackTitle = "Word Document",
): ParsedDocContent {
  const entries = unzipSync(bytes);
  const docBytes = readZipEntry(entries, "word/document.xml");
  if (!docBytes) {
    throw new Error("Invalid .docx archive: missing word/document.xml");
  }

  const docRoot = parseXml(strFromU8(docBytes));
  if (!docRoot) {
    throw new Error("Invalid word/document.xml");
  }

  const body = firstChild(docRoot, "body");
  if (!body) {
    throw new Error("Invalid .docx document: missing w:body");
  }

  const relsBytes = readZipEntry(entries, "word/_rels/document.xml.rels");
  const rels = relsBytes ? parseRelationships(strFromU8(relsBytes)) : new Map<string, OoxmlRel>();

  const stylesBytes = readZipEntry(entries, "word/styles.xml");
  const headingStyles = parseHeadingStyleLevels(
    stylesBytes ? strFromU8(stylesBytes) : undefined,
  );

  const numberingBytes = readZipEntry(entries, "word/numbering.xml");
  const numbering = parseNumberingXml(
    numberingBytes ? strFromU8(numberingBytes) : undefined,
  );

  const blocks: string[] = [];
  let activeListTag: "ul" | "ol" | null = null;

  const closeList = () => {
    if (activeListTag) {
      blocks.push(`</${activeListTag}>`);
      activeListTag = null;
    }
  };

  for (const child of body.children) {
    if (typeof child === "string") continue;

    if (child.localName === "p") {
      const inner = renderParagraphInner(child, entries, rels);
      const pPr = firstChild(child, "pPr");
      const numPr = pPr ? firstChild(pPr, "numPr") : undefined;
      const alignVal = pPr ? firstChild(pPr, "jc")?.attrs.val : undefined;
      const alignStyle =
        alignVal === "center" || alignVal === "right" || alignVal === "justify"
          ? ` style="text-align:${alignVal}"`
          : "";

      if (numPr && inner) {
        const numId = firstChild(numPr, "numId")?.attrs.val ?? "";
        const ilvl = Number.parseInt(firstChild(numPr, "ilvl")?.attrs.val ?? "0", 10) || 0;
        const listTag = numbering.orderedByNumId.get(numId)?.get(ilvl) ?? "ul";
        if (activeListTag !== listTag) {
          closeList();
          activeListTag = listTag;
          blocks.push(`<${listTag}>`);
        }
        const indentAttr = ilvl > 0 ? ` style="margin-left:${ilvl * 1.25}em"` : "";
        blocks.push(`<li${indentAttr}>${inner}</li>`);
        continue;
      }

      closeList();

      const headingLevel = inferHeadingLevel(child, headingStyles);
      if (headingLevel >= 1 && headingLevel <= 6 && inner) {
        blocks.push(`<h${headingLevel}${alignStyle}>${inner}</h${headingLevel}>`);
      } else if (inner) {
        blocks.push(`<p${alignStyle}>${inner}</p>`);
      } else {
        blocks.push(`<p class="gdrive-docx-spacer">&nbsp;</p>`);
      }
    } else if (child.localName === "tbl") {
      closeList();
      blocks.push(renderTable(child, entries, rels, headingStyles));
    }
  }

  closeList();

  return {
    kind: "html-doc",
    title: fallbackTitle,
    bodyHtml: blocks.join("\n"),
    stylesCss: "",
    sourceFormat: "docx",
  };
}
