import { strFromU8, unzipSync } from "fflate";
import type {
  ParsedPptxDeck,
  PptxSlide,
  PptxSlideElement,
  PptxTextParagraph,
} from "../types.ts";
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

const DEFAULT_SLIDE_WIDTH_EMU = 9144000; // 10 inches (16:9 widescreen is 12192000 x 6858000)
const DEFAULT_SLIDE_HEIGHT_EMU = 6858000;

const SAFE_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
]);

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

function extractTransformPct(
  node: XmlNode,
  slideW: number,
  slideH: number,
): { xPct?: number; yPct?: number; wPct?: number; hPct?: number } {
  const xfrm = findAll(node, "xfrm")[0];
  if (!xfrm) return {};
  const off = firstChild(xfrm, "off");
  const ext = firstChild(xfrm, "ext");
  if (!off || !ext) return {};

  const x = Number.parseFloat(off.attrs.x ?? "");
  const y = Number.parseFloat(off.attrs.y ?? "");
  const cx = Number.parseFloat(ext.attrs.cx ?? "");
  const cy = Number.parseFloat(ext.attrs.cy ?? "");

  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(cx) || !Number.isFinite(cy)) {
    return {};
  }

  return {
    xPct: Math.max(0, Math.min(100, (x / slideW) * 100)),
    yPct: Math.max(0, Math.min(100, (y / slideH) * 100)),
    wPct: Math.max(2, Math.min(100, (cx / slideW) * 100)),
    hPct: Math.max(2, Math.min(100, (cy / slideH) * 100)),
  };
}

function parseColor(container: XmlNode | undefined): string | undefined {
  if (!container) return undefined;
  const srgb = findAll(container, "srgbClr")[0];
  if (srgb?.attrs.val && /^[0-9a-fA-F]{6}$/.test(srgb.attrs.val)) {
    return `#${srgb.attrs.val}`;
  }
  return undefined;
}

function parseTextBody(txBody: XmlNode): PptxTextParagraph[] {
  const paragraphs: PptxTextParagraph[] = [];
  for (const p of childElements(txBody, "p")) {
    const pPr = firstChild(p, "pPr");
    const level = Number.parseInt(pPr?.attrs.lvl ?? "0", 10) || 0;
    const buNone = pPr ? firstChild(pPr, "buNone") !== undefined : false;
    const hasExplicitBullet =
      pPr !== undefined &&
      (firstChild(pPr, "buChar") !== undefined ||
        firstChild(pPr, "buAutoNum") !== undefined);
    const isBullet = !buNone && (hasExplicitBullet || level > 0);

    const algn = pPr?.attrs.algn;
    const align: "left" | "center" | "right" | undefined =
      algn === "ctr" ? "center" : algn === "r" ? "right" : algn === "l" ? "left" : undefined;

    const runs: PptxTextParagraph["runs"] = [];
    for (const child of p.children) {
      if (typeof child === "string") continue;
      if (child.localName === "r" || child.localName === "fld") {
        const tNode = firstChild(child, "t");
        const text = tNode ? textContent(tNode) : "";
        if (!text) continue;
        const rPr = firstChild(child, "rPr");
        const bold = rPr?.attrs.b === "1" || rPr?.attrs.b === "true";
        const italic = rPr?.attrs.i === "1" || rPr?.attrs.i === "true";
        const underline = rPr?.attrs.u !== undefined && rPr.attrs.u !== "none";
        const szRaw = rPr?.attrs.sz ? Number.parseInt(rPr.attrs.sz, 10) : undefined;
        const fontSizePt =
          szRaw && Number.isFinite(szRaw) ? Math.round((szRaw / 100) * 10) / 10 : undefined;
        const solidFill = rPr ? firstChild(rPr, "solidFill") : undefined;
        const color = parseColor(solidFill);
        runs.push({ text, bold, italic, underline, fontSizePt, color });
      } else if (child.localName === "br") {
        runs.push({ text: "\n" });
      }
    }

    const fullText = runs.map((r) => r.text).join("").trim();
    if (fullText) {
      paragraphs.push({
        text: fullText,
        level,
        isBullet,
        align,
        runs,
      });
    }
  }
  return paragraphs;
}

