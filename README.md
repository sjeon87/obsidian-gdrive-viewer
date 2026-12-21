# Google Drive Document Viewer for Obsidian

**English** | [한국어](README.ko.md)

<a href="https://www.buymeacoffee.com/lungo" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="41" width="174"></a>

Open and view **Google Docs** (Word), **Google Sheets** (Excel), **Google Slides** (PowerPoint), and uploaded Microsoft Office files (`.docx`, `.xlsx`, `.pptx`, `.csv`, `.pdf`) directly inside Obsidian — on **both Desktop and Mobile (iOS & Android)**.

👉 **[Install from Obsidian Community Plugins](https://community.obsidian.md/plugins/gdrive-viewer)**

## Why Native Rendering for Mobile?

Obsidian Mobile runs inside iOS `WKWebView` / Android WebView, where Google blocks account login inside `<iframe>` embeds and isolates third-party cookies.  
This plugin solves that by combining:

1. **Native In-Obsidian Renderers (Desktop & Mobile)** powered by Google Drive API (for private & public files) and direct export endpoints (for public/link-shared files):
   - **Google Docs & `.docx`**: Unzips exported HTML + embedded images as inline data URLs, sanitizes HTML safely, supports **Obsidian Theme (Dark/Light)** vs **Original White Paper** toggle, font scaling, and **Copy as Markdown**.
   - **Google Sheets, `.xlsx` & `.csv`**: Pure-TypeScript spreadsheet engine with multi-sheet tabs (honors `#gid=...`), live row filter/search, Excel-style formula bar, merged cells, frozen headers, formatted dates/numbers, row batching for smooth mobile scrolling, and **Copy as Markdown Table**.
   - **Google Slides & `.pptx`**: Uses Obsidian's built-in `loadPdfJs()` for pixel-perfect Google Slides decks (plus a native `.pptx` slide renderer) with **Single Slide Deck** mode (swipe left/right on mobile, arrow keys on desktop) and **Continuous Scroll** mode, zoom controls, and speaker notes/outline drawer.
2. **Optional Embed (`iframe`) & PDF Modes**: Switch any open document between `Native`, `PDF`, and `Embed` right from the toolbar.

## Ways to Open Documents

1. **Vault Shortcut Files (`.gdoc`, `.gsheet`, `.gslides`)**  
   Click `.gdoc`, `.gsheet`, or `.gslides` files directly in File Explorer or link them via `[[Quarterly Plan.gsheet]]`. Supports Google Drive for Desktop JSON format as well as plain URL / `.url` shortcuts.
2. **Inline Markdown Embeds (`gdrive` code block)**  
   ````markdown
   ```gdrive
   https://docs.google.com/spreadsheets/d/YOUR_FILE_ID/edit#gid=0
   ```
   ````
   With optional parameters:
   ````markdown
   ```gdrive
   url: https://docs.google.com/document/d/YOUR_FILE_ID/edit
   mode: auto
   height: 560
   title: Product Spec
   sheet: Summary
   ```
   ````
3. **Clickable Links in Notes**  
   Clicking any Google Docs, Sheets, Slides, or Drive link in Reading View opens it directly in an Obsidian tab (hold `Shift` + click to open in your external browser, or toggle in settings). Right-click a URL in the editor for the context menu option.
4. **Google Drive Browser & Commands**  
   - **Browse Google Drive documents**: Search and filter your Drive Docs, Sheets, Slides, Office, and PDF files; open in tab, insert `gdrive` embed, insert Markdown link, save a `.gdoc`/`.gsheet`/`.gslides` shortcut, or select one or multiple files to convert directly to Markdown notes.
   - **Open Google Drive URL in tab**
   - **Create Google Drive shortcut file (.gdoc / .gsheet / .gslides)**
   - **Convert active Google Drive document to Markdown note**
   - **Convert Google Drive URL to Markdown note**
   - **Refresh active Google Drive document**

## Convert to Markdown Notes

Convert any **opened** or **selected** Google Drive file (Google Docs, Sheets, Slides, `.docx`, `.xlsx`, `.csv`, `.pptx`, `.pdf`) into a native Obsidian Markdown note (`.md`):

- **Opened files**: Click the **Convert to Markdown note** button in the viewer toolbar (works in tabs and inline ```` ```gdrive ```` embeds), use the tab's `...` menu, or run the **Convert active Google Drive document to Markdown note** command.
- **Selected files in Drive Browser**: Click the **Convert to Markdown note** icon on any file row, or check multiple files and click **Convert to Markdown (N)** for batch conversion.
- **Selected `.gdoc` / `.gsheet` / `.gslides` files in File Explorer**: Right-click a single shortcut file or multi-select several shortcut files and choose **Convert to Markdown note**.
- **Links & URLs**: Right-click any Google Drive URL in the editor or Reading View, or paste a URL via **Convert Google Drive URL to Markdown note**.

Conversion features:
- Preserves headings, bold/italic/strikethrough/inline code, nested & ordered lists, GFM tables, and unwrapped hyperlinks.
- Exports multi-sheet spreadsheets as Markdown tables and presentations (Google Slides & `.pptx`) slide-by-slide with speaker notes callouts.
- Extracts text page-by-page from PDFs using Obsidian's built-in PDF.js.
- Optionally adds YAML frontmatter (`title`, `source`, `gdrive_id`, `gdrive_type`, `author`, `modified`, `converted`) and saves embedded images to your vault attachment folder (configurable under **Settings → Google Drive Document Viewer → Markdown conversion**).

## Viewing Private Documents (Desktop & Mobile OAuth Setup)

Public ("Anyone with the link") and Published-to-web documents work **immediately without signing in**.

To view **private** Google Drive documents on Desktop and Mobile:

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create/select a project.
2. Go to **APIs & Services → Library** and enable **Google Drive API**.
3. Configure **Google Auth Platform (OAuth consent screen)** as **External** and add your Google email under **Test users**.
4. Create an **OAuth 2.0 Client ID**:
   - Choose **Desktop app** (recommended — works out of the box on Desktop via automatic local loopback AND on Mobile via URL copy-paste or synced plugin tokens).
   - Paste the **Client ID** and **Client Secret** into **Settings → Google Drive Document Viewer**.
5. Click **Sign in with Google**:
   - **Desktop**: Completes automatically via local `127.0.0.1` loopback.
   - **Mobile (easiest)**: If you sync `.obsidian/plugins/gdrive-viewer/data.json` between Desktop and Mobile (Obsidian Sync, iCloud, Git, Syncthing, etc.), signing in once on Desktop automatically authenticates Mobile!
   - **Mobile standalone (zero server)**: Tap **Sign in with Google**, approve in Safari/Chrome, copy the redirected `http://127.0.0.1:18539/callback?code=...` address bar URL, and paste it into **Complete Sign-in** in settings.
   - **Mobile standalone (1-tap return)**: Optionally host [`oauth-bridge/index.html`](./oauth-bridge/index.html) (e.g., on GitHub Pages) with a Web OAuth client and set its URL in **Custom OAuth Redirect URI** so Safari/Chrome redirects straight back to `obsidian://gdrive-viewer-oauth`.

## Installation

### From Obsidian Community Plugins (Recommended)

1. Open **Settings → Community plugins** in Obsidian and click **Browse**.
2. Search for **Google Drive Document Viewer** (or open [the plugin directory page](https://community.obsidian.md/plugins/gdrive-viewer)).
3. Click **Install**, then **Enable**.

### Via BRAT

1. Install and enable the [BRAT](https://github.com/TfTHacker/obsidian42-brat) plugin in Obsidian.
2. Open BRAT settings → **Add Beta plugin**.
3. Enter `sjeon87/obsidian-gdrive-viewer` and click **Add Plugin**.
4. Enable **Google Drive Document Viewer** in **Settings → Community plugins**.

### Manual Installation

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/sjeon87/obsidian-gdrive-viewer/releases/latest) (or build with `npm install && npm run build`).
2. Copy all three files into `<your-vault>/.obsidian/plugins/gdrive-viewer/`.
3. Reload Obsidian and enable **Google Drive Document Viewer** in **Settings → Community plugins**.

## Development & Tests

```bash
npm test         # Run unit tests (URL/shortcut parser, XML, XLSX/CSV, DOCX, PPTX, HTML sanitizer, PKCE, cache)
npm run typecheck
npm run build
```

## License

MIT
