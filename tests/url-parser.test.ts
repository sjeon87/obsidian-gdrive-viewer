import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildBrowserUrl,
  buildEmbedUrl,
  parseGDriveCodeBlock,
  parseGDriveShortcutFile,
  parseGoogleDriveUrl,
  serializeGDriveShortcut,
} from "../src/utils/url-parser.ts";

describe("parseGoogleDriveUrl", () => {
  it("parses standard Google Docs, Sheets, and Slides URLs", () => {
    const doc = parseGoogleDriveUrl(
      "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit?usp=sharing",
    );
    assert.ok(doc);
    assert.equal(doc.kind, "document");
    assert.equal(doc.fileId, "1AbCdEfGhIjKlMnOpQrStUvWxYz");
    assert.equal(doc.isPublished, false);

    const sheet = parseGoogleDriveUrl(
      "https://docs.google.com/spreadsheets/u/1/d/1SheetId_1234567890/edit?gid=98765#gid=98765",
    );
    assert.ok(sheet);
    assert.equal(sheet.kind, "spreadsheet");
    assert.equal(sheet.fileId, "1SheetId_1234567890");
    assert.equal(sheet.gid, "98765");

    const slides = parseGoogleDriveUrl(
      "https://docs.google.com/presentation/d/1SlideId_abcdef1234/edit#slide=id.p4",
    );
    assert.ok(slides);
    assert.equal(slides.kind, "presentation");
    assert.equal(slides.fileId, "1SlideId_abcdef1234");
    assert.equal(slides.slideId, "id.p4");
  });

  it("parses Workspace domain URLs and resource keys", () => {
    const res = parseGoogleDriveUrl(
      "https://docs.google.com/a/example.com/document/d/1WorkspaceDocId999/edit?resourcekey=0-AbC123",
    );
    assert.ok(res);
    assert.equal(res.kind, "document");
    assert.equal(res.fileId, "1WorkspaceDocId999");
    assert.equal(res.resourceKey, "0-AbC123");
  });

  it("parses published-to-web (/d/e/2PACX-...) URLs", () => {
    const pub = parseGoogleDriveUrl(
      "https://docs.google.com/spreadsheets/d/e/2PACX-1vTestPublishedId12345/pubhtml?gid=42&single=true",
    );
    assert.ok(pub);
    assert.equal(pub.isPublished, true);
    assert.equal(pub.kind, "spreadsheet");
    assert.equal(pub.fileId, "2PACX-1vTestPublishedId12345");
    assert.equal(pub.gid, "42");
  });

  it("parses generic Drive file, open, and uc URLs", () => {
    const fileUrl = parseGoogleDriveUrl(
      "https://drive.google.com/file/d/1DriveFileId_55555/view?usp=drive_link&resourcekey=0-XYZ",
    );
    assert.ok(fileUrl);
    assert.equal(fileUrl.kind, "unknown");
    assert.equal(fileUrl.fileId, "1DriveFileId_55555");
    assert.equal(fileUrl.resourceKey, "0-XYZ");

    const openUrl = parseGoogleDriveUrl(
      "https://drive.google.com/open?id=1OpenId_abcdef1234",
      "document",
    );
    assert.ok(openUrl);
    assert.equal(openUrl.kind, "document");
    assert.equal(openUrl.fileId, "1OpenId_abcdef1234");

    const ucUrl = parseGoogleDriveUrl(
      "https://drive.google.com/uc?id=1UcDownloadId_9999&export=download",
    );
    assert.ok(ucUrl);
    assert.equal(ucUrl.fileId, "1UcDownloadId_9999");
  });

  it("rejects non-Google or invalid URLs", () => {
    assert.equal(parseGoogleDriveUrl("https://example.com/document/d/123456789012"), null);
    assert.equal(parseGoogleDriveUrl("https://drive.google.com/drive/my-drive"), null);
    assert.equal(parseGoogleDriveUrl("not-a-url"), null);
  });
});

