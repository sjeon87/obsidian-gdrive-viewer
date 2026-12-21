export type GoogleDocKind =
  | "document"
  | "spreadsheet"
  | "presentation"
  | "pdf"
  | "unknown";

export type ViewerRenderMode = "auto" | "native" | "pdf" | "embed";

export type DocsThemeMode = "theme" | "paper";

export type SlidesLayoutMode = "deck" | "scroll";

export interface ParsedGoogleDriveUrl {
  /** Google Drive file ID (or published 2PACX-... ID when isPublished is true). */
  fileId: string;
  /** Document kind inferred from URL or shortcut extension. */
  kind: GoogleDocKind;
  /** True for "Publish to the web" URLs (/d/e/2PACX-...). */
  isPublished: boolean;
  /** Original normalized URL. */
  originalUrl: string;
  /** Optional Google Drive resource key for link-shared legacy files. */
  resourceKey?: string;
  /** Optional spreadsheet sheet gid from URL (#gid= or ?gid=). */
  gid?: string;
  /** Optional slide object id from URL (#slide=id.xxx). */
  slideId?: string;
  /** Optional account email stored inside .gdoc/.gsheet/.gslides files. */
  email?: string;
}

export interface DriveFileMetadata {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  size?: string;
  webViewLink?: string;
  iconLink?: string;
  owners?: Array<{ displayName?: string; emailAddress?: string }>;
}

export interface OAuthTokens {
  accessToken: string;
  refreshToken: string;
  /** Unix timestamp in milliseconds when accessToken expires. */
  expiresAt: number;
  scope?: string;
  email?: string;
}

export interface GDriveViewerSettings {
  /** Google Cloud OAuth 2.0 Client ID (Desktop or Web client). */
  clientId: string;
  /** Google Cloud OAuth 2.0 Client Secret (required for Google Desktop/Web OAuth clients). */
  clientSecret: string;
  /**
   * Optional custom HTTPS redirect URI for mobile OAuth (e.g. a hosted oauth-bridge/index.html
   * that redirects back to obsidian://gdrive-viewer-oauth). Leave empty to use loopback/manual paste.
   */
  customRedirectUri: string;
  /** Stored OAuth tokens (synced with vault data if vault sync includes plugin data). */
  tokens: OAuthTokens | null;
  /** Preferred rendering strategy. */
  defaultRenderMode: ViewerRenderMode;
  /** Default Google Docs / Word theme mode. */
  docsThemeMode: DocsThemeMode;
  /** Default Google Slides layout mode. */
  slidesLayoutMode: SlidesLayoutMode;
  /** Intercept clicks on Google Docs/Sheets/Slides/Drive links in Reading View. */
  interceptLinksInNotes: boolean;
  /** Default height (px) for inline ```gdrive code block embeds. */
  defaultEmbedHeight: number;
  /** In-memory cache TTL in minutes (0 disables caching). */
  cacheTtlMinutes: number;
  /** Default folder for newly created .gdoc/.gsheet/.gslides shortcuts (empty = vault root). */
  shortcutFolder: string;
  /** Default folder for converted Markdown notes (empty = shortcut folder or vault root). */
  markdownOutputFolder: string;
  /** Include YAML frontmatter metadata in converted Markdown notes. */
  includeFrontmatter: boolean;
  /** Save embedded images to vault attachments when converting to Markdown. */
  saveImagesToVault: boolean;
  /** Automatically open newly created Markdown note after single-file conversion. */
  openConvertedNote: boolean;
  /** Maximum rows initially rendered per sheet before "Load more" button. */
  sheetRowBatchSize: number;
}

export const DEFAULT_SETTINGS: GDriveViewerSettings = {
  clientId: "",
  clientSecret: "",
  customRedirectUri: "",
  tokens: null,
  defaultRenderMode: "auto",
  docsThemeMode: "theme",
  slidesLayoutMode: "deck",
  interceptLinksInNotes: true,
  defaultEmbedHeight: 540,
  cacheTtlMinutes: 10,
  shortcutFolder: "",
  markdownOutputFolder: "",
  includeFrontmatter: true,
  saveImagesToVault: true,
  openConvertedNote: true,
  sheetRowBatchSize: 500,
};

