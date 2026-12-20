import { strFromU8, unzipSync } from "fflate";
import type { ParsedSheet, ParsedWorkbook, SpreadsheetCell } from "../types.ts";
import {
  childElements,
  findAll,
  firstChild,
  parseRelationships,
  parseXml,
  resolveZipPath,
  textContent,
  type OoxmlRel,
} from "./xml.ts";

interface CellStyleInfo {
  numFmtId: number;
  formatCode?: string;
  bold?: boolean;
  italic?: boolean;
  align?: "left" | "center" | "right";
  bgColor?: string;
  textColor?: string;
}

const BUILTIN_DATE_NUMFMT_IDS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47,
]);

const BUILTIN_PERCENT_NUMFMT_IDS = new Set([9, 10]);

const BUILTIN_NUMBER_FORMAT_CODES: Record<number, string> = {
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  9: "0%",
  10: "0.00%",
  14: "yyyy-mm-dd",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  22: "yyyy-mm-dd h:mm",
  37: "#,##0 ;(#,##0)",
  38: "#,##0 ;[Red](#,##0)",
  39: "#,##0.00;(#,##0.00)",
  40: "#,##0.00;[Red](#,##0.00)",
  45: "mm:ss",
  46: "[h]:mm:ss",
  47: "mm:ss.0",
};

/**
 * Convert an Excel column label (e.g. "A" -> 0, "Z" -> 25, "AA" -> 26).
 */
export function colLettersToIndex(letters: string): number {
  let index = 0;
  const upper = letters.toUpperCase();
  for (let i = 0; i < upper.length; i++) {
    const code = upper.charCodeAt(i) - 64;
    if (code < 1 || code > 26) return -1;
    index = index * 26 + code;
  }
  return index - 1;
}

/**
 * Convert a 0-based column index back to Excel column letters (0 -> "A", 26 -> "AA").
 */
export function indexToColLetters(index: number): string {
  let n = index + 1;
  let result = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result || "A";
}

/**
 * Parse an A1 cell reference (e.g. "C12") into 0-based { row, col }.
 */
export function parseCellRef(ref: string): { row: number; col: number } | null {
  const match = ref.match(/^([A-Za-z]+)(\d+)$/);
  if (!match) return null;
  const col = colLettersToIndex(match[1]);
  const row = Number.parseInt(match[2], 10) - 1;
  if (col < 0 || row < 0) return null;
  return { row, col };
}

function stripFormatLiterals(code: string): string {
  // Remove quoted literals, escaped chars, and bracket modifiers like [Red] or [$-412]
  return code
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/\[[^\]]*\]/g, "");
}

