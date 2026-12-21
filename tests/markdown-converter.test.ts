import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import type {
  LoadedDocumentResult,
  ParsedPptxDeck,
  ParsedWorkbook,
} from "../src/types.ts";
import { parseGoogleDocZip } from "../src/parsers/gdoc-zip-parser.ts";
import { parseDocx } from "../src/parsers/docx-parser.ts";
import {
  base64ToUint8Array,
  buildNoteFrontmatter,
  convertHtmlToMarkdown,
  convertLoadedDocumentToMarkdown,
  pdfPagesToMarkdown,
  pdfTextItemsToMarkdown,
  pptxDeckToMarkdown,
  sanitizeNoteFileName,
  stripDocumentExtension,
  workbookToMarkdown,
} from "../src/utils/markdown-converter.ts";

describe("Markdown converter — filenames & frontmatter", () => {
  it("strips known document extensions without stripping version dots", () => {
    assert.equal(stripDocumentExtension("Quarterly Plan.docx"), "Quarterly Plan");
    assert.equal(stripDocumentExtension("Budget 2026.xlsx"), "Budget 2026");
    assert.equal(stripDocumentExtension("Roadmap.gdoc"), "Roadmap");
    assert.equal(stripDocumentExtension("Deck.pptx"), "Deck");
    assert.equal(stripDocumentExtension("Report.PDF"), "Report");
    assert.equal(stripDocumentExtension("2026.12.21 Meeting Notes"), "2026.12.21 Meeting Notes");
  });

  it("sanitizes unsafe filename characters", () => {
    assert.equal(
      sanitizeNoteFileName('Q1: Plan / Review "Final" [v2].docx'),
      "Q1 Plan Review Final v2",
    );
  });

  it("builds valid YAML frontmatter with escaped characters", () => {
    const fm = buildNoteFrontmatter({
      title: 'Project: "Alpha" \\ Notes',
      parsedUrl: {
        fileId: "1AbCdEfGhIjKlMnOpQrStUvWxYz",
        kind: "document",
        isPublished: false,
        originalUrl: "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit",
      },
      resolvedKind: "document",
      metadata: {
        id: "1AbCdEfGhIjKlMnOpQrStUvWxYz",
        name: 'Project: "Alpha" \\ Notes',
        mimeType: "application/vnd.google-apps.document",
        modifiedTime: "2026-12-20T10:30:00.000Z",
        owners: [{ displayName: "Jane Doe", emailAddress: "jane@example.com" }],
      },
      convertedDate: "2026-12-21",
    });

    assert.ok(fm.startsWith("---\n"));
    assert.ok(fm.endsWith("\n---"));
    assert.ok(fm.includes('title: "Project: \\"Alpha\\" \\\\ Notes"'));
    assert.ok(fm.includes('source: "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit"'));
    assert.ok(fm.includes('gdrive_id: "1AbCdEfGhIjKlMnOpQrStUvWxYz"'));
    assert.ok(fm.includes("gdrive_type: document"));
    assert.ok(fm.includes('author: "Jane Doe"'));
    assert.ok(fm.includes('modified: "2026-12-20T10:30:00.000Z"'));
    assert.ok(fm.includes("converted: 2026-12-21"));
  });
});

