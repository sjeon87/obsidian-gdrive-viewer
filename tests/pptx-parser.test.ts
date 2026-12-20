import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { parsePptx } from "../src/parsers/pptx-parser.ts";

function buildTestPptx(): Uint8Array {
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  return zipSync({
    "ppt/presentation.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
                      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:sldIdLst>
          <p:sldId id="256" r:id="rIdSlide1"/>
        </p:sldIdLst>
        <p:sldSz cx="12192000" cy="6858000"/>
      </p:presentation>`),
    "ppt/_rels/presentation.xml.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rIdSlide1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
      </Relationships>`),
    "ppt/slides/_rels/slide1.xml.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rIdPic" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/chart.png"/>
        <Relationship Id="rIdNotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
      </Relationships>`),
    "ppt/media/chart.png": pngBytes,
    "ppt/notesSlides/notesSlide1.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
               xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld><p:spTree>
          <p:sp>
            <p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:p><a:r><a:t>발표자 노트입니다.</a:t></a:r></a:p></p:txBody>
          </p:sp>
        </p:spTree></p:cSld>
      </p:notes>`),
    "ppt/slides/slide1.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
             xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
             xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:cSld>
          <p:bg><p:bgPr><a:solidFill><a:srgbClr val="F4F6FA"/></a:solidFill></p:bgPr></p:bg>
          <p:spTree>
            <p:sp>
              <p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
              <p:txBody>
                <a:p><a:r><a:rPr b="1" sz="3600"/><a:t>Q4 전략 발표</a:t></a:r></a:p>
              </p:txBody>
            </p:sp>
            <p:pic>
              <p:nvPicPr><p:cNvPr id="3" name="Chart" descr="Revenue Chart"/></p:nvPicPr>
              <p:blipFill><a:blip r:embed="rIdPic"/></p:blipFill>
              <p:spPr/>
            </p:pic>
            <p:graphicFrame>
              <a:graphic><a:graphicData><a:tbl>
                <a:tr><a:tc><a:txBody><a:p><a:r><a:t>Metric</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
                <a:tr><a:tc><a:txBody><a:p><a:r><a:t>120%</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
              </a:tbl></a:graphicData></a:graphic>
            </p:graphicFrame>
          </p:spTree>
        </p:cSld>
      </p:sld>`),
  });
}

describe("PPTX parser", () => {
  it("parses slide dimensions, title, background, images, tables, and speaker notes", () => {
    const deck = parsePptx(buildTestPptx(), "Strategy.pptx");
    assert.equal(deck.kind, "pptx-deck");
    assert.equal(deck.title, "Strategy.pptx");
    assert.equal(deck.slideWidthEmu, 12192000);
    assert.equal(deck.slideHeightEmu, 6858000);
    assert.equal(deck.slides.length, 1);

    const s1 = deck.slides[0];
    assert.equal(s1.title, "Q4 전략 발표");
    assert.equal(s1.backgroundColor, "#F4F6FA");
    assert.equal(s1.notes, "발표자 노트입니다.");
    assert.equal(s1.elements.length, 3);
    assert.equal(s1.elements[0].type, "text");
    assert.equal(s1.elements[0].paragraphs?.[0].runs[0].bold, true);
    assert.equal(s1.elements[1].type, "image");
    assert.ok(s1.elements[1].imageDataUrl?.startsWith("data:image/png;base64,"));
    assert.equal(s1.elements[2].type, "table");
    assert.deepEqual(s1.elements[2].tableRows, [["Metric"], ["120%"]]);
  });
});
