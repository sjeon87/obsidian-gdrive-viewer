import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  childElements,
  decodeXmlEntities,
  findAll,
  firstChild,
  parseRelationships,
  parseXml,
  resolveZipPath,
  textContent,
} from "../src/parsers/xml.ts";

describe("Pure-TS XML parser", () => {
  it("parses namespaces, entities, CDATA, comments, and self-closing elements", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <!-- comment to ignore -->
      <w:document xmlns:w="http://example.com/w" xmlns:r="http://example.com/r">
        <w:body>
          <w:p>
            <w:r>
              <w:t>Hello &amp; &#xAC00;&#45208; <![CDATA[<raw>]]></w:t>
            </w:r>
            <w:br/>
          </w:p>
        </w:body>
      </w:document>`;

    const root = parseXml(xml);
    assert.ok(root);
    assert.equal(root.localName, "document");
    const body = firstChild(root, "body");
    assert.ok(body);
    const tNodes = findAll(body, "t");
    assert.equal(tNodes.length, 1);
    assert.equal(textContent(tNodes[0]), "Hello & 가나 <raw>");
    const brs = findAll(body, "br");
    assert.equal(brs.length, 1);
  });

  it("parses OOXML relationships and resolves relative ZIP paths", () => {
    const relsXml = `<?xml version="1.0"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://example/sheet" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Type="http://example/img" Target="../media/image1.png"/>
      </Relationships>`;
    const rels = parseRelationships(relsXml);
    assert.equal(rels.size, 2);
    assert.equal(rels.get("rId1")?.target, "worksheets/sheet1.xml");
    assert.equal(resolveZipPath("xl/", "worksheets/sheet1.xml"), "xl/worksheets/sheet1.xml");
    assert.equal(resolveZipPath("ppt/slides/", "../media/image1.png"), "ppt/media/image1.png");
    assert.equal(resolveZipPath("word/", "/word/media/pic.jpg"), "word/media/pic.jpg");
  });

  it("decodes numeric and named XML entities", () => {
    assert.equal(decodeXmlEntities("&lt;a&gt; &quot;hi&quot; &#65; &#x42;"), '<a> "hi" A B');
    const root = parseXml(`<root><a x="1"/><b x="2"/><a x="3"/></root>`)!;
    assert.equal(childElements(root, "a").length, 2);
  });
});