function parseSlideNotes(notesXml: string | undefined): string | undefined {
  if (!notesXml) return undefined;
  const root = parseXml(notesXml);
  if (!root) return undefined;

  const lines: string[] = [];
  for (const sp of findAll(root, "sp")) {
    const ph = findAll(sp, "ph")[0];
    // Skip slide number placeholder
    if (ph?.attrs.type === "sldNum") continue;
    const txBody = firstChild(sp, "txBody");
    if (!txBody) continue;
    for (const p of childElements(txBody, "p")) {
      const txt = findAll(p, "t").map((t) => textContent(t)).join("").trim();
      if (txt) lines.push(txt);
    }
  }
  return lines.length > 0 ? lines.join("\n") : undefined;
}

function parseSingleSlide(
  slideIndex: number,
  slidePath: string,
  slideXml: string,
  rels: Map<string, OoxmlRel>,
  entries: Record<string, Uint8Array>,
  slideW: number,
  slideH: number,
): PptxSlide {
  const root = parseXml(slideXml);
  if (!root) {
    return { index: slideIndex, elements: [] };
  }

  const cSld = firstChild(root, "cSld");
  const bgNode = cSld ? firstChild(cSld, "bg") : undefined;
  const backgroundColor = parseColor(bgNode);

  const spTree = cSld ? firstChild(cSld, "spTree") : undefined;
  const elements: PptxSlideElement[] = [];
  let slideTitle: string | undefined;

  const lastSlash = slidePath.lastIndexOf("/");
  const slideDir = lastSlash >= 0 ? slidePath.slice(0, lastSlash + 1) : "ppt/slides/";

  const processNode = (node: XmlNode) => {
    if (node.localName === "sp") {
      const txBody = firstChild(node, "txBody");
      if (!txBody) return;
      const paragraphs = parseTextBody(txBody);
      if (paragraphs.length === 0) return;

      const ph = findAll(node, "ph")[0];
      const phType = ph?.attrs.type;
      if (!slideTitle && (phType === "title" || phType === "ctrTitle")) {
        slideTitle = paragraphs.map((p) => p.text).join(" ").trim();
      }

      const spPr = firstChild(node, "spPr");
      const box = spPr ? extractTransformPct(spPr, slideW, slideH) : {};
      elements.push({
        type: "text",
        ...box,
        paragraphs,
      });
    } else if (node.localName === "pic") {
      const blip = findAll(node, "blip")[0];
      const embedId = blip?.attrs["r:embed"] ?? blip?.attrs.embed;
      if (!embedId) return;
      const rel = rels.get(embedId);
      if (!rel) return;
      const imgPath = resolveZipPath(slideDir, rel.target);
      const bytes = readZipEntry(entries, imgPath);
      if (!bytes) return;
      const mime = imageMimeFromPath(imgPath);
      if (!SAFE_IMAGE_MIMES.has(mime)) return;

      const cNvPr = findAll(node, "cNvPr")[0];
      const alt = cNvPr?.attrs.descr || cNvPr?.attrs.name || "Slide image";
      const spPr = firstChild(node, "spPr");
      const box = spPr ? extractTransformPct(spPr, slideW, slideH) : {};
      elements.push({
        type: "image",
        ...box,
        imageDataUrl: `data:${mime};base64,${uint8ToBase64(bytes)}`,
        imageAlt: alt,
      });
    } else if (node.localName === "graphicFrame") {
      const tbl = findAll(node, "tbl")[0];
      if (!tbl) return;
      const tableRows: string[][] = [];
      for (const tr of childElements(tbl, "tr")) {
        const rowVals: string[] = [];
        for (const tc of childElements(tr, "tc")) {
          const text = findAll(tc, "t").map((t) => textContent(t)).join("").trim();
          rowVals.push(text);
        }
        tableRows.push(rowVals);
      }
      if (tableRows.length > 0) {
        const box = extractTransformPct(node, slideW, slideH);
        elements.push({
          type: "table",
          ...box,
          tableRows,
        });
      }
    } else if (node.localName === "grpSp") {
      for (const child of childElements(node)) {
        processNode(child);
      }
    }
  };

  if (spTree) {
    for (const child of childElements(spTree)) {
      processNode(child);
    }
  }

  // Speaker notes via relationship
  let notes: string | undefined;
  for (const rel of rels.values()) {
    if (rel.type.includes("/notesSlide")) {
      const notesPath = resolveZipPath(slideDir, rel.target);
      const notesBytes = readZipEntry(entries, notesPath);
      if (notesBytes) {
        notes = parseSlideNotes(strFromU8(notesBytes));
      }
      break;
    }
  }

  return {
    index: slideIndex,
    title: slideTitle,
    backgroundColor,
    elements,
    notes,
  };
}