describe("parseGDriveShortcutFile & serializeGDriveShortcut", () => {
  it("parses Google Drive Desktop JSON .gdoc/.gsheet/.gslides files", () => {
    const json = JSON.stringify({
      url: "https://docs.google.com/open?id=1ShortcutDocId12345",
      doc_id: "1ShortcutDocId12345",
      email: "user@example.com",
      resource_key: "0-Key123",
    });
    const parsed = parseGDriveShortcutFile(json, "gsheet");
    assert.ok(parsed);
    assert.equal(parsed.fileId, "1ShortcutDocId12345");
    assert.equal(parsed.kind, "spreadsheet");
    assert.equal(parsed.email, "user@example.com");
    assert.equal(parsed.resourceKey, "0-Key123");

    const serialized = serializeGDriveShortcut(parsed);
    const reparsed = parseGDriveShortcutFile(serialized, "gsheet");
    assert.ok(reparsed);
    assert.equal(reparsed.fileId, parsed.fileId);
    assert.equal(reparsed.kind, "spreadsheet");
    assert.equal(reparsed.resourceKey, "0-Key123");
  });

  it("parses doc_id-only JSON, INI .url, and plain URL shortcut files", () => {
    const idOnly = parseGDriveShortcutFile('{"doc_id":"1OnlyDocId987654"}', "gslides");
    assert.ok(idOnly);
    assert.equal(idOnly.kind, "presentation");
    assert.equal(idOnly.fileId, "1OnlyDocId987654");

    const ini = parseGDriveShortcutFile(
      "[InternetShortcut]\nURL=https://docs.google.com/document/d/1IniDocId_123456/edit\n",
    );
    assert.ok(ini);
    assert.equal(ini.kind, "document");
    assert.equal(ini.fileId, "1IniDocId_123456");

    const plain = parseGDriveShortcutFile(
      "https://docs.google.com/spreadsheets/d/1PlainSheetId_7777/edit#gid=10",
    );
    assert.ok(plain);
    assert.equal(plain.kind, "spreadsheet");
    assert.equal(plain.gid, "10");
  });
});

describe("buildBrowserUrl & buildEmbedUrl & parseGDriveCodeBlock", () => {
  it("builds clean browser and embed URLs", () => {
    const parsed = parseGoogleDriveUrl(
      "https://docs.google.com/spreadsheets/d/1MySheet_1234567/edit#gid=55",
    )!;
    assert.equal(
      buildBrowserUrl(parsed),
      "https://docs.google.com/spreadsheets/d/1MySheet_1234567/edit#gid=55",
    );
    assert.equal(
      buildEmbedUrl(parsed),
      "https://docs.google.com/spreadsheets/d/1MySheet_1234567/preview?gid=55",
    );

    const pubDoc = parseGoogleDriveUrl(
      "https://docs.google.com/document/d/e/2PACX-1vPubDoc123456/pub",
    )!;
    assert.equal(
      buildEmbedUrl(pubDoc),
      "https://docs.google.com/document/d/e/2PACX-1vPubDoc123456/pub?embedded=true",
    );
  });

  it("parses single-line and YAML-like ```gdrive code blocks", () => {
    const bare = parseGDriveCodeBlock(
      "https://docs.google.com/document/d/1BareDocId12345/edit",
    );
    assert.deepEqual(bare, {
      url: "https://docs.google.com/document/d/1BareDocId12345/edit",
    });

    const structured = parseGDriveCodeBlock(`
      # Quarterly sheet
      url: https://docs.google.com/spreadsheets/d/1StructSheet123/edit
      mode: native
      height: 620px
      title: "Q4 Budget"
      sheet: Summary
    `);
    assert.deepEqual(structured, {
      url: "https://docs.google.com/spreadsheets/d/1StructSheet123/edit",
      mode: "native",
      height: 620,
      title: "Q4 Budget",
      sheet: "Summary",
    });
  });
});