export interface ParsedDocContent {
  kind: "html-doc";
  title: string;
  bodyHtml: string;
  stylesCss: string;
  sourceFormat: "gdoc-zip" | "gdoc-html" | "docx";
  plainText?: string;
}

export interface SpreadsheetCell {
  /** Formatted display value. */
  value: string;
  /** Raw unformatted numeric/string value if applicable. */
  raw?: string | number | boolean;
  /** Cell formula without leading '=' if present. */
  formula?: string;
  /** Optional hyperlink target. */
  hyperlink?: string;
  /** Merge spans (only set on top-left anchor cell). */
  colSpan?: number;
  rowSpan?: number;
  /** True if covered by another cell's merge span (should be skipped in HTML table). */
  mergedHidden?: boolean;
  /** Optional visual hints. */
  bold?: boolean;
  italic?: boolean;
  align?: "left" | "center" | "right";
  bgColor?: string;
  textColor?: string;
  isNumeric?: boolean;
}

export interface ParsedSheet {
  name: string;
  /** Google Sheets gid / OOXML sheetId string. */
  sheetId: string;
  rows: SpreadsheetCell[][];
  colCount: number;
  colWidths: number[];
  frozenRows: number;
  frozenCols: number;
}

export interface ParsedWorkbook {
  kind: "spreadsheet";
  title: string;
  sheets: ParsedSheet[];
  sourceFormat: "xlsx" | "csv";
}

export interface PptxTextParagraph {
  text: string;
  level: number;
  isBullet: boolean;
  align?: "left" | "center" | "right";
  runs: Array<{
    text: string;
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    fontSizePt?: number;
    color?: string;
  }>;
}

export interface PptxSlideElement {
  type: "text" | "image" | "table";
  /** Percentage bounding box (0..100) relative to slide size, if known. */
  xPct?: number;
  yPct?: number;
  wPct?: number;
  hPct?: number;
  paragraphs?: PptxTextParagraph[];
  imageDataUrl?: string;
  imageAlt?: string;
  tableRows?: string[][];
}

export interface PptxSlide {
  index: number;
  title?: string;
  backgroundColor?: string;
  elements: PptxSlideElement[];
  notes?: string;
}

export interface ParsedPptxDeck {
  kind: "pptx-deck";
  title: string;
  slideWidthEmu: number;
  slideHeightEmu: number;
  slides: PptxSlide[];
}

export interface ParsedPdfContent {
  kind: "pdf";
  title: string;
  bytes: Uint8Array;
  isPresentation: boolean;
  notesText?: string;
}

export type LoadedDocumentPayload =
  | ParsedDocContent
  | ParsedWorkbook
  | ParsedPptxDeck
  | ParsedPdfContent;

export interface LoadedDocumentResult {
  parsedUrl: ParsedGoogleDriveUrl;
  resolvedKind: GoogleDocKind;
  metadata?: DriveFileMetadata;
  payload: LoadedDocumentPayload;
  fetchedAt: number;
  authenticated: boolean;
}

export interface CodeBlockOptions {
  url: string;
  mode?: ViewerRenderMode;
  height?: number;
  title?: string;
  sheet?: string;
}

export const GOOGLE_MIME_TYPES = {
  DOCUMENT: "application/vnd.google-apps.document",
  SPREADSHEET: "application/vnd.google-apps.spreadsheet",
  PRESENTATION: "application/vnd.google-apps.presentation",
  DOCX: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  DOC: "application/msword",
  XLSX: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  XLS: "application/vnd.ms-excel",
  CSV: "text/csv",
  PPTX: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  PPT: "application/vnd.ms-powerpoint",
  PDF: "application/pdf",
} as const;

export const VIEW_TYPE_GDRIVE_FILE = "gdrive-file-viewer";
export const VIEW_TYPE_GDRIVE_URL = "gdrive-url-viewer";