/**
 * Parse a .pptx PowerPoint archive into a structured slide deck.
 */
export function parsePptx(
  bytes: Uint8Array,
  title = "Presentation",
): ParsedPptxDeck {
  const entries = unzipSync(bytes);
  const presBytes = readZipEntry(entries, "ppt/presentation.xml");
  if (!presBytes) {
    throw new Error("Invalid .pptx archive: missing ppt/presentation.xml");
  }
  const presRoot = parseXml(strFromU8(presBytes));
  if (!presRoot) {
    throw new Error("Invalid ppt/presentation.xml");
  }

  const sldSz = firstChild(presRoot, "sldSz");
  const slideWidthEmu =
    Number.parseInt(sldSz?.attrs.cx ?? "", 10) || DEFAULT_SLIDE_WIDTH_EMU;
  const slideHeightEmu =
    Number.parseInt(sldSz?.attrs.cy ?? "", 10) || DEFAULT_SLIDE_HEIGHT_EMU;

  const presRelsBytes = readZipEntry(entries, "ppt/_rels/presentation.xml.rels");
  const presRels = presRelsBytes
    ? parseRelationships(strFromU8(presRelsBytes))
    : new Map<string, OoxmlRel>();

  const sldIdLst = firstChild(presRoot, "sldIdLst");
  const sldIdNodes = sldIdLst ? childElements(sldIdLst, "sldId") : [];
  const slides: PptxSlide[] = [];

  for (let i = 0; i < sldIdNodes.length; i++) {
    const rId = sldIdNodes[i].attrs["r:id"] ?? sldIdNodes[i].attrs.id ?? "";
    const rel = presRels.get(rId);
    const slidePath = rel
      ? resolveZipPath("ppt/", rel.target)
      : `ppt/slides/slide${i + 1}.xml`;
    const slideBytes = readZipEntry(entries, slidePath);
    if (!slideBytes) continue;

    const lastSlash = slidePath.lastIndexOf("/");
    const dir = lastSlash >= 0 ? slidePath.slice(0, lastSlash + 1) : "ppt/slides/";
    const file = lastSlash >= 0 ? slidePath.slice(lastSlash + 1) : slidePath;
    const slideRelsBytes = readZipEntry(entries, `${dir}_rels/${file}.rels`);
    const slideRels = slideRelsBytes
      ? parseRelationships(strFromU8(slideRelsBytes))
      : new Map<string, OoxmlRel>();

    slides.push(
      parseSingleSlide(
        i + 1,
        slidePath,
        strFromU8(slideBytes),
        slideRels,
        entries,
        slideWidthEmu,
        slideHeightEmu,
      ),
    );
  }

  return {
    kind: "pptx-deck",
    title,
    slideWidthEmu,
    slideHeightEmu,
    slides,
  };
}
