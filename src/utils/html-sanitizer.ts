/**
 * Security-focused HTML sanitizer, Google redirect unwrapper, CSS scoper,
 * and lightweight HTML -> Markdown converter for Google Docs / Word previews.
 * Pure TypeScript so it runs identically in Node.js tests, Desktop, and Mobile.
 */

const BLOCKED_TAGS_WITH_BODY = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "applet",
  "noscript",
  "svg",
  "math",
  "form",
  "textarea",
  "select",
  "button",
  "head",
  "title",
]);

const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "hr",
  "div",
  "span",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "del",
  "ins",
  "sub",
  "sup",
  "code",
  "pre",
  "blockquote",
  "ul",
  "ol",
  "li",
  "a",
  "img",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "colgroup",
  "col",
  "caption",
  "figure",
  "figcaption",
  "mark",
]);

const ALLOWED_ATTRS = new Set([
  "class",
  "id",
  "style",
  "href",
  "src",
  "alt",
  "title",
  "colspan",
  "rowspan",
  "width",
  "height",
  "align",
  "valign",
  "start",
  "target",
  "rel",
]);

const SAFE_DATA_IMAGE_RE =
  /^data:image\/(png|jpeg|jpg|gif|webp|bmp);base64,[a-zA-Z0-9+/=\s]+$/i;

/**
 * Unwrap Google's export redirector URLs (`https://www.google.com/url?q=REAL_URL&...`).
 */
export function unwrapGoogleRedirectUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const u = new URL(trimmed);
    if (
      (u.hostname === "www.google.com" || u.hostname === "google.com") &&
      u.pathname === "/url"
    ) {
      const target = u.searchParams.get("q") ?? u.searchParams.get("url");
      if (target && /^https?:|^mailto:/i.test(target)) {
        return target;
      }
    }
  } catch {
    // not an absolute URL
  }
  return trimmed;
}

function stripControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) {
      out += input[i];
    }
  }
  return out;
}

export function isSafeHref(rawHref: string): boolean {
  const cleaned = stripControlChars(rawHref.trim());
  if (!cleaned) return false;
  if (cleaned.startsWith("#")) return true;
  return /^(https?:|mailto:)/i.test(cleaned);
}

export function isSafeImgSrc(rawSrc: string): boolean {
  const cleaned = stripControlChars(rawSrc.trim());
  if (!cleaned) return false;
  if (/^https?:/i.test(cleaned)) return true;
  return SAFE_DATA_IMAGE_RE.test(cleaned);
}

/**
 * Strip unsafe CSS expressions/urls/positioning from inline style attributes.
 */
