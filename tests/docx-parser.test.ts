import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { parseDocx } from "../src/parsers/docx-parser.ts";

function buildTestDocx(): Uint8Array {
  // Minimal 1x1 PNG bytes
  const pngBytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52,
  ]);

  return zipSync({
    "word/styles.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:style w:type="paragraph" w:styleId="Heading1">
          <w:name w:val="제목 1"/>
          <w:pPr><w:outlineLvl w:val="0"/></w:pPr>
        </w:style>
      </w:styles>`),
    "word/numbering.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:abstractNum w:abstractNumId="1">
          <w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl>
        </w:abstractNum>
        <w:num w:numId="10"><w:abstractNumId w:val="1"/></w:num>
      </w:numbering>`),
    "word/_rels/document.xml.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rIdLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/docs" TargetMode="External"/>
        <Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.png"/>
      </Relationships>`),
    "word/media/logo.png": pngBytes,
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <w:body>
          <w:p>
            <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
            <w:r><w:t>프로젝트 보고서 &lt;script&gt;</w:t></w:r>
          </w:p>
          <w:p>
            <w:r><w:rPr><w:b/><w:color w:val="1A73E8"/></w:rPr><w:t>중요 내용</w:t></w:r>
            <w:hyperlink r:id="rIdLink">
              <w:r><w:t>참고 링크</w:t></w:r>
            </w:hyperlink>
          </w:p>
          <w:p>
            <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="10"/></w:numPr></w:pPr>
            <w:r><w:t>첫 번째 항목</w:t></w:r>
          </w:p>
          <w:p>
            <w:r><w:drawing><a:blip r:embed="rIdImg"/></w:drawing></w:r>
          </w:p>
          <w:tbl>
            <w:tr>
              <w:trPr><w:tblHeader/></w:trPr>
              <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Header</w:t></w:r></w:p></w:tc>
            </w:tr>
            <w:tr>
              <w:tc><w:p><w:r><w:t>Cell A</w:t></w:r></w:p></w:tc>
              <w:tc><w:p><w:r><w:t>Cell B</w:t></w:r></w:p></w:tc>
            </w:tr>
          </w:tbl>
        </w:body>
      </w:document>`),
  });
}

describe("DOCX parser", () => {
  it("renders headings, styled runs, lists, links, tables, images, and escapes HTML", () => {
    const doc = parseDocx(buildTestDocx(), "Report.docx");
    assert.equal(doc.kind, "html-doc");
    assert.equal(doc.sourceFormat, "docx");
    assert.equal(doc.title, "Report.docx");

    assert.ok(doc.bodyHtml.includes("<h1>프로젝트 보고서 &lt;script&gt;</h1>"));
    assert.ok(doc.bodyHtml.includes("<strong>중요 내용</strong>"));
    assert.ok(doc.bodyHtml.includes("color:#1A73E8"));
    assert.ok(doc.bodyHtml.includes('href="https://example.com/docs"'));
    assert.ok(doc.bodyHtml.includes("<ol>\n<li>첫 번째 항목</li>\n</ol>"));
    assert.ok(doc.bodyHtml.includes("data:image/png;base64,"));
    assert.ok(doc.bodyHtml.includes('<th colspan="2"><p>Header</p></th>'));
    assert.ok(doc.bodyHtml.includes("<td><p>Cell B</p></td>"));
  });
});