describe("Markdown converter — Google Docs HTML & DOCX", () => {
  it("preserves Google Docs CSS bold/italic/strike/code, nested lst-kix lists, links, tables, and extracts images", () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const zipBytes = zipSync({
      "Spec.html": strToU8(`<!DOCTYPE html>
<html>
<head>
  <title>Product Spec</title>
  <style>
    .c-bold { font-weight: 700; }
    .c-italic { font-style: italic; }
    .c-strike { text-decoration: line-through; }
    .c-mono { font-family: "Roboto Mono"; }
  </style>
</head>
<body>
  <p class="title"><span>Product Spec</span></p>
  <p><span>Hello </span><span class="c-bold">bold</span><span class="c-bold"> text</span>, <span class="c-italic">italic </span>and <span class="c-strike">old</span> <span class="c-mono">const x = 1</span>.</p>
  <p><a href="https://www.google.com/url?q=https%3A%2F%2Fobsidian.md&sa=D">Obsidian</a></p>
  <ol class="lst-kix_abc-0 start" start="1">
    <li class="li-bullet-0"><span>Step one</span></li>
    <li class="li-bullet-0"><span>Step two</span></li>
  </ol>
  <ul class="lst-kix_abc-1 start">
    <li class="li-bullet-1"><span>Sub bullet</span></li>
  </ul>
  <ol class="lst-kix_abc-0">
    <li class="li-bullet-0"><span>Step three</span></li>
  </ol>
  <table>
    <tr><th>Name</th><th>Value</th></tr>
    <tr><td>Alpha</td><td>100 | high</td></tr>
  </table>
  <p><img src="images/diagram.png" alt="Architecture" /></p>
</body>
</html>`),
      "images/diagram.png": pngBytes,
    });

    const parsedDoc = parseGoogleDocZip(zipBytes, "Product Spec");
    const { markdown, assets } = convertHtmlToMarkdown(parsedDoc.bodyHtml, {
      stylesCss: parsedDoc.stylesCss,
      extractImages: true,
    });

    assert.ok(markdown.includes("# Product Spec"));
    assert.ok(markdown.includes("Hello **bold text**, *italic* and ~~old~~ `const x = 1`."));
    assert.ok(markdown.includes("[Obsidian](https://obsidian.md)"));
    assert.ok(markdown.includes("1. Step one\n2. Step two\n  - Sub bullet\n3. Step three"));
    assert.ok(markdown.includes("| Name | Value |\n| --- | --- |\n| Alpha | 100 \\| high |"));
    assert.ok(markdown.includes("{{GDRIVE_IMAGE_0}}"));

    assert.equal(assets.length, 1);
    assert.equal(assets[0].mimeType, "image/png");
    assert.equal(assets[0].extension, "png");
    assert.equal(assets[0].alt, "Architecture");
    assert.deepEqual(Array.from(assets[0].bytes), Array.from(pngBytes));
  });

  it("omits data URL images when extractImages is false while keeping external image links", () => {
    const html = `
      <p><img src="data:image/png;base64,iVBORw0KGgo=" alt="Inline" /></p>
      <p><img src="https://example.com/photo.jpg" alt="Photo" /></p>
    `;
    const { markdown, assets } = convertHtmlToMarkdown(html, {
      extractImages: false,
    });
    assert.equal(assets.length, 0);
    assert.ok(!markdown.includes("data:image"));
    assert.ok(markdown.includes("![Photo](https://example.com/photo.jpg)"));
  });

  it("renders blockquotes, code blocks, 1x1 callout tables, and colspan tables cleanly", () => {
    const html = `
      <blockquote><p>Quoted wisdom</p></blockquote>
      <pre><code>const a = 1;\nconst b = 2;</code></pre>
      <table><tr><td><p>Callout line 1</p><p>Callout line 2</p></td></tr></table>
      <table>
        <tr><th colspan="2">Merged Header</th></tr>
        <tr><td>Left</td><td>Right</td></tr>
      </table>
    `;
    const { markdown } = convertHtmlToMarkdown(html);
    assert.ok(markdown.includes("> Quoted wisdom"));
    assert.ok(markdown.includes("```\nconst a = 1;\nconst b = 2;\n```"));
    assert.ok(markdown.includes("> Callout line 1\n>\n> Callout line 2"));
    assert.ok(markdown.includes("| Merged Header |  |\n| --- | --- |\n| Left | Right |"));
  });

  it("converts parsed .docx content with nested lists and images", () => {
    const imgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const docxZip = zipSync({
      "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Word Heading</w:t></w:r></w:p>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>
      <w:r><w:t>Top bullet</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr>
      <w:r><w:t>Indented bullet</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:drawing><a:blip r:embed="rId1"/></w:drawing></w:r>
    </w:p>
  </w:body>
</w:document>`),
      "word/_rels/document.xml.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/pic1.jpg"/>
</Relationships>`),
      "word/media/pic1.jpg": imgBytes,
    });

    const parsed = parseDocx(docxZip, "Demo.docx");
    const { markdown, assets } = convertHtmlToMarkdown(parsed.bodyHtml, {
      extractImages: true,
    });

    assert.ok(markdown.includes("# Word Heading"));
    assert.ok(markdown.includes("- Top bullet\n  - Indented bullet"));
    assert.ok(markdown.includes("{{GDRIVE_IMAGE_0}}"));
    assert.equal(assets.length, 1);
    assert.equal(assets[0].extension, "jpg");
    assert.deepEqual(Array.from(assets[0].bytes), Array.from(imgBytes));
  });
});