export function sanitizeInlineStyle(
  rawStyle: string,
  options: { stripColors?: boolean } = {},
): string {
  const parts = rawStyle.split(";");
  const safeParts: string[] = [];

  for (const part of parts) {
    const colon = part.indexOf(":");
    if (colon <= 0) continue;
    const prop = part.slice(0, colon).trim().toLowerCase();
    const val = part.slice(colon + 1).trim();
    if (!prop || !val) continue;

    // Block dangerous CSS properties and functions
    if (
      prop === "behavior" ||
      prop === "-moz-binding" ||
      prop === "position" ||
      prop === "z-index" ||
      prop === "content"
    ) {
      continue;
    }
    if (
      options.stripColors &&
      (prop === "color" || prop === "background" || prop === "background-color")
    ) {
      continue;
    }
    if (/expression\s*\(|javascript:|vbscript:|url\s*\(/i.test(val)) {
      continue;
    }
    safeParts.push(`${prop}:${val}`);
  }

  return safeParts.join(";");
}

function escapeAttrValue(val: string): string {
  return val
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function decodeMinimalEntities(val: string): string {
  return val
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

/**
 * Sanitize untrusted HTML string (from Google Docs export or .docx) to safe HTML.
 */
export function sanitizeDocumentHtml(
  rawHtml: string,
  options: { stripColors?: boolean } = {},
): string {
  let html = rawHtml;

  // 1. Strip HTML comments
  html = html.replace(/<!--[\s\S]*?-->/g, "");

  // 2. Strip blocked tags together with their contents
  for (const tag of BLOCKED_TAGS_WITH_BODY) {
    const pairedRe = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi");
    html = html.replace(pairedRe, "");
    const selfRe = new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi");
    html = html.replace(selfRe, "");
  }

  // 3. Process remaining tags and filter attributes strictly
  html = html.replace(
    /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)(\s[^>]*?)?(\/?)>/g,
    (_full, slash: string, rawTag: string, rawAttrs: string | undefined, selfClose: string) => {
      const tag = rawTag.toLowerCase();
      if (!ALLOWED_TAGS.has(tag)) {
        return "";
      }
      if (slash === "/") {
        return `</${tag}>`;
      }

      const attrsOut: string[] = [];
      let isExternalHref = false;
      if (rawAttrs) {
        const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
        let m: RegExpExecArray | null;
        while ((m = attrRe.exec(rawAttrs)) !== null) {
          const attrName = m[1].toLowerCase();
          if (attrName.startsWith("on")) continue;
          if (!ALLOWED_ATTRS.has(attrName)) continue;

          const rawVal = decodeMinimalEntities(m[2] ?? m[3] ?? m[4] ?? "");

          if (attrName === "href") {
            const unwrapped = unwrapGoogleRedirectUrl(rawVal);
            if (!isSafeHref(unwrapped)) continue;
            isExternalHref = !unwrapped.startsWith("#");
            attrsOut.push(`href="${escapeAttrValue(unwrapped)}"`);
            continue;
          }

          if (attrName === "src") {
            if (!isSafeImgSrc(rawVal)) continue;
            attrsOut.push(`src="${escapeAttrValue(rawVal)}"`);
            continue;
          }

          if (attrName === "style") {
            const cleanStyle = sanitizeInlineStyle(rawVal, options);
            if (cleanStyle) {
              attrsOut.push(`style="${escapeAttrValue(cleanStyle)}"`);
            }
            continue;
          }

          if (attrName === "target" || attrName === "rel") {
            // Re-applied cleanly for links below
            continue;
          }

          attrsOut.push(`${attrName}="${escapeAttrValue(rawVal)}"`);
        }
      }

      if (tag === "a" && isExternalHref) {
        attrsOut.push('target="_blank"', 'rel="noopener noreferrer"');
      }

      const attrStr = attrsOut.length > 0 ? " " + attrsOut.join(" ") : "";
      const closeSlash = selfClose === "/" || tag === "br" || tag === "hr" || tag === "img" ? " /" : "";
      return `<${tag}${attrStr}${closeSlash}>`;
    },
  );

  return html;
}

/**
 * Inline sanitized Google Docs class-based CSS rules directly onto matching elements'
 * `style` attributes so document styling works without creating any `<style>` element.
 */
export function inlineGoogleDocsStyles(
  sanitizedHtml: string,
  rawCss: string,
  options: { stripColors?: boolean } = {},
): string {
  if (!rawCss.trim()) return sanitizedHtml;

  const cleanedCss = rawCss
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/@(import|charset|namespace)\b[^;]*;/gi, "")
    .replace(/@(font-face|page)\b[^{]*\{[^}]*\}/gi, "");

  const classRules = new Map<string, string>();
  const ruleRe = /([^{}@]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;

  while ((match = ruleRe.exec(cleanedCss)) !== null) {
    const selectorGroup = match[1].trim();
    const safeDecls = sanitizeInlineStyle(match[2].trim(), options);
    if (!selectorGroup || !safeDecls) continue;

    for (const rawSel of selectorGroup.split(",")) {
      const sel = rawSel.trim();
      // Match simple class selectors like ".c0" or "span.c0" or "td.c5"
      const clsMatch = sel.match(/^(?:[a-zA-Z0-9]+)?\.([a-zA-Z_-][a-zA-Z0-9_-]*)$/);
      if (!clsMatch) continue;
      const clsName = clsMatch[1];
      const existing = classRules.get(clsName);
      classRules.set(clsName, existing ? `${existing};${safeDecls}` : safeDecls);
    }
  }

  if (classRules.size === 0) return sanitizedHtml;

  return sanitizedHtml.replace(
    /<([a-zA-Z][a-zA-Z0-9-]*)(\s[^>]*?)(\/?)>/g,
    (full, tag: string, rawAttrs: string, selfClose: string) => {
      const classMatch = rawAttrs.match(/\bclass="([^"]*)"/i);
      if (!classMatch) return full;

      const mergedDecls: string[] = [];
      for (const cls of classMatch[1].split(/\s+/)) {
        const decl = classRules.get(cls);
        if (decl) mergedDecls.push(decl);
      }
      if (mergedDecls.length === 0) return full;

      const styleMatch = rawAttrs.match(/\bstyle="([^"]*)"/i);
      if (styleMatch) {
        const combined = sanitizeInlineStyle(
          `${mergedDecls.join(";")};${styleMatch[1]}`,
          options,
        );
        const updatedAttrs = rawAttrs.replace(
          /\bstyle="[^"]*"/i,
          `style="${escapeAttrValue(combined)}"`,
        );
        return `<${tag}${updatedAttrs}${selfClose}>`;
      }

      const combined = sanitizeInlineStyle(mergedDecls.join(";"), options);
      return `<${tag}${rawAttrs} style="${escapeAttrValue(combined)}"${selfClose}>`;
    },
  );
}

