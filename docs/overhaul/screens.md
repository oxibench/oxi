# Screen inventory (UI/UX pass, 2026-12-22)

Every screen, dialog, menu, panel and state, taken from the code. "Looked at" names what was actually opened with real input and read as a screenshot: browser (Ff, Cr, Wk), sizes (1880 = 1880×975, 1280 = 1280×700, 1024 = 1024×700, 390 = 390×844) and themes (L, D). An empty cell means not looked at.

## Desktop app: how it was looked at

`cargo build -p oxi-ui --features desktop` builds. The native window was not opened or screenshotted (that needs the screen-recording permission); every desktop screen below was looked at in Firefox through the same crate's web renderer (`--features web`), which shares `workbench.rs` and `workbench.css`. Native-only parts (file dialogs, Watch, Reveal, batch output folder, Models) were not exercised.

## Desktop app compared with the web app

- Missing: all six editors, their sample files and autosave, the tool catalogue with search and categories, the AI tools that run in the browser (transcribe, upscale, background and audio separation), install/offline.
- Different: a two-mode Studio/Batch layout with its own type, buttons and copy; theme is a text button.
- Desktop only: native engine speed, folder batch and watch, Apple Vision OCR, local model files, CLI drawer.

## Recommendation: host the web app (`site/`) in the desktop window

