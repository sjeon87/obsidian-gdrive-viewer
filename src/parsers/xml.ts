/**
 * Zero-dependency pure TypeScript XML parser for OOXML (.xlsx, .docx, .pptx).
 * Works identically in Node.js tests, Electron, iOS WKWebView, and Android WebView.
 */

export interface XmlNode {
  /** Full tag name including namespace prefix (e.g. "w:p", "a:t", "row"). */
  name: string;
  /** Local tag name without namespace prefix (e.g. "p", "t", "row"). */
  localName: string;
  /** Attributes map keyed by both full name and local name for convenient lookup. */
  attrs: Record<string, string>;
  /** Direct child elements and text nodes in document order. */
  children: Array<XmlNode | string>;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00A0",
};

export function decodeXmlEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[entity] ?? full;
  });
}

function getLocalName(name: string): string {
  const idx = name.indexOf(":");
  return idx >= 0 ? name.slice(idx + 1) : name;
}

function parseAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(attrSource)) !== null) {
    const rawName = match[1];
    const value = decodeXmlEntities(match[2] ?? match[3] ?? "");
    attrs[rawName] = value;
    const local = getLocalName(rawName);
    if (!(local in attrs)) {
      attrs[local] = value;
    }
  }
  return attrs;
}

/**
 * Parse an XML document string into a root XmlNode (or null if empty).
 */
export function parseXml(xml: string): XmlNode | null {
  const rootWrapper: XmlNode = {
    name: "__root__",
    localName: "__root__",
    attrs: {},
    children: [],
  };
  const stack: XmlNode[] = [rootWrapper];
  let i = 0;
  const len = xml.length;

  // Strip UTF-8 BOM if present
  if (len > 0 && xml.charCodeAt(0) === 0xfeff) {
    i = 1;
  }

  while (i < len) {
    const lt = xml.indexOf("<", i);
    if (lt === -1) {
      const trailing = xml.slice(i);
      if (trailing.length > 0 && stack.length > 1) {
        stack[stack.length - 1].children.push(decodeXmlEntities(trailing));
      }
      break;
    }

    if (lt > i && stack.length > 1) {
      const textChunk = xml.slice(i, lt);
      stack[stack.length - 1].children.push(decodeXmlEntities(textChunk));
    }

    // Comment: <!-- ... -->
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    // CDATA: <![CDATA[ ... ]]>
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      const cdata = end === -1 ? xml.slice(lt + 9) : xml.slice(lt + 9, end);
      if (stack.length > 1) {
        stack[stack.length - 1].children.push(cdata);
      }
      i = end === -1 ? len : end + 3;
      continue;
    }

    // Processing instruction or XML declaration: <? ... ?>
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }

    // DOCTYPE or other declaration: <! ... >
    if (xml.startsWith("<!", lt)) {
      const end = xml.indexOf(">", lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // Find end of tag, respecting quoted attribute values
    let gt = lt + 1;
    let inQuote: string | null = null;
    while (gt < len) {
      const ch = xml[gt];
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

    const tagContent = xml.slice(lt + 1, gt).trim();
    i = gt + 1;

    if (!tagContent) continue;

    // Closing tag: </name>
    if (tagContent.startsWith("/")) {
      const closeName = tagContent.slice(1).trim();
      for (let s = stack.length - 1; s >= 1; s--) {
        if (stack[s].name === closeName || stack[s].localName === getLocalName(closeName)) {
          stack.length = s;
          break;
        }
      }
      continue;
    }

    // Self-closing tag: <name ... />
    const selfClosing = tagContent.endsWith("/");
    const cleanContent = selfClosing ? tagContent.slice(0, -1).trim() : tagContent;

    const spaceIdx = cleanContent.search(/[\s\r\n\t]/);
    const tagName = spaceIdx === -1 ? cleanContent : cleanContent.slice(0, spaceIdx);
    const attrPart = spaceIdx === -1 ? "" : cleanContent.slice(spaceIdx + 1);

    const node: XmlNode = {
      name: tagName,
      localName: getLocalName(tagName),
      attrs: attrPart ? parseAttributes(attrPart) : {},
      children: [],
    };

    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  for (const child of rootWrapper.children) {
    if (typeof child !== "string") {
      return child;
    }
  }
  return null;
}

/** Return direct child elements matching localName (or all element children if omitted). */
export function childElements(node: XmlNode, localName?: string): XmlNode[] {
  const result: XmlNode[] = [];
  for (const child of node.children) {
    if (typeof child === "string") continue;
    if (!localName || child.localName === localName || child.name === localName) {
      result.push(child);
    }
  }
  return result;
}

/** Return the first direct child element matching localName. */
export function firstChild(node: XmlNode, localName: string): XmlNode | undefined {
  for (const child of node.children) {
    if (typeof child === "string") continue;
    if (child.localName === localName || child.name === localName) {
      return child;
    }
  }
  return undefined;
}

/** Recursively collect all descendant elements matching localName. */
export function findAll(node: XmlNode, localName: string, out: XmlNode[] = []): XmlNode[] {
  for (const child of node.children) {
    if (typeof child === "string") continue;
    if (child.localName === localName || child.name === localName) {
      out.push(child);
    }
    findAll(child, localName, out);
  }
  return out;
}

/** Recursively extract concatenated text content of a node. */
export function textContent(node: XmlNode): string {
  let out = "";
  for (const child of node.children) {
    if (typeof child === "string") {
      out += child;
    } else {
      out += textContent(child);
    }
  }
  return out;
}

/** Parse OOXML .rels XML into a map of Id -> { target, type, targetMode }. */
export interface OoxmlRel {
  id: string;
  target: string;
  type: string;
  targetMode?: string;
}

export function parseRelationships(xml: string): Map<string, OoxmlRel> {
  const map = new Map<string, OoxmlRel>();
  const root = parseXml(xml);
  if (!root) return map;
  for (const rel of childElements(root, "Relationship")) {
    const id = rel.attrs.Id ?? "";
    const target = rel.attrs.Target ?? "";
    const type = rel.attrs.Type ?? "";
    const targetMode = rel.attrs.TargetMode;
    if (id) {
      map.set(id, { id, target, type, targetMode });
    }
  }
  return map;
}

/** Resolve a relative OOXML path against a base directory (e.g. "word/" + "../media/img.png"). */
export function resolveZipPath(baseDir: string, target: string): string {
  if (target.startsWith("/")) {
    return target.replace(/^\/+/, "");
  }
  const parts = (baseDir ? baseDir.replace(/\/+$/, "").split("/") : []).concat(
    target.split("/"),
  );
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join("/");
}

/** Convert Uint8Array to base64 string without using Node Buffer (mobile safe). */
export function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/** Guess raster image MIME type from file extension. */
export function imageMimeFromPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".bmp")) return "image/bmp";
  return "application/octet-stream";
}
