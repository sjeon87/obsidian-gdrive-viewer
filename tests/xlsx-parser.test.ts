import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import {
  colLettersToIndex,
  formatExcelSerialDate,
  indexToColLetters,
  parseCsv,
  parseXlsx,
  sheetToMarkdownTable,
} from "../src/parsers/xlsx-parser.ts";

function buildTestXlsx(): Uint8Array {
  const files: Record<string, Uint8Array> = {
    "xl/workbook.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
                xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets>
          <sheet name="Summary" sheetId="0" r:id="rId1"/>
          <sheet name="Details" sheetId="999" r:id="rId2"/>
        </sheets>
      </workbook>`),
    "xl/_rels/workbook.xml.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
      </Relationships>`),
    "xl/sharedStrings.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <si><t>Report Title</t></si>
        <si><t>Item</t></si>
        <si><t>Amount</t></si>
        <si><t>Date</t></si>
        <si><t>Cloud</t></si>
        <si><t>Docs Link</t></si>
      </sst>`),
    "xl/styles.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <numFmts count="1">
          <numFmt numFmtId="164" formatCode="$#,##0.00"/>
        </numFmts>
        <fonts count="2">
          <font/>
          <font><b/></font>
        </fonts>
        <fills count="1"><fill><patternFill patternType="none"/></fill></fills>
        <cellXfs count="4">
          <xf numFmtId="0" fontId="0" fillId="0"/>
          <xf numFmtId="0" fontId="1" fillId="0"/>
          <xf numFmtId="164" fontId="0" fillId="0"/>
          <xf numFmtId="14" fontId="0" fillId="0"/>
        </cellXfs>
      </styleSheet>`),
    "xl/worksheets/sheet1.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
                 xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheetViews>
          <sheetView tabSelected="1" workbookViewId="0">
            <pane ySplit="2" state="frozen"/>
          </sheetView>
        </sheetViews>
        <sheetData>
          <row r="1">
            <c r="A1" t="s" s="1"><v>0</v></c>
          </row>
          <row r="2">
            <c r="A2" t="s" s="1"><v>1</v></c>
            <c r="B2" t="s" s="1"><v>2</v></c>
            <c r="C2" t="s" s="1"><v>3</v></c>
          </row>
          <row r="3">
            <c r="A3" t="s"><v>4</v></c>
            <c r="B3" s="2"><f>1000+250.5</f><v>1250.5</v></c>
            <c r="C3" s="3"><v>45658</v></c>
          </row>
          <row r="4">
            <c r="A4" t="s"><v>5</v></c>
            <c r="B4" t="b"><v>1</v></c>
            <c r="C4" t="inlineStr"><is><t>매출 완료</t></is></c>
          </row>
        </sheetData>
        <mergeCells count="1">
          <mergeCell ref="A1:C1"/>
        </mergeCells>
        <hyperlinks>
          <hyperlink ref="A4" r:id="rIdHl1"/>
        </hyperlinks>
      </worksheet>`),
    "xl/worksheets/_rels/sheet1.xml.rels": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rIdHl1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://obsidian.md" TargetMode="External"/>
      </Relationships>`),
    "xl/worksheets/sheet2.xml": strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1"><c r="A1" t="inlineStr"><is><t>Second Sheet</t></is></c></row>
        </sheetData>
      </worksheet>`),
  };
  return zipSync(files);
}

describe("XLSX & CSV parser", () => {
  it("converts Excel column labels bijectively", () => {
    assert.equal(colLettersToIndex("A"), 0);
    assert.equal(colLettersToIndex("Z"), 25);
    assert.equal(colLettersToIndex("AA"), 26);
    assert.equal(indexToColLetters(0), "A");
    assert.equal(indexToColLetters(25), "Z");
    assert.equal(indexToColLetters(26), "AA");
  });

  it("formats Excel serial dates accurately", () => {
    // 45658 = 2025-01-01 in Excel 1900 date system
    assert.equal(formatExcelSerialDate(45658, false, "yyyy-mm-dd"), "2025-01-01");
  });

  it("parses multi-sheet .xlsx with merges, formulas, styles, dates, and hyperlinks", () => {
    const wb = parseXlsx(buildTestXlsx(), "Budget.xlsx");
    assert.equal(wb.title, "Budget.xlsx");
    assert.equal(wb.sheets.length, 2);

    const s1 = wb.sheets[0];
    assert.equal(s1.name, "Summary");
    assert.equal(s1.sheetId, "0");
    assert.equal(s1.frozenRows, 2);

    // Merged title A1:C1
    assert.equal(s1.rows[0][0].value, "Report Title");
    assert.equal(s1.rows[0][0].colSpan, 3);
    assert.equal(s1.rows[0][0].bold, true);
    assert.equal(s1.rows[0][1].mergedHidden, true);
    assert.equal(s1.rows[0][2].mergedHidden, true);

    // Formula + currency format + Excel date
    assert.equal(s1.rows[2][0].value, "Cloud");
    assert.equal(s1.rows[2][1].formula, "1000+250.5");
    assert.equal(s1.rows[2][1].value, "$1,250.50");
    assert.equal(s1.rows[2][2].value, "2025-01-01");

    // Hyperlink + boolean + Korean inlineStr
    assert.equal(s1.rows[3][0].hyperlink, "https://obsidian.md");
    assert.equal(s1.rows[3][1].value, "TRUE");
    assert.equal(s1.rows[3][2].value, "매출 완료");

    // Second sheet + gid
    const s2 = wb.sheets[1];
    assert.equal(s2.name, "Details");
    assert.equal(s2.sheetId, "999");
    assert.equal(s2.rows[0][0].value, "Second Sheet");
  });

  it("parses RFC 4180 CSV and converts sheet to Markdown table", () => {
    const csv = '\uFEFFName,Notes,Price\r\n"Kim, Min","Line ""A""",1500\r\nLee,OK,2000\r\n';
    const wb = parseCsv(csv, "items.csv");
    assert.equal(wb.sheets.length, 1);
    assert.equal(wb.sheets[0].rows.length, 3);
    assert.equal(wb.sheets[0].rows[1][0].value, "Kim, Min");
    assert.equal(wb.sheets[0].rows[1][1].value, 'Line "A"');

    const md = sheetToMarkdownTable(wb.sheets[0]);
    assert.ok(md.includes("| Name | Notes | Price |"));
    assert.ok(md.includes("| --- | --- | --- |"));
    assert.ok(md.includes("| Kim, Min |"));
  });
});