Ship `site/` inside a small native window (wry + tao, or Dioxus desktop's webview) and stop growing the separate Studio UI. Keeping two UIs means every editor and every fix is built twice; the Studio UI is already far behind.

- Effort (estimate): about 3 to 5 working days for a first build: serve `site/` (about 120 MB, 112 MB of it engine files) from a custom protocol, turn downloads into a Save dialog, handle file drop and the menu.
- Risks: macOS WKWebView differs from Chrome and Firefox (the video editor's audio export needs a recent Safari); service worker and saved work behave differently on a custom protocol and must be tested; the in-page engine is slower than the native one; Batch, Watch, Apple Vision and local models would be lost until exposed to the page through a native bridge.
- Order: first ship the hosted web app, then add the native bridge for batch, watch and Vision. Keep `crates/oxi-ui` until the bridge exists.

## Fixes for files the UI pass does not own (ordered by importance)

Each CSS rule below was tried by injecting it into the running page in Firefox and looking at the result, unless it says "not tried".

1. **Options show under the run button** (tool pages whose option column is taller than the window: Watermark PDF, Password-protect, Images to PDF, Compress image, Watermark image, Video to GIF, Edit audio tags, Redact and others, at 1024×700). `site/simple.css`, the rule near line 605: replace it with `.sx-wb.is-rail.is-tallrail .sx-wb__act { position: sticky; bottom: 0; z-index: 3; padding: 8px 0 16px; background: var(--bg-canvas); }`.
2. **"Open another file" breaks over three lines on a phone** (home, after a file is in). `site/simple.css`: `@media (max-width: 480px) { .sx-drop.has-file { flex-wrap: wrap; } .sx-drop.has-file .sx-drop__title { flex-basis: 100%; } }`.
3. **HTTP status codes table header reads "COD / E"**. `site/simple.css`: `.sx-wb th { white-space: nowrap; }`.
4. **Chosen option cut off in a drop-down** (the closed control shows only part of the words). Shorten the labels:
   - "Automatic (colour when the image has colour)" → "Automatic" (Image to SVG)
   - "As recorded: M4A or Opus, no quality loss" → "As recorded (no loss)" (Extract audio)
   - "Automatic: MP4 ↔ MOV, WebM ↔ MKV" → "Automatic" (Convert video container; the pairs can go in the hint below)
   - "Component (everything, for one value)" → "One value (component)" (URL encode)
   - "Auto (diagonal in the centre and tiled)" → "Auto" (Watermark image)
   - "Vocals and instrumental: faster (36 MB)" → "Vocals + instrumental (36 MB)" (Split vocals)
   - "Link preview (Open Graph) · 1200 × 630" → "Link preview · 1200 × 630" (Resize image)
   - "Same as input (WAV for M4A, AAC)" → "Same as input" with "M4A and AAC are saved as WAV" as the hint (audio tools)
   - "Text → hex, binary, decimal, Morse…" → "Text → codes" (Hex, binary & Morse)
5. **A damaged file gets no warning on the home card**: a 16-byte `bad.png` gets an empty thumbnail and the full list of conversions. `site/simple.js`: when the thumbnail or header read fails, show the same words the tool page shows ("could not be decoded as an image…"). Not tried.
6. **Compress image keeps two empty "Original" / "Result" boxes under its error message**. Hide the preview section when the run fails. Not tried.
7. **Phone: the home search placeholder is cut** ("compress, pdf to "). `site/simple.js` near line 2939: use "Search 154 tools" on narrow screens. Not tried.
8. **Minor, not tried**: the "Auto / JSON → YAML / YAML → JSON" switch and the Stopwatch and Random picker mode switches wrap to two rows in the 320 px column; the AI category description is cut with "…" on its card; the footer licence links wrap unevenly at 390.

Not certain: in headless Firefox the translucent top bar and phone action bar show the page behind them clearly (words over words). That may be headless Firefox not drawing the blur. Check in a real window; if it shows there, give `.sx-actionbar` and the top bar a solid `var(--bg-canvas)` background.

## Shell (Simple mode)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Home | #/ | simple.js, index.html | Ff 1440 L/D, 390 L/D | phone search placeholder cut (fix 7) | no (lead) |
| Home: hero search and drop zone | #/ | simple.js | Ff 1440 L/D, 390 L/D | none seen | - |
| Home: file card after a drop (one file) | drop a file on #/ | simple.js | Ff 1440 L/D, 390 L/D | title wraps on phone; damaged file gets no warning (fixes 2, 5) | no (lead) |
| Home: file card (several files) | drop several files | simple.js |  |  |  |
| Home: pasted text becomes a file | ⌘V on #/ | simple.js |  |  |  |
| Home: Jump back in / Studio / Popular / Categories | scroll #/ | simple.js | Ff 1440 L/D, 390 L/D | AI category text cut (fix 8) | no (lead) |
| All tools | #/tools | simple.js | Ff 1440 L/D, 390 L/D | none seen | - |
| All tools: filter, chips, Takes select, sort, no match | #/tools | simple.js |  |  |  |
| Category pages (12) | #/c/<id> | simple.js | Ff 1440 L, 390 L/D (PDF) | none seen | - |
| Search results | #/search/<q> | simple.js | Ff 1440 L, 390 L/D | none seen | - |
| Search: no match | #/search/zzzz | simple.js | Ff 1440 L, 390 L/D | none seen | - |
| Recent (empty and filled) | #/recent | simple.js | Ff 1440 L, 390 L/D (empty) | none seen | - |
| Favorites (empty and filled) | #/favorites | simple.js | Ff 1440 L, 390 L/D (empty) | none seen | - |
| Shared inbox | #/shared (Web Share Target) | simple.js, coi-sw.js |  |  |  |
| Unknown route / unknown tool toast | #/nope | simple.js | Ff 1440 L/D, 390 L/D | none seen | - |
| Sidebar (docked) | ≥1200 px | simple.js, simple.css | Ff 1440 L/D | none seen | - |
| Sidebar drawer | below 1200 px: ☰ | simple.js | Ff 390 L/D | none seen | - |
| Top nav (theme, sound, search) | every page | index.html, simple.js | Ff 1440 L/D, 390 L/D | translucent bar shows the page behind it in headless Firefox (not certain) | no (lead) |
| Command palette | ⌘K, /, nav search | shell/palette.js | Ff 1440 L/D, 390 L/D | none seen | - |
| Command palette: no match | ⌘K then gibberish | shell/palette.js |  |  |  |
| Keyboard shortcuts overlay | ? key | simple.js | Ff 1440 L/D, 390 L/D | none seen | - |
| Drop overlay | drag a file over the window | simple.js |  |  |  |
| Toasts (ok/info/warn/err, with action) | Undo actions | simple.js | Ff 1440 L/D, 390 L/D (info, warn) | none seen | - |
| Footer and install offer | bottom of pages | index.html, offline.js | Ff 1440 L, 390 L (footer) | licence links wrap unevenly at 390 (fix 8) | no (lead) |
| Offline state | go offline | offline.js | Ff 1440 L, 390 L | none seen | - |
| Update ready / service worker messages | new deploy | boot.js, offline.js |  |  |  |
| Loading / engine download progress | first engine run | simple.js |  |  |  |
| Error status line (bad file) | drop a corrupt file in a tool | simple.js | Ff 1440 L/D, 390 L/D (Compress image) | empty preview boxes stay (fix 6) | no (lead) |
| Cancel a long run | tool page while working | simple.js |  |  |  |

## Advanced (developer) mode

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Nav, mobile nav menu | For developers, then scroll | index.html, app.js |  |  |  |
| Hero and stats | For developers, then scroll | index.html, app.js | Ff 1440 L | none seen | - |
| Benchmarks | For developers, then scroll | index.html, app.js |  |  |  |
| Showcase tabs and terminal | For developers, then scroll | index.html, app.js |  |  |  |
| Families table | For developers, then scroll | index.html, app.js |  |  |  |
| Format route explorer | For developers, then scroll | index.html, app.js |  |  |  |
| Code tabs (snippets) | For developers, then scroll | index.html, app.js |  |  |  |
| Desktop app preview (interactive mock) | For developers, then scroll | index.html, app.js |  |  |  |
| Apple Vision section | For developers, then scroll | index.html, app.js |  |  |  |
| MCP section | For developers, then scroll | index.html, app.js |  |  |  |
| Security and limits | For developers, then scroll | index.html, app.js |  |  |  |
| Languages section | For developers, then scroll | index.html, app.js |  |  |  |
| Install section | For developers, then scroll | index.html, app.js |  |  |  |
| Footer columns | For developers, then scroll | index.html, app.js |  |  |  |

## Image editor

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Empty state | open the editor | editors/image.js, image-studio.js, image-templates.js |  |  |  |
| Loaded sample | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280 L | none seen | - |
| Tool strip: every tool and its options bar | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280 L (text, select, crop, shapes, brush, gradient, retouch, redact) | none seen | - |
| Inspector: adjustments, filters, effects | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280 L | none seen | - |
| Layers panel (30 layers, long names) | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280 L; Cr check | copies all named the same and cut off; button row wrapped | yes |
| Zoom and pan to both ends | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280 L, 390 L/D; Cr check | scrolling or shrinking the window lost the picture, leaving a blank stage | yes |
| Crop | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280 L | none seen | - |
| Text editing | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280 L | none seen | - |
| Menus (File and more, layer menu) | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280 L | "New image" is both a header button and in the menu (frame.js: for the lead) | no |
| New canvas dialog | open the editor | editors/image.js, image-studio.js, image-templates.js |  |  |  |
| Templates dialog | open the editor | editors/image.js, image-studio.js, image-templates.js |  |  |  |
| Several sizes dialog | open the editor | editors/image.js, image-studio.js, image-templates.js |  |  |  |
| Batch edit dialog | open the editor | editors/image.js, image-studio.js, image-templates.js |  |  |  |
| Export dialog | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280, 390 L; Cr check | "under 500 KB" cut off; "engine" under seven formats meant nothing | yes |
| Keyboard shortcuts / gestures dialog | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280 L | none seen | - |
| Replace / New confirm dialogs | open the editor | editors/image.js, image-studio.js, image-templates.js |  |  |  |
| Phone bottom toolbar and sheet | open the editor | editors/image.js, image-studio.js, image-templates.js |  |  |  |

## Video editor (notes only: owned by someone else)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Empty state | open the editor | editors/video*.js | Ff 1024 L | none seen | - |
| Loaded sample | open the editor | editors/video*.js |  |  |  |
| Timeline | open the editor | editors/video*.js |  |  |  |
| Side tabs | open the editor | editors/video*.js |  |  |  |
| Inspector | open the editor | editors/video*.js |  |  |  |
| Export | open the editor | editors/video*.js |  |  |  |
| Auto captions dialog | open the editor | editors/video*.js |  |  |  |
| Shortcuts dialog | open the editor | editors/video*.js |  |  |  |
| Phone layout | open the editor | editors/video*.js |  |  |  |

## Audio editor

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Empty state | open the editor | editors/audio.js, audio.css |  |  |  |
| Loaded sample | open the editor | editors/audio.js, audio.css | Ff 1880,1280 L; Cr check | none seen | - |
| Timeline zoom/scroll | open the editor | editors/audio.js, audio.css | Ff 1880 L; Cr check | scrolled without end into blank time | yes |
| Track heads (30 tracks, long names) | open the editor | editors/audio.js, audio.css | Ff 1880 L; Cr check | long name pushed mixer faders into the next strip | yes |
| Clip selected inspector | open the editor | editors/audio.js, audio.css | Ff 1880 L; Cr check | fade dots drawn outside the clip | yes |
| Range selection | open the editor | editors/audio.js, audio.css |  |  |  |
| Context menu | open the editor | editors/audio.js, audio.css |  |  |  |
| Quick jobs | open the editor | editors/audio.js, audio.css |  |  |  |
| Mixer | open the editor | editors/audio.js, audio.css | Ff L; Cr check | see track heads | yes |
| History dialog | open the editor | editors/audio.js, audio.css |  |  |  |
| Insert silence dialog | open the editor | editors/audio.js, audio.css |  |  |  |
| Shorten pauses dialog | open the editor | editors/audio.js, audio.css |  |  |  |
| New confirm | open the editor | editors/audio.js, audio.css |  |  |  |
| Export dialog | open the editor | editors/audio.js, audio.css |  |  |  |
| Shortcuts / gestures | open the editor | editors/audio.js, audio.css |  |  |  |
| Spectrogram | open the editor | editors/audio.js, audio.css |  |  |  |
| Recording states | open the editor | editors/audio.js, audio.css |  |  |  |
| Phone layout and sheets | open the editor | editors/audio.js, audio.css | Ff 390 L; Cr check | More menu names cut off; selection readout cut off | yes |

## PDF editor

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Empty state | open the editor | editors/pdf.js, pdf.css |  |  |  |
| Loaded sample | open the editor | editors/pdf.js, pdf.css | Ff 1880,1280 L; Cr check | long file name cut "192 pages" to "192 p…" | yes |
| Page rail / strip (200 pages) | open the editor | editors/pdf.js, pdf.css | Ff 1280 L (192 pages) | none seen | - |
| Zoom and scroll | open the editor | editors/pdf.js, pdf.css | Ff 1280 L | none seen | - |
| Select and multi-select pages | open the editor | editors/pdf.js, pdf.css | Ff 1280 L | none seen | - |
| Insert menu | open the editor | editors/pdf.js, pdf.css | Ff 1880 L | none seen | - |
| Tools: text, draw, highlight, shapes, picture, redact | open the editor | editors/pdf.js, pdf.css |  |  |  |
| Text line editing | open the editor | editors/pdf.js, pdf.css | Ff 1880 L | none seen | - |
| Find | open the editor | editors/pdf.js, pdf.css | Ff 1280 L; Cr check | match count cut off | yes |
| Forms | open the editor | editors/pdf.js, pdf.css |  |  |  |
| Signature dialog | open the editor | editors/pdf.js, pdf.css | Ff 1880 L | none seen | - |
| Crop dialog | open the editor | editors/pdf.js, pdf.css | Ff 1880 L | none seen | - |
| Split dialog | open the editor | editors/pdf.js, pdf.css | Ff 1880 L; Cr check | no space between fields | yes |
| Export dialog | open the editor | editors/pdf.js, pdf.css | Ff 1880 L | none seen | - |
| Password dialog | open the editor | editors/pdf.js, pdf.css |  |  |  |
| New confirm | open the editor | editors/pdf.js, pdf.css |  |  |  |
| Shortcuts / gestures | open the editor | editors/pdf.js, pdf.css |  |  |  |
| Phone layout | open the editor | editors/pdf.js, pdf.css |  |  |  |

## Document editor

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Start screen (empty) | open the editor | editors/doc.js, doc.css |  |  |  |
| Templates | open the editor | editors/doc.js, doc.css |  |  |  |
| Loaded sample | open the editor | editors/doc.js, doc.css | Ff 1280,1024,390 L, 1880 D | none seen | - |
| Toolbar and its overflow | open the editor | editors/doc.js, doc.css | Ff 1280,390 L; Cr check | text colour swatch invisible in dark; a menu name ran to a sentence | yes |
| Style / font / size / colour / spacing / list menus | open the editor | editors/doc.js, doc.css | Ff 1280 L; Cr check | "Hollow dots" broke over two lines | yes |
| Table menu and picker | open the editor | editors/doc.js, doc.css | Ff 1280 L | none seen | - |
| Outline / side panels | open the editor | editors/doc.js, doc.css | Ff 1280 L | none seen | - |
| Find and replace | open the editor | editors/doc.js, doc.css | Ff 1024 L | none seen | - |
| Links bubble and editor | open the editor | editors/doc.js, doc.css | Ff 1280 L | none seen | - |
| Pictures: resize, crop, alt text | open the editor | editors/doc.js, doc.css |  |  |  |
| Notes, header and footer | open the editor | editors/doc.js, doc.css |  |  |  |
| Page setup | open the editor | editors/doc.js, doc.css |  |  |  |
| Word goal | open the editor | editors/doc.js, doc.css | Ff 1280 L; Cr check | progress bar, template focus ring and crop box used a colour that does not exist | yes |
| Tips | open the editor | editors/doc.js, doc.css |  |  |  |
| Export dialog | open the editor | editors/doc.js, doc.css | Ff 1280 L | none seen | - |
| New confirm | open the editor | editors/doc.js, doc.css |  |  |  |
| Shortcuts | open the editor | editors/doc.js, doc.css | Ff 1280 L | none seen | - |
| Phone layout | open the editor | editors/doc.js, doc.css |  |  |  |

## Spreadsheet editor

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Start screen (empty) | open the editor | editors/sheet.js, sheet.css |  |  |  |
| Loaded sample | open the editor | editors/sheet.js, sheet.css | Ff 1880,1280,1024,390 L, 390 D | none seen | - |
| Grid scroll to both ends (60 columns) | open the editor | editors/sheet.js, sheet.css | Ff 1280 L (to row 1000 and far right) | none seen | - |
| Formula bar and autocomplete | open the editor | editors/sheet.js, sheet.css |  |  |  |
| Toolbar and overflow | open the editor | editors/sheet.js, sheet.css | Ff 1024, 390 L; Cr check | two menu names cut off | yes |
| Sheet tabs (long names, many) | open the editor | editors/sheet.js, sheet.css | Ff 1280 L (20 sheets) | none seen | - |
| Cell context menu | open the editor | editors/sheet.js, sheet.css | Ff 1280 L | none seen | - |
| Format panel / palette | open the editor | editors/sheet.js, sheet.css | Ff 1024 L | none seen | - |
| Find and replace | open the editor | editors/sheet.js, sheet.css | Ff 1024, 390 L/D | none seen | - |
| Sort dialog | open the editor | editors/sheet.js, sheet.css | Ff 1024 L; Cr check | order choice cut off ("A to Z, smalles") | yes |
| Filter panel | open the editor | editors/sheet.js, sheet.css |  |  |  |
| Conditional formatting | open the editor | editors/sheet.js, sheet.css | Ff 1024 L | none seen | - |
| Data validation | open the editor | editors/sheet.js, sheet.css | Ff 1024 L | none seen | - |
| Named ranges | open the editor | editors/sheet.js, sheet.css |  |  |  |
| Remove duplicates | open the editor | editors/sheet.js, sheet.css |  |  |  |
| Split text | open the editor | editors/sheet.js, sheet.css |  |  |  |
| Charts | open the editor | editors/sheet.js, sheet.css | Ff 1024 L (insert dialog) | none seen | - |
| Pivot dialog | open the editor | editors/sheet.js, sheet.css |  |  |  |
| Notes | open the editor | editors/sheet.js, sheet.css |  |  |  |
| Import dialog | open the editor | editors/sheet.js, sheet.css |  |  |  |
| Export dialog | open the editor | editors/sheet.js, sheet.css | Ff 1024 L | none seen | - |
| New confirm | open the editor | editors/sheet.js, sheet.css |  |  |  |
| Shortcuts / gestures | open the editor | editors/sheet.js, sheet.css | Ff 1024 L; Cr check | keys clipped off the right edge, labels one word per line | yes |
| Phone layout | open the editor | editors/sheet.js, sheet.css |  |  |  |

## Tools: convert runner (1)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Convert anything (`convert-any`) | #/t/convert-any | convert.js | Ff 1024 L (first screen) | none seen | - |

## Tools: pdf runner (9)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Merge PDFs (`pdf-merge`) | #/t/pdf-merge | simple-engines-pdf.js | Ff 1024 L (first screen) | none seen | - |
| Split PDF (`pdf-split`) | #/t/pdf-split | simple-engines-pdf.js | Ff 1024 L (first screen) | none seen | - |
| Rotate PDF pages (`pdf-rotate`) | #/t/pdf-rotate | simple-engines-pdf.js | Ff 1024 L (first screen) | none seen | - |
| Watermark PDF (`pdf-watermark`) | #/t/pdf-watermark | simple-engines-pdf.js | Ff 1024 L (first screen) | options show under the run button (fix 1) | no (lead: see fixes) |
| Add page numbers (`pdf-page-numbers`) | #/t/pdf-page-numbers | simple-engines-pdf.js | Ff 1024 L (first screen) | none seen | - |
| PDF to text (`pdf-extract-text`) | #/t/pdf-extract-text | simple-engines-pdf.js | Ff 1024 L (first screen) | none seen | - |
| Extract images from PDF (`pdf-images`) | #/t/pdf-images | simple-engines-pdf.js | Ff 1024 L (first screen) | none seen | - |
| Images to PDF (`images-to-pdf`) | #/t/images-to-pdf | simple-engines-pdf.js | Ff 1024 L (first screen) | none seen | - |
| Text to PDF (`text-to-pdf`) | #/t/text-to-pdf | simple-engines-pdf.js | Ff 1024 L (first screen) | none seen | - |

## Tools: wasm runner (36)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Compress PDF (`pdf-compress`) | #/t/pdf-compress | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Password-protect PDF (`pdf-protect`) | #/t/pdf-protect | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Unlock PDF (`pdf-unlock`) | #/t/pdf-unlock | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| PDF to SVG (`pdf-to-svg`) | #/t/pdf-to-svg | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| PDF to Word (`pdf-to-word`) | #/t/pdf-to-word | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Clean PDF metadata (`pdf-strip`) | #/t/pdf-strip | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Trim video (`video-trim`) | #/t/video-trim | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Compress video (`video-compress`) | #/t/video-compress | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Convert video container (`video-convert`) | #/t/video-convert | simple-engine-wasm.js | Ff 1024 L (first screen) | drop-down label cut (fix 4) | no (lead: see fixes) |
| Extract audio from video (`video-extract-audio`) | #/t/video-extract-audio | simple-engine-wasm.js | Ff 1024 L (first screen) | drop-down label cut (fix 4) | no (lead: see fixes) |
| Video to GIF (`video-to-gif`) | #/t/video-to-gif | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Grab a frame (`video-thumbnail`) | #/t/video-thumbnail | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Extract frames (`video-frames`) | #/t/video-frames | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Remove video metadata (`video-strip`) | #/t/video-strip | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Video info (`video-info`) | #/t/video-info | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| GIF to MP4 / WebM (`gif-to-video`) | #/t/gif-to-video | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Convert audio (`audio-convert`) | #/t/audio-convert | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Trim audio (`audio-trim`) | #/t/audio-trim | simple-engine-wasm.js | Ff 1024 L (first screen) | drop-down label cut (fix 4) | no (lead: see fixes) |
| Fade in / fade out (`audio-fade`) | #/t/audio-fade | simple-engine-wasm.js | Ff 1024 L (first screen) | drop-down label cut (fix 4) | no (lead: see fixes) |
| Change volume (`audio-volume`) | #/t/audio-volume | simple-engine-wasm.js | Ff 1024 L (first screen) | drop-down label cut (fix 4) | no (lead: see fixes) |
| Normalize loudness (`audio-normalize`) | #/t/audio-normalize | simple-engine-wasm.js | Ff 1024 L (first screen) | drop-down label cut (fix 4) | no (lead: see fixes) |
| Cut silence (`audio-silence`) | #/t/audio-silence | simple-engine-wasm.js | Ff 1024 L (first screen) | drop-down label cut (fix 4) | no (lead: see fixes) |
| Sample rate & channels (`audio-resample`) | #/t/audio-resample | simple-engine-wasm.js | Ff 1024 L (first screen) | drop-down label cut (fix 4) | no (lead: see fixes) |
| Edit audio tags (`audio-tags`) | #/t/audio-tags | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Remove audio metadata (`audio-strip`) | #/t/audio-strip | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Audio info & loudness (`audio-info`) | #/t/audio-info | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Audio waveform image (`audio-waveform`) | #/t/audio-waveform | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Word to PDF (`docx-to-pdf`) | #/t/docx-to-pdf | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Markdown to PDF (`md-to-pdf`) | #/t/md-to-pdf | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Word to Markdown (`docx-to-md`) | #/t/docx-to-md | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| PowerPoint to PDF (`pptx-to-pdf`) | #/t/pptx-to-pdf | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Excel to CSV (`xlsx-to-csv`) | #/t/xlsx-to-csv | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Create TAR / TAR.GZ (`tar-create`) | #/t/tar-create | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Open 7z & TAR archives (`7z-extract`) | #/t/7z-extract | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Zstandard compress (`zstd-compress`) | #/t/zstd-compress | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| age encryption (`age-encrypt`) | #/t/age-encrypt | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |

## Tools: inspect runner (3)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| PDF info & page count (`pdf-info`) | #/t/pdf-info | simple-engines-pdf.js | Ff 1024 L (first screen) | none seen | - |
| Office file inspector (`office-inspect`) | #/t/office-inspect | simple-engines-pdf.js | Ff 1024 L (first screen) | none seen | - |
| What is this file? (`file-inspect`) | #/t/file-inspect | simple-engines-pdf.js | Ff 1024 L (first screen) | none seen | - |

## Tools: image runner (19)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Compress image (`image-compress`) | #/t/image-compress | simple-engines-media.js | Ff 1024 L (first screen) | options show under the run button; empty preview boxes after an error (fixes 1, 6) | no (lead: see fixes) |
| Convert image (`image-convert`) | #/t/image-convert | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |
| HEIC to JPEG (`apple-heic`) | #/t/apple-heic | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |
| Resize image (`image-resize`) | #/t/image-resize | simple-engines-media.js | Ff 1024 L (first screen) | longest preset label cut (fix 4) | no (lead: see fixes) |
| Crop image (`image-crop`) | #/t/image-crop | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |
| Circle avatar (`image-avatar`) | #/t/image-avatar | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |
| Rounded corners (`image-rounded`) | #/t/image-rounded | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |
| Rotate & flip (`image-rotate`) | #/t/image-rotate | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |
| Photo filters (`image-filters`) | #/t/image-filters | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |
| Image to SVG (Vectorize) (`img-to-svg`) | #/t/img-to-svg | simple-engines-media.js | Ff 1024 L (first screen) | drop-down label cut (fix 4) | no (lead: see fixes) |
| Remove solid background (`image-bg-remove`) | #/t/image-bg-remove | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |
| Screenshot Studio (`screenshot-studio`) | #/t/screenshot-studio | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |
| Watermark image (`image-watermark`) | #/t/image-watermark | simple-engines-media.js | Ff 1024 L (first screen) | drop-down label cut; options under the run button (fixes 1, 4) | no (lead: see fixes) |
| Pixelate image (`image-pixelate`) | #/t/image-pixelate | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |
| Extract color palette (`image-palette`) | #/t/image-palette | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |
| Image to Base64 (`image-base64`) | #/t/image-base64 | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |
| SVG to PNG (`svg-to-png`) | #/t/svg-to-png | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |
| Favicon & ICO maker (`image-icon`) | #/t/image-icon | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |
| Remove photo metadata (`strip-exif`) | #/t/strip-exif | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |

## Tools: text runner (15)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Markdown to HTML (`md-preview`) | #/t/md-preview | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| HTML to Markdown (`html-to-md`) | #/t/html-to-md | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| HTML to plain text (`html-to-text`) | #/t/html-to-text | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Word counter (`word-count`) | #/t/word-count | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Case converter (`case-convert`) | #/t/case-convert | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Slug generator (`slugify`) | #/t/slugify | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Sort & dedupe lines (`line-tools`) | #/t/line-tools | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Find & replace (`find-replace`) | #/t/find-replace | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Compare text (`text-diff`) | #/t/text-diff | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Extract emails & links (`text-extract`) | #/t/text-extract | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Smart quotes (`smart-quotes`) | #/t/smart-quotes | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Add line numbers (`line-numbers`) | #/t/line-numbers | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Fancy text styles (`fancy-text`) | #/t/fancy-text | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Lorem ipsum (`lorem-ipsum`) | #/t/lorem-ipsum | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Clean up text (`text-clean`) | #/t/text-clean | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |

## Tools: data runner (11)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| JSON formatter (`json-format`) | #/t/json-format | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| JSON minifier (`json-minify`) | #/t/json-minify | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Flatten / unflatten JSON (`json-flatten`) | #/t/json-flatten | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Compare JSON (`json-diff`) | #/t/json-diff | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| JSONPath query (`json-path`) | #/t/json-path | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| CSV to JSON (`csv-to-json`) | #/t/csv-to-json | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| JSON to CSV (`json-to-csv`) | #/t/json-to-csv | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| JSON ↔ YAML (`json-yaml`) | #/t/json-yaml | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| JSON ↔ TOML (`json-toml`) | #/t/json-toml | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Clean CSV (`csv-clean`) | #/t/csv-clean | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| CSV column stats (`csv-stats`) | #/t/csv-stats | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |

## Tools: zip runner (2)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Create ZIP (`zip-create`) | #/t/zip-create | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |
| Open ZIP (`zip-extract`) | #/t/zip-extract | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |

## Tools: hex runner (1)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Hex viewer (`hex-viewer`) | #/t/hex-viewer | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |

## Tools: crypto runner (9)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Are these files identical? (`file-compare`) | #/t/file-compare | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Password generator (`password-gen`) | #/t/password-gen | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Passphrase generator (`passphrase-gen`) | #/t/passphrase-gen | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| UUID generator (`uuid-gen`) | #/t/uuid-gen | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Secret key generator (`secret-key`) | #/t/secret-key | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Checksum (SHA-256) (`checksum`) | #/t/checksum | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Encrypt a file (`file-encrypt`) | #/t/file-encrypt | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Decrypt a file (`file-decrypt`) | #/t/file-decrypt | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Redact personal info (`redact-text`) | #/t/redact-text | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |

## Tools: dev runner (14)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Base64 encode / decode (`base64`) | #/t/base64 | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| URL encode / decode (`url-encode`) | #/t/url-encode | simple-engines-text.js | Ff 1024 L (first screen) | drop-down label cut (fix 4) | no (lead: see fixes) |
| Link cleaner (`link-cleaner`) | #/t/link-cleaner | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| HTML entities (`html-entities`) | #/t/html-entities | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Hex, binary & Morse (`text-encodings`) | #/t/text-encodings | simple-engines-text.js | Ff 1024 L (first screen) | drop-down label cut (fix 4) | no (lead: see fixes) |
| JWT decoder (`jwt-decode`) | #/t/jwt-decode | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Regex tester (`regex-tester`) | #/t/regex-tester | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| SQL formatter (`sql-format`) | #/t/sql-format | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| CSS & HTML minifier (`code-minify`) | #/t/code-minify | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Cron explainer (`cron-explain`) | #/t/cron-explain | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| chmod calculator (`chmod-calc`) | #/t/chmod-calc | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| IP subnet calculator (`cidr-calc`) | #/t/cidr-calc | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| HTTP status codes (`http-status`) | #/t/http-status | simple-engines-text.js | Ff 1024 L (first screen) | table header "CODE" wraps (fix 3) | no (lead: see fixes) |
| Number base converter (`number-base`) | #/t/number-base | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |

## Tools: design runner (10)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Color converter (`color-picker`) | #/t/color-picker | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Contrast checker (`contrast-check`) | #/t/contrast-check | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Palette harmonies (`color-harmony`) | #/t/color-harmony | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Tints & shades (`color-shades`) | #/t/color-shades | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| CSS gradient (`css-gradient`) | #/t/css-gradient | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Box shadow (`box-shadow`) | #/t/box-shadow | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Glassmorphism (`glassmorphism`) | #/t/glassmorphism | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Fluid type clamp() (`css-clamp`) | #/t/css-clamp | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| PX ↔ REM (`px-rem`) | #/t/px-rem | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| SVG viewer & optimizer (`svg-optimize`) | #/t/svg-optimize | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |

## Tools: qr runner (3)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| QR code generator (`qr-code`) | #/t/qr-code | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Wi-Fi QR code (`qr-wifi`) | #/t/qr-wifi | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Contact QR (vCard) (`qr-vcard`) | #/t/qr-vcard | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |

## Tools: calc runner (9)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Unit converter (`unit-convert`) | #/t/unit-convert | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| File size converter (`byte-size`) | #/t/byte-size | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Unix timestamp (`timestamp`) | #/t/timestamp | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Date calculator (`date-diff`) | #/t/date-diff | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Aspect ratio (`aspect-ratio`) | #/t/aspect-ratio | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Percent, discount & tip (`percent-calc`) | #/t/percent-calc | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Loan & compound interest (`loan-calc`) | #/t/loan-calc | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Stopwatch & Pomodoro (`timer`) | #/t/timer | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |
| Random picker & dice (`random-picker`) | #/t/random-picker | simple-engines-text.js | Ff 1024 L (first screen) | none seen | - |

## Tools: ml runner (6)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Transcribe audio or video (`ai-transcribe`) | #/t/ai-transcribe | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Upscale image (AI) (`ai-upscale`) | #/t/ai-upscale | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Split vocals and instruments (`ai-stems`) | #/t/ai-stems | simple-engine-wasm.js | Ff 1024 L (first screen) | drop-down label cut (fix 4) | no (lead: see fixes) |
| Scan to searchable PDF (`apple-ocr-pdf`) | #/t/apple-ocr-pdf | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Scan to Word or Markdown (`apple-ocr-doc`) | #/t/apple-ocr-doc | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |
| Lift Subject / remove background (`apple-lift`) | #/t/apple-lift | simple-engine-wasm.js | Ff 1024 L (first screen) | none seen | - |

## Desktop app (crates/oxi-ui)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Engine failed to start | error path | components/workbench.rs |  |  |  |
| Top bar (mode switch, theme, sound, CLI) | always | components/workbench.rs | Ff (web renderer) 1280×800 L, D | always dark, ignored the system, forgot the choice | yes |
| Studio: empty drop zone | launch | components/workbench.rs | Ff (web renderer) 1280×800 L, D | web build did not compile; large gap under the heading | build yes; gap no |
| Studio: file rail | drop files | components/workbench.rs |  |  |  |
| Studio: preview (image, PDF pages, table, text, none) | drop files | components/workbench.rs, preview.rs | Ff (web renderer) 1280×800 L (PDF) | page not fitted to the window | yes |
| Studio: page rail and page navigation | drop a PDF | components/workbench.rs | Ff (web renderer) 1280×800 L, 800×700 D | "of 8" read as the length of a 12-page file; at 800 wide the rail filled the screen | yes |
| Studio: probe banner and badges | drop a file | components/workbench.rs, present.rs | Ff (web renderer) 1280×800 L | none seen | - |
| Studio: inspector tabs and tool pills | drop a file | components/workbench.rs | Ff (web renderer) 1280×800 L, D | formats cut to 3 letters; raw tool names; font/data/archive tools offered for a PDF, "Strip Metadata" six times | yes |
| Studio: option form controls | pick a tool | components/workbench.rs, forms.rs | Ff (web renderer) 1280×800 L | none seen (tools opened had no options) | - |
| Studio: export button, progress, cancel | Export | components/workbench.rs | Ff (web renderer) 1280×800 L | none seen | - |
| Studio: result banner, output preview, Save As / Reveal | after export | components/workbench.rs | Ff (web renderer) 1280×800 L (text result) | none seen | - |
| Studio: error result | bad file | components/workbench.rs | Ff (web renderer) 1280×800 L D | message is in command-line form ("error[E-…]:") | no |
| CLI drawer | </> CLI | components/workbench.rs, cli_gen.rs | Ff (web renderer) 1280×800 L | opened off screen; copy buttons barely visible; suggested command wrote over the input | yes |
| Toasts | save, batch | components/workbench.rs | Ff (web renderer) 1280×800 L, D | covered the CLI bar | yes |
| Batch mode (empty, queued, running, done, errors) | Batch | components/workbench.rs | Ff (web renderer) 1280×800 L D (empty) | "0 files · output"; Run enabled with no files; dead "Open output folder" | yes |
| Watch mode (idle, watching) | Watch | components/workbench.rs, watch.rs |  |  |  |
| Models screen (ml feature) | Models | components/models_view.rs |  |  |  |
| Model offer card | run without weights | components/models_view.rs |  |  |  |
| Native file dialogs | Open / Save As | rfd |  |  |  |
| Missing compared with the web app | see comparison below | - | Ff (web renderer) 1280×800 L | see comparison above | recommendation above |