function isDateFormatCode(numFmtId: number, formatCode?: string): boolean {
  if (BUILTIN_DATE_NUMFMT_IDS.has(numFmtId)) return true;
  if (!formatCode) return false;
  const firstSection = formatCode.split(";")[0] ?? "";
  const cleaned = stripFormatLiterals(firstSection).toLowerCase();
  if (!cleaned || cleaned === "general") return false;
  // Date/time tokens without pure numeric hash/zero dominance
  return /[ymdhs]/.test(cleaned) && !/[#?0]\.[#?0]/.test(cleaned);
}

/**
 * Convert an Excel serial date number into a readable ISO-like date/time string.
 */
export function formatExcelSerialDate(
  serial: number,
  date1904 = false,
  formatCode?: string,
): string {
  // Base epoch: 1899-12-30 UTC handles Excel's 1900 leap-year bug for serial >= 60
  const baseMs = date1904
    ? Date.UTC(1904, 0, 1)
    : Date.UTC(1899, 11, 30);
  const adjustedSerial = !date1904 && serial > 0 && serial < 60 ? serial + 1 : serial;
  const ms = Math.round(baseMs + adjustedSerial * 86400 * 1000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(serial);

  const pad = (n: number) => String(n).padStart(2, "0");
  const yyyy = d.getUTCFullYear();
  const mm = pad(d.getUTCMonth() + 1);
  const dd = pad(d.getUTCDate());
  const hh = pad(d.getUTCHours());
  const min = pad(d.getUTCMinutes());
  const ss = pad(d.getUTCSeconds());

  const lower = formatCode ? stripFormatLiterals(formatCode.split(";")[0]).toLowerCase() : "";
  const hasDate = lower ? /[yd]/.test(lower) : serial >= 1;
  const hasTime = lower ? /[hs]/.test(lower) : Math.abs(serial % 1) > 1e-6;

  if (hasDate && hasTime) {
    return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
  }
  if (!hasDate && hasTime) {
    return ss !== "00" ? `${hh}:${min}:${ss}` : `${hh}:${min}`;
  }
  return `${yyyy}-${mm}-${dd}`;
}

function formatNumericValue(
  num: number,
  style?: CellStyleInfo,
  date1904 = false,
): string {
  if (!Number.isFinite(num)) return String(num);

  const numFmtId = style?.numFmtId ?? 0;
  const formatCode = style?.formatCode ?? BUILTIN_NUMBER_FORMAT_CODES[numFmtId];

  if (isDateFormatCode(numFmtId, formatCode)) {
    return formatExcelSerialDate(num, date1904, formatCode);
  }

  const firstSection = formatCode ? formatCode.split(";")[0] : "";

  if (BUILTIN_PERCENT_NUMFMT_IDS.has(numFmtId) || firstSection.includes("%")) {
    const decimalMatch = firstSection.match(/\.([0#]+)/);
    const decimals = decimalMatch ? decimalMatch[1].length : numFmtId === 10 ? 2 : 0;
    return `${(num * 100).toFixed(decimals)}%`;
  }

  if (firstSection && firstSection.toLowerCase() !== "general") {
    const currencyMatch = firstSection.match(/([$₩€¥£])|(?:\[\$([^\]-]+)(?:-[^\]]+)?\])/);
    const currency = currencyMatch ? (currencyMatch[1] ?? currencyMatch[2] ?? "") : "";
    const usesGrouping = firstSection.includes(",");
    const decimalMatch = firstSection.match(/\.([0#]+)/);
    const decimals = decimalMatch ? decimalMatch[1].length : undefined;

    if (currency || usesGrouping || decimals !== undefined) {
      const formatted = num.toLocaleString("en-US", {
        useGrouping: usesGrouping,
        minimumFractionDigits: decimals ?? 0,
        maximumFractionDigits: decimals ?? 6,
      });
      return currency ? `${currency}${formatted}` : formatted;
    }
  }

  // General number: avoid noisy floating point tails like 0.30000000000000004
  if (Math.abs(num) > 1e-12 && !Number.isInteger(num)) {
    return String(Number(num.toPrecision(12)));
  }
  return String(num);
}

function normalizeArgbColor(rgb?: string): string | undefined {
  if (!rgb) return undefined;
  const hex = rgb.trim().replace(/^#/, "");
  if (hex.length === 8) {
    // Skip fully transparent ARGB (00......)
    if (hex.slice(0, 2).toUpperCase() === "00") return undefined;
    return `#${hex.slice(2)}`;
  }
  if (hex.length === 6) {
    return `#${hex}`;
  }
  return undefined;
}

function parseStylesXml(xml: string | undefined): CellStyleInfo[] {
  if (!xml) return [];
  const root = parseXml(xml);
  if (!root) return [];

  const customNumFmts = new Map<number, string>();
  const numFmtsNode = firstChild(root, "numFmts");
  if (numFmtsNode) {
    for (const nf of childElements(numFmtsNode, "numFmt")) {
      const id = Number.parseInt(nf.attrs.numFmtId ?? "", 10);
      if (Number.isFinite(id) && nf.attrs.formatCode) {
        customNumFmts.set(id, nf.attrs.formatCode);
      }
    }
  }

  const fonts: Array<{ bold?: boolean; italic?: boolean; color?: string }> = [];
  const fontsNode = firstChild(root, "fonts");
  if (fontsNode) {
    for (const font of childElements(fontsNode, "font")) {
      const bNode = firstChild(font, "b");
      const iNode = firstChild(font, "i");
      const colorNode = firstChild(font, "color");
      const bold = bNode !== undefined && bNode.attrs.val !== "0" && bNode.attrs.val !== "false";
      const italic = iNode !== undefined && iNode.attrs.val !== "0" && iNode.attrs.val !== "false";
      const color = normalizeArgbColor(colorNode?.attrs.rgb);
      fonts.push({ bold, italic, color });
    }
  }

  const fills: Array<{ bgColor?: string }> = [];
  const fillsNode = firstChild(root, "fills");
  if (fillsNode) {
    for (const fill of childElements(fillsNode, "fill")) {
      const pattern = firstChild(fill, "patternFill");
      const patternType = pattern?.attrs.patternType;
      if (pattern && patternType && patternType !== "none" && patternType !== "gray125") {
        const fg = firstChild(pattern, "fgColor");
        const bgColor = normalizeArgbColor(fg?.attrs.rgb);
        // Ignore pure white fill so dark mode stays readable
        fills.push({
          bgColor: bgColor && bgColor.toUpperCase() !== "#FFFFFF" ? bgColor : undefined,
        });
      } else {
        fills.push({});
      }
    }
  }

  const styles: CellStyleInfo[] = [];
  const xfsNode = firstChild(root, "cellXfs");
  if (xfsNode) {
    for (const xf of childElements(xfsNode, "xf")) {
      const numFmtId = Number.parseInt(xf.attrs.numFmtId ?? "0", 10) || 0;
      const fontId = Number.parseInt(xf.attrs.fontId ?? "-1", 10);
      const fillId = Number.parseInt(xf.attrs.fillId ?? "-1", 10);
      const alignNode = firstChild(xf, "alignment");
      const hAlign = alignNode?.attrs.horizontal;
      const align: "left" | "center" | "right" | undefined =
        hAlign === "center" || hAlign === "centerContinuous"
          ? "center"
          : hAlign === "right"
            ? "right"
            : hAlign === "left"
              ? "left"
              : undefined;

      const font = fontId >= 0 ? fonts[fontId] : undefined;
      const fill = fillId >= 0 ? fills[fillId] : undefined;
      styles.push({
        numFmtId,
        formatCode: customNumFmts.get(numFmtId) ?? BUILTIN_NUMBER_FORMAT_CODES[numFmtId],
        bold: font?.bold,
        italic: font?.italic,
        textColor: font?.color,
        bgColor: fill?.bgColor,
        align,
      });
    }
  }

  return styles;
}

function parseSharedStringsXml(xml: string | undefined): string[] {
  if (!xml) return [];
  const root = parseXml(xml);
  if (!root) return [];
  const result: string[] = [];
  for (const si of childElements(root, "si")) {
    const tNodes = findAll(si, "t");
    result.push(tNodes.map((t) => textContent(t)).join(""));
  }
  return result;
}

function parseWorksheet(
  xml: string,
  relsXml: string | undefined,
  sheetName: string,
  sheetId: string,
  sharedStrings: string[],
  styles: CellStyleInfo[],
  date1904: boolean,
): ParsedSheet {
  const root = parseXml(xml);
  if (!root) {
    return {
      name: sheetName,
      sheetId,
      rows: [],
      colCount: 0,
      colWidths: [],
      frozenRows: 0,
      frozenCols: 0,
    };
  }

  // Frozen panes
  let frozenRows = 0;
  let frozenCols = 0;
  const sheetViews = firstChild(root, "sheetViews");
  const sheetView = sheetViews ? firstChild(sheetViews, "sheetView") : undefined;
  const pane = sheetView ? firstChild(sheetView, "pane") : undefined;
  if (pane && (pane.attrs.state === "frozen" || pane.attrs.state === "frozenSplit")) {
    frozenRows = Number.parseInt(pane.attrs.ySplit ?? "0", 10) || 0;
    frozenCols = Number.parseInt(pane.attrs.xSplit ?? "0", 10) || 0;
  }

  // Column widths
  const colWidthMap = new Map<number, number>();
  const colsNode = firstChild(root, "cols");
  if (colsNode) {
    for (const col of childElements(colsNode, "col")) {
      const min = Number.parseInt(col.attrs.min ?? "0", 10);
      const max = Number.parseInt(col.attrs.max ?? "0", 10);
      const width = Number.parseFloat(col.attrs.width ?? "0");
      if (min > 0 && max >= min && width > 0) {
        const clampedMax = Math.min(max, min + 200);
        for (let c = min - 1; c < clampedMax; c++) {
          colWidthMap.set(c, Math.round(Math.max(48, Math.min(420, width * 8.2))));
        }
      }
    }
  }

  // Hyperlinks
  const rels: Map<string, OoxmlRel> = relsXml
    ? parseRelationships(relsXml)
    : new Map<string, OoxmlRel>();
  const hyperlinks = new Map<string, string>();
  const hyperlinksNode = firstChild(root, "hyperlinks");
  if (hyperlinksNode) {
    for (const hl of childElements(hyperlinksNode, "hyperlink")) {
      const ref = hl.attrs.ref;
      const rId = hl.attrs["r:id"] ?? hl.attrs.id;
      if (ref && rId) {
        const rel = rels.get(rId);
        if (rel?.target && /^https?:|^mailto:/i.test(rel.target)) {
          hyperlinks.set(ref.toUpperCase(), rel.target);
        }
      }
    }
  }

  // Cells sparse collection
  const cellMap = new Map<string, SpreadsheetCell>();
  let maxRow = -1;
  let maxCol = -1;

  const sheetData = firstChild(root, "sheetData");
  if (sheetData) {
    let implicitRow = 0;
    for (const rowNode of childElements(sheetData, "row")) {
      const rowIdx = rowNode.attrs.r
        ? Number.parseInt(rowNode.attrs.r, 10) - 1
        : implicitRow;
      implicitRow = rowIdx + 1;
      let implicitCol = 0;

      for (const cNode of childElements(rowNode, "c")) {
        const ref = cNode.attrs.r;
        const parsedRef = ref ? parseCellRef(ref) : { row: rowIdx, col: implicitCol };
        if (!parsedRef) continue;
        implicitCol = parsedRef.col + 1;

        const cellType = cNode.attrs.t ?? "n";
        const styleIdx = Number.parseInt(cNode.attrs.s ?? "-1", 10);
        const style = styleIdx >= 0 ? styles[styleIdx] : undefined;
        const vNode = firstChild(cNode, "v");
        const fNode = firstChild(cNode, "f");
        const isNode = firstChild(cNode, "is");

        let value = "";
        let raw: string | number | boolean | undefined;
        let isNumeric = false;

        if (cellType === "s") {
          const idx = Number.parseInt(vNode ? textContent(vNode) : "-1", 10);
          value = idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : "";
          raw = value;
        } else if (cellType === "inlineStr") {
          value = isNode ? findAll(isNode, "t").map((t) => textContent(t)).join("") : "";
          raw = value;
        } else if (cellType === "str" || cellType === "e") {
          value = vNode ? textContent(vNode) : "";
          raw = value;
        } else if (cellType === "b") {
          const boolVal = (vNode ? textContent(vNode).trim() : "") === "1";
          value = boolVal ? "TRUE" : "FALSE";
          raw = boolVal;
        } else if (cellType === "d") {
          value = vNode ? textContent(vNode) : "";
          raw = value;
        } else if (vNode) {
          const rawStr = textContent(vNode).trim();
          const num = Number(rawStr);
          if (rawStr !== "" && Number.isFinite(num)) {
            raw = num;
            value = formatNumericValue(num, style, date1904);
            isNumeric = !isDateFormatCode(style?.numFmtId ?? 0, style?.formatCode);
          } else {
            value = rawStr;
            raw = rawStr;
          }
        }

        const formula = fNode ? textContent(fNode).trim() || undefined : undefined;
        const cellRefKey = `${indexToColLetters(parsedRef.col)}${parsedRef.row + 1}`;
        const hyperlink = hyperlinks.get(cellRefKey);

        const hasMeaningfulContent =
          value !== "" || formula !== undefined || hyperlink !== undefined || Boolean(style?.bgColor);
        if (!hasMeaningfulContent) continue;

        if (parsedRef.row > maxRow) maxRow = parsedRef.row;
        if (parsedRef.col > maxCol) maxCol = parsedRef.col;

        cellMap.set(`${parsedRef.row}:${parsedRef.col}`, {
          value,
          raw,
          formula,
          hyperlink,
          bold: style?.bold,
          italic: style?.italic,
          align: style?.align,
          bgColor: style?.bgColor,
          textColor: style?.textColor,
          isNumeric,
        });
      }
    }
  }

  // Merge ranges
  const merges: Array<{ r1: number; c1: number; r2: number; c2: number }> = [];
  const mergeCellsNode = firstChild(root, "mergeCells");
  if (mergeCellsNode) {
    for (const mc of childElements(mergeCellsNode, "mergeCell")) {
      const ref = mc.attrs.ref;
      if (!ref || !ref.includes(":")) continue;
      const [startRef, endRef] = ref.split(":");
      const s = parseCellRef(startRef);
      const e = parseCellRef(endRef);
      if (!s || !e) continue;
      const r1 = Math.min(s.row, e.row);
      const r2 = Math.max(s.row, e.row);
      const c1 = Math.min(s.col, e.col);
      const c2 = Math.max(s.col, e.col);
      // Only include merges within or adjacent to populated area
      if (r1 <= maxRow + 1 && c1 <= maxCol + 1) {
        merges.push({ r1, c1, r2, c2 });
        if (r2 > maxRow) maxRow = r2;
        if (c2 > maxCol) maxCol = c2;
      }
    }
  }

  const rowCount = maxRow + 1;
  const colCount = maxCol + 1;

  if (rowCount <= 0 || colCount <= 0) {
    return {
      name: sheetName,
      sheetId,
      rows: [],
      colCount: 0,
      colWidths: [],
      frozenRows: 0,
      frozenCols: 0,
    };
  }

  const rows: SpreadsheetCell[][] = [];
  for (let r = 0; r < rowCount; r++) {
    const row: SpreadsheetCell[] = [];
    for (let c = 0; c < colCount; c++) {
      row.push(cellMap.get(`${r}:${c}`) ?? { value: "" });
    }
    rows.push(row);
  }

  for (const m of merges) {
    const anchor = rows[m.r1]?.[m.c1];
    if (!anchor) continue;
    const rowSpan = m.r2 - m.r1 + 1;
    const colSpan = m.c2 - m.c1 + 1;
    if (rowSpan > 1) anchor.rowSpan = rowSpan;
    if (colSpan > 1) anchor.colSpan = colSpan;
    for (let r = m.r1; r <= m.r2; r++) {
      for (let c = m.c1; c <= m.c2; c++) {
        if (r === m.r1 && c === m.c1) continue;
        if (rows[r]?.[c]) {
          rows[r][c].mergedHidden = true;
        }
      }
    }
  }

  const colWidths: number[] = [];
  for (let c = 0; c < colCount; c++) {
    colWidths.push(colWidthMap.get(c) ?? 0);
  }

  return {
    name: sheetName,
    sheetId,
    rows,
    colCount,
    colWidths,
    frozenRows: Math.min(frozenRows, rowCount),
    frozenCols: Math.min(frozenCols, colCount),
  };
}

function readZipText(
  entries: Record<string, Uint8Array>,
  path: string,
): string | undefined {
  const direct = entries[path];
  if (direct) return strFromU8(direct);
  const lower = path.toLowerCase();
  for (const key of Object.keys(entries)) {
    if (key.toLowerCase() === lower) {
      return strFromU8(entries[key]);
    }
  }
  return undefined;
}

/**
 * Parse an OOXML .xlsx binary buffer into a structured multi-sheet workbook.
 */
export function parseXlsx(
  bytes: Uint8Array,
  title = "Spreadsheet",
): ParsedWorkbook {
  const entries = unzipSync(bytes);
  const workbookXml = readZipText(entries, "xl/workbook.xml");
  if (!workbookXml) {
    throw new Error("Invalid .xlsx archive: missing xl/workbook.xml");
  }
  const workbookRoot = parseXml(workbookXml);
  if (!workbookRoot) {
    throw new Error("Invalid xl/workbook.xml");
  }

  const workbookPr = firstChild(workbookRoot, "workbookPr");
  const date1904 =
    workbookPr?.attrs.date1904 === "1" || workbookPr?.attrs.date1904 === "true";

  const relsXml = readZipText(entries, "xl/_rels/workbook.xml.rels");
  const rels: Map<string, OoxmlRel> = relsXml
    ? parseRelationships(relsXml)
    : new Map<string, OoxmlRel>();

  const sharedStrings = parseSharedStringsXml(
    readZipText(entries, "xl/sharedStrings.xml"),
  );
  const styles = parseStylesXml(readZipText(entries, "xl/styles.xml"));

  const sheetsNode = firstChild(workbookRoot, "sheets");
  const sheetNodes = sheetsNode ? childElements(sheetsNode, "sheet") : [];
  const sheets: ParsedSheet[] = [];

  for (let i = 0; i < sheetNodes.length; i++) {
    const sNode = sheetNodes[i];
    const name = sNode.attrs.name || `Sheet ${i + 1}`;
    const sheetId = sNode.attrs.sheetId ?? String(i + 1);
    const rId = sNode.attrs["r:id"] ?? sNode.attrs.id ?? "";
    const rel = rels.get(rId);
    const sheetPath = rel
      ? resolveZipPath("xl/", rel.target)
      : `xl/worksheets/sheet${i + 1}.xml`;

    const sheetXml = readZipText(entries, sheetPath);
    if (!sheetXml) continue;

    const lastSlash = sheetPath.lastIndexOf("/");
    const dir = lastSlash >= 0 ? sheetPath.slice(0, lastSlash + 1) : "";
    const file = lastSlash >= 0 ? sheetPath.slice(lastSlash + 1) : sheetPath;
    const sheetRelsXml = readZipText(entries, `${dir}_rels/${file}.rels`);

    sheets.push(
      parseWorksheet(
        sheetXml,
        sheetRelsXml,
        name,
        sheetId,
        sharedStrings,
        styles,
        date1904,
      ),
    );
  }

  return {
    kind: "spreadsheet",
    title,
    sheets,
    sourceFormat: "xlsx",
  };
}

/**
 * Parse RFC 4180 CSV text into a single-sheet ParsedWorkbook.
 */
export function parseCsv(csvText: string, title = "CSV Sheet"): ParsedWorkbook {
  const clean = csvText.replace(/^\uFEFF/, "");
  const rawRows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (clean[i + 1] === "\n") i++;
      row.push(field);
      rawRows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rawRows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rawRows.push(row);
  }

  // Drop trailing empty line
  while (
    rawRows.length > 0 &&
    rawRows[rawRows.length - 1].every((cell) => cell === "")
  ) {
    rawRows.pop();
  }

  let colCount = 0;
  for (const r of rawRows) {
    if (r.length > colCount) colCount = r.length;
  }

  const rows: SpreadsheetCell[][] = rawRows.map((r, rIdx) => {
    const cells: SpreadsheetCell[] = [];
    for (let c = 0; c < colCount; c++) {
      const value = r[c] ?? "";
      const isNum = value !== "" && !Number.isNaN(Number(value));
      cells.push({
        value,
        bold: rIdx === 0,
        isNumeric: isNum,
      });
    }
    return cells;
  });

  return {
    kind: "spreadsheet",
    title,
    sourceFormat: "csv",
    sheets: [
      {
        name: "Sheet 1",
        sheetId: "0",
        rows,
        colCount,
        colWidths: new Array<number>(colCount).fill(0),
        frozenRows: rows.length > 1 ? 1 : 0,
        frozenCols: 0,
      },
    ],
  };
}

/**
 * Convert a ParsedSheet into a GitHub-Flavored Markdown table (useful for "Copy as Markdown").
 */
export function sheetToMarkdownTable(sheet: ParsedSheet, maxRows = 200): string {
  if (sheet.rows.length === 0 || sheet.colCount === 0) return "";
  const escapeCell = (s: string) =>
    s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
  const limit = Math.min(sheet.rows.length, maxRows);
  const lines: string[] = [];

  for (let r = 0; r < limit; r++) {
    const cells = sheet.rows[r].map((cell) => escapeCell(cell.value));
    lines.push(`| ${cells.join(" | ")} |`);
    if (r === 0) {
      lines.push(`| ${cells.map(() => "---").join(" | ")} |`);
    }
  }
  return lines.join("\n");
}
