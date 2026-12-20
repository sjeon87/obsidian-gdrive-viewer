import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import {
  htmlToMarkdown,
  inlineGoogleDocsStyles,
  sanitizeDocumentHtml,
  scopeGoogleDocsCss,
  unwrapGoogleRedirectUrl,
} from "../src/utils/html-sanitizer.ts";
import { parseGoogleDocZip } from "../src/parsers/gdoc-zip-parser.ts";

describe("HTML sanitizer & Google Docs ZIP parser", () => {
  it("strips scripts, event handlers, javascript: URLs, and SVG data URLs while keeping safe content", () => {
    const dirty = `
      <div>
        <script>alert("xss")</script>
        <iframe src="https://evil.test"></iframe>
        <p onclick="steal()" style="color:red; position:fixed; background:url(javascript:alert(1))">Safe <strong>Text</strong></p>
        <a href="javascript:alert(1)">Bad Link</a>
        <a href="https://www.google.com/url?q=https%3A%2F%2Fobsidian.md%2Fhelp&sa=D">Obsidian</a>
        <a href="#section-1">Jump</a>
        <img src="data:image/svg+xml;base64,PHN2Zz4=" onerror="alert(1)" />
        <img src="data:image/png;base64,iVBORw0KGgo=" alt="OK" />
      </div>
    `;

    const clean = sanitizeDocumentHtml(dirty);
    assert.ok(!clean.includes("<script"));
    assert.ok(!clean.includes("<iframe"));
    assert.ok(!clean.includes("onclick"));
    assert.ok(!clean.includes("onerror"));
    assert.ok(!clean.includes("javascript:"));
    assert.ok(!clean.includes("position:fixed"));
    assert.ok(!clean.includes("data:image/svg+xml"));

    assert.ok(clean.includes("<strong>Text</strong>"));
    assert.ok(clean.includes('href="https://obsidian.md/help"'));
    assert.ok(clean.includes('rel="noopener noreferrer"'));
    assert.ok(clean.includes('<a href="#section-1">Jump</a>'));
    assert.ok(clean.includes('src="data:image/png;base64,iVBORw0KGgo="'));
  });

  it("unwraps Google redirector URLs", () => {
    assert.equal(
      unwrapGoogleRedirectUrl(
        "https://www.google.com/url?q=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1&sa=D",
      ),
      "https://example.com/a?b=1",
    );
    assert.equal(
      unwrapGoogleRedirectUrl("https://example.com/direct"),
      "https://example.com/direct",
    );
  });

  it("scopes Google Docs CSS strictly inside the target container", () => {
    const css = `
      @import url("https://evil.example/x.css");
      body { background: #fff; position: fixed; }
      .c1, p.title { color: #333; font-weight: 700; }
    `;
    const scoped = scopeGoogleDocsCss(css, ".gdrive-doc-paper");
    assert.ok(!scoped.includes("@import"));
    assert.ok(!scoped.includes("position:fixed"));
    assert.ok(scoped.includes(".gdrive-doc-paper{background:#fff}"));
    assert.ok(scoped.includes(".gdrive-doc-paper .c1, .gdrive-doc-paper p.title{"));
  });

  it("unpacks Google Docs ZIP export and inlines images as base64 data URLs", () => {
    const zipBytes = zipSync({
      "MyDoc.html": strToU8(
        `<html><head><title>기획 문서</title><style>.c0{font-weight:bold}</style></head><body><p class="c0">본문</p><img src="images/image1.png"/></body></html>`,
      ),
      "images/image1.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    });

    const parsed = parseGoogleDocZip(zipBytes);
    assert.equal(parsed.title, "기획 문서");
    assert.equal(parsed.sourceFormat, "gdoc-zip");
    assert.ok(parsed.bodyHtml.includes("data:image/png;base64,"));
    assert.ok(parsed.stylesCss.includes(".c0{font-weight:bold}"));
  });

  it("inlines sanitized Google Docs class CSS without creating <style> tags", () => {
    const html = '<p class="c0"><span class="c1" style="font-size:14pt">Hello</span></p>';
    const css = `
      .c0 { text-align: center; position: fixed; }
      span.c1 { font-weight: 700; color: #1a73e8; }
    `;
    const inlined = inlineGoogleDocsStyles(html, css);
    assert.ok(inlined.includes('style="text-align:center"'));
    assert.ok(!inlined.includes("position:fixed"));
    assert.ok(inlined.includes("font-weight:700"));
    assert.ok(inlined.includes("color:#1a73e8"));
    assert.ok(inlined.includes("font-size:14pt"));

    const themeStripped = inlineGoogleDocsStyles(html, css, { stripColors: true });
    assert.ok(themeStripped.includes("font-weight:700"));
    assert.ok(!themeStripped.includes("color:#1a73e8"));
  });

  it("converts document HTML to readable Markdown", () => {
    const md = htmlToMarkdown(
      `<h1>Title</h1><p>Hello <strong>World</strong> <a href="https://obsidian.md">Site</a></p><ul><li>One</li><li>Two</li></ul>`,
    );
    assert.ok(md.includes("# Title"));
    assert.ok(md.includes("Hello **World** [Site](https://obsidian.md)"));
    assert.ok(md.includes("- One"));
    assert.ok(md.includes("- Two"));
  });
});