describe("Markdown converter — Spreadsheets, Presentations, and PDFs", () => {
  it("converts multi-sheet workbook with hyperlinks, alignment, empty trimming, and truncation notice", () => {
    const workbook: ParsedWorkbook = {
      kind: "spreadsheet",
      title: "Metrics.xlsx",
      sourceFormat: "xlsx",
      sheets: [
        {
          name: "Summary",
          sheetId: "1",
          colCount: 4,
          colWidths: [100, 100, 100, 100],
          frozenRows: 1,
          frozenCols: 0,
          rows: [
            [{ value: "Item" }, { value: "Amount" }, { value: "Link" }, { value: "" }],
            [
              { value: "Alpha" },
              { value: "1,200", isNumeric: true },
              { value: "Docs", hyperlink: "https://obsidian.md" },
              { value: "" },
            ],
            [
              { value: "Beta" },
              { value: "3,400", isNumeric: true },
              { value: "Line1\nLine2" },
              { value: "" },
            ],
            [{ value: "" }, { value: "" }, { value: "" }, { value: "" }],
          ],
        },
        {
          name: "Details",
          sheetId: "2",
          colCount: 1,
          colWidths: [100],
          frozenRows: 1,
          frozenCols: 0,
          rows: [
            [{ value: "Row" }],
            [{ value: "1" }],
            [{ value: "2" }],
            [{ value: "3" }],
          ],
        },
      ],
    };

    const md = workbookToMarkdown(workbook, { maxRowsPerSheet: 2 });
    assert.ok(md.includes("## Summary"));
    assert.ok(md.includes("| Item | Amount | Link |"));
    assert.ok(md.includes("| --- | ---: | --- |"));
    assert.ok(md.includes("| Alpha | 1,200 | [Docs](https://obsidian.md) |"));
    // Row 2 truncated by maxRowsPerSheet=2
    assert.ok(md.includes("> *Showing 2 of 3 rows.*"));
    assert.ok(md.includes("## Details"));
    assert.ok(md.includes("> *Showing 2 of 4 rows.*"));
  });

  it("converts PPTX slide deck with deduplicated titles, bullets, tables, images, and speaker notes", () => {
    const sampleB64 = "iVBORw0KGgo=";
    const deck: ParsedPptxDeck = {
      kind: "pptx-deck",
      title: "Kickoff.pptx",
      slideWidthEmu: 12192000,
      slideHeightEmu: 6858000,
      slides: [
        {
          index: 1,
          title: "Welcome",
          elements: [
            {
              type: "text",
              paragraphs: [
                {
                  text: "Welcome",
                  level: 0,
                  isBullet: false,
                  runs: [{ text: "Welcome", bold: true }],
                },
              ],
            },
            {
              type: "text",
              paragraphs: [
                {
                  text: "Key goal",
                  level: 0,
                  isBullet: true,
                  runs: [{ text: "Key ", bold: true }, { text: "goal" }],
                },
                {
                  text: "Detail",
                  level: 1,
                  isBullet: true,
                  runs: [{ text: "Detail", italic: true }],
                },
              ],
            },
            {
              type: "image",
              imageDataUrl: `data:image/png;base64,${sampleB64}`,
              imageAlt: "Logo",
            },
          ],
          notes: "Greet the audience\nIntroduce agenda",
        },
        {
          index: 2,
          title: "Timeline",
          elements: [
            {
              type: "table",
              tableRows: [
                ["Phase", "Date"],
                ["Launch", "Q2"],
              ],
            },
          ],
        },
      ],
    };

    const { markdown, assets } = pptxDeckToMarkdown(deck, { extractImages: true });
    assert.ok(markdown.includes("## Slide 1: Welcome"));
    // Title should not be duplicated as standalone paragraph right under heading
    assert.equal(markdown.match(/Welcome/g)?.length, 1);
    assert.ok(markdown.includes("- **Key** goal\n  - *Detail*"));
    assert.ok(markdown.includes("{{GDRIVE_IMAGE_0}}"));
    assert.ok(markdown.includes("> [!note] Speaker notes\n> Greet the audience\n> Introduce agenda"));
    assert.ok(markdown.includes("---\n\n## Slide 2: Timeline"));
    assert.ok(markdown.includes("| Phase | Date |\n| --- | --- |\n| Launch | Q2 |"));

    assert.equal(assets.length, 1);
    assert.equal(assets[0].alt, "Logo");
    assert.deepEqual(
      Array.from(assets[0].bytes),
      Array.from(base64ToUint8Array(sampleB64)),
    );
  });

  it("reconstructs lines and paragraphs from PDF.js text items and handles empty PDFs", () => {
    const pageText = pdfTextItemsToMarkdown([
      { str: "Hello", transform: [12, 0, 0, 12, 10, 700], width: 30, height: 12 },
      { str: "World", transform: [12, 0, 0, 12, 48, 700], width: 32, height: 12, hasEOL: true },
      { str: "Second line", transform: [12, 0, 0, 12, 10, 686], width: 60, height: 12, hasEOL: true },
      { str: "New paragraph", transform: [12, 0, 0, 12, 10, 650], width: 80, height: 12, hasEOL: true },
    ]);

    assert.equal(pageText, "Hello World\nSecond line\n\nNew paragraph");

    const multiPage = pdfPagesToMarkdown([pageText, "Page two content"]);
    assert.ok(multiPage.includes("## Page 1\n\nHello World\nSecond line\n\nNew paragraph"));
    assert.ok(multiPage.includes("## Page 2\n\nPage two content"));

    const scanned = pdfPagesToMarkdown(["", ""], {
      sourceUrl: "https://drive.google.com/file/d/abc123456789/view",
    });
    assert.ok(scanned.includes("No selectable text was found in this PDF."));
    assert.ok(scanned.includes("https://drive.google.com/file/d/abc123456789/view"));
  });

  it("produces full note with frontmatter and avoids duplicate top H1", () => {
    const loaded: LoadedDocumentResult = {
      parsedUrl: {
        fileId: "1AbCdEfGhIjKlMnOpQrStUvWxYz",
        kind: "document",
        isPublished: false,
        originalUrl: "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit",
      },
      resolvedKind: "document",
      metadata: {
        id: "1AbCdEfGhIjKlMnOpQrStUvWxYz",
        name: "Meeting Notes.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
      payload: {
        kind: "html-doc",
        title: "Meeting Notes.docx",
        bodyHtml: "<h1>Meeting Notes</h1><p>Action items below.</p>",
        stylesCss: "",
        sourceFormat: "docx",
      },
      fetchedAt: Date.now(),
      authenticated: true,
    };

    const output = convertLoadedDocumentToMarkdown(loaded, {
      includeFrontmatter: true,
      extractImages: true,
      convertedDate: "2026-12-21",
    });

    assert.equal(output.title, "Meeting Notes");
    assert.ok(output.markdown.startsWith("---\n"));
    assert.equal(output.markdown.match(/^# Meeting Notes$/gm)?.length, 1);
    assert.ok(output.markdown.includes("Action items below."));
  });
});