/**
 * Scope Google Docs exported CSS so every selector is strictly confined inside `scopeSelector`
 * and dangerous directives (@import, expression, url(), position:fixed) are stripped.
 */
export function scopeGoogleDocsCss(rawCss: string, scopeSelector: string): string {
  if (!rawCss.trim()) return "";

  // Strip comments, @import, @charset, @font-face, @page
  let css = rawCss
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/@(import|charset|namespace)\b[^;]*;/gi, "")
    .replace(/@(font-face|page)\b[^{]*\{[^}]*\}/gi, "");

  const scopedRules: string[] = [];
  const ruleRe = /([^{}@]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;

  while ((match = ruleRe.exec(css)) !== null) {
    const rawSelectorGroup = match[1].trim();
    const rawBody = match[2].trim();
    if (!rawSelectorGroup || !rawBody) continue;

    // Sanitize declarations
    const safeDecls: string[] = [];
    for (const decl of rawBody.split(";")) {
      const colon = decl.indexOf(":");
      if (colon <= 0) continue;
      const prop = decl.slice(0, colon).trim().toLowerCase();
      const val = decl.slice(colon + 1).trim();
      if (!prop || !val) continue;
      if (
        prop === "behavior" ||
        prop === "-moz-binding" ||
        prop === "position" ||
        prop === "z-index" ||
        prop === "max-width" && rawSelectorGroup.includes("body")
      ) {
        continue;
      }
      if (/expression\s*\(|javascript:|vbscript:|url\s*\(/i.test(val)) {
        continue;
      }
      safeDecls.push(`${prop}:${val}`);
    }
    if (safeDecls.length === 0) continue;

    const selectors = rawSelectorGroup
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((sel) => {
        if (/^(html|body|:root)$/i.test(sel)) {
          return scopeSelector;
        }
        if (/^(html|body)\s+/i.test(sel)) {
          return `${scopeSelector} ${sel.replace(/^(html|body)\s+/i, "")}`;
        }
        return `${scopeSelector} ${sel}`;
      });

    if (selectors.length > 0) {
      scopedRules.push(`${selectors.join(", ")}{${safeDecls.join(";")}}`);
    }
  }

  return scopedRules.join("\n");
}

/**
 * HTML to Markdown conversion for one-click "Copy as Markdown".
 * Uses the rich AST-based converter when available (supporting Google Docs CSS, lists, tables).
 */
export function htmlToMarkdown(
  html: string,
  options: { stylesCss?: string } = {},
): string {
  const sanitized = sanitizeDocumentHtml(html, { stripColors: true });
  let md = options.stylesCss?.trim()
    ? inlineGoogleDocsStyles(sanitized, options.stylesCss, { stripColors: true })
    : sanitized;

  // Headings
  for (let level = 1; level <= 6; level++) {
    const hashes = "#".repeat(level);
    const re = new RegExp(`<h${level}\\b[^>]*>([\\s\\S]*?)<\\/h${level}>`, "gi");
    md = md.replace(re, (_m, inner: string) => `\n\n${hashes} ${stripTags(inner).trim()}\n\n`);
  }

  // Links
  md = md.replace(
    /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
    (_m, href: string, text: string) => `[${stripTags(text).trim() || href}](${href})`,
  );

  // Bold / Italic / Code
  md = md.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, "**$1**");
  md = md.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, "*$1*");
  md = md.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, "`$1`");

  // List items
  md = md.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner: string) => `\n- ${stripTags(inner).trim()}`);

  // Line breaks & paragraphs
  md = md.replace(/<br\s*\/?>/gi, "\n");
  md = md.replace(/<\/(?:p|div|tr|blockquote|ul|ol)>/gi, "\n\n");
  md = md.replace(/<\/(?:td|th)>/gi, " | ");

  md = stripTags(md);
  md = decodeMinimalEntities(md).replace(/&nbsp;/g, " ");
  return md.replace(/\n{3,}/g, "\n\n").trim();
}

function stripTags(input: string): string {
  return input.replace(/<[^>]+>/g, "");
}
