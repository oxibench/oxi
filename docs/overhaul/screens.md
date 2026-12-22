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

## Second pass (2026-12-22)

Covered what the first pass left out: the editor dialogs, the video editor, shell states, and every tool with its sample and with bad input. The fixes the first pass listed for other owners are all in.

Also fixed: "PDF info" and two document-editor messages printed "null"; CSV column stats broke words mid-letter; "Compare JSON" reported an error before the second box was filled, and its boxes stayed side by side on a phone; three-way switches wrapped to two rows; a long file name showed its end after clicking away (all editors); resizing with an editor menu open threw an error.

Looked at afterwards: Advanced mode's phone menu and all its tabs, the PDF drawing tools, the document editor's shortcuts and close question. Not looked at: cells left empty below; the desktop app (`crates/oxi-ui`), which is being replaced.

## Shell (Simple mode)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Home | #/ | simple.js, index.html | Ff 1440 L/D, 390 L/D | phone search placeholder cut (fix 7) | no (lead) |
| Home: hero search and drop zone | #/ | simple.js | Ff 1440 L/D, 390 L/D | none seen | - |
| Home: file card after a drop (one file) | drop a file on #/ | simple.js | Ff 1880 L, 1280 D, 390 L | none left | yes |
| Home: file card (several files) | drop several files | simple.js | Ff 1880 L, 1280 D, 390 L | none seen | - |
| Home: pasted text becomes a file | ⌘V on #/ | simple.js | Ff 390 L | none seen | - |
| Home: Jump back in / Studio / Popular / Categories | scroll #/ | simple.js | Ff 1880 L, 1280 D, 390 L, 320 | AI category text cut | yes |
| All tools | #/tools | simple.js | Ff 1440 L/D, 390 L/D | none seen | - |
| All tools: filter, chips, Takes select, sort, no match | #/tools | simple.js | Ff 1880 L, 1280 D, 390 L (no match) | chips, Takes select and sort were seen, not operated | - |
| Category pages (12) | #/c/<id> | simple.js | Ff 1440 L, 390 L/D (PDF) | none seen | - |
| Search results | #/search/<q> | simple.js | Ff 1440 L, 390 L/D | none seen | - |
| Search: no match | #/search/zzzz | simple.js | Ff 1440 L, 390 L/D | none seen | - |
| Recent (empty and filled) | #/recent | simple.js | Ff 1440 L, 390 L/D (empty) | none seen | - |
| Favorites (empty and filled) | #/favorites | simple.js | Ff 1440 L, 390 L/D (empty) | none seen | - |
| Shared inbox | #/shared (Web Share Target) | simple.js, coi-sw.js | Ff 1880 L, 1280 D, 390 L (nothing shared) | none seen; a real share was not sent | - |
| Unknown route / unknown tool toast | #/nope | simple.js | Ff 1440 L/D, 390 L/D | none seen | - |
| Sidebar (docked) | ≥1200 px | simple.js, simple.css | Ff 1440 L/D | none seen | - |
| Sidebar drawer | below 1200 px: ☰ | simple.js | Ff 390 L/D | none seen | - |
| Top nav (theme, sound, search) | every page | index.html, simple.js | Ff 1440 L/D, 390 L/D | translucent bar shows the page behind it in headless Firefox (not certain) | no (lead) |
| Command palette | ⌘K, /, nav search | shell/palette.js | Ff 1440 L/D, 390 L/D | none seen | - |
| Command palette: no match | ⌘K then gibberish | shell/palette.js | Ff 1880 L, 390 L | the placeholder was cut off on a phone | yes |
| Keyboard shortcuts overlay | ? key | simple.js | Ff 1440 L/D, 390 L/D | none seen | - |
| Drop overlay | drag a file over the window | simple.js | Ff 1880 L, 1280 D, 390 L | none seen | - |
| Toasts (ok/info/warn/err, with action) | Undo actions | simple.js | Ff 1440 L/D, 390 L/D (info, warn) | none seen | - |
| Footer and install offer | bottom of pages | index.html, offline.js | Ff 1880 L, 390 L | uneven gaps on a phone | yes |
| Offline state | go offline | offline.js | Ff 1440 L, 390 L | none seen | - |
| Update ready / service worker messages | new deploy | boot.js, offline.js | Ff 1880 L, 390 D (toasts raised by hand) | none seen | - |
| Loading / engine download progress | first engine run | simple.js | Ff 1880 L, 390 D (engine held back) | none seen | - |
| Error status line (bad file) | drop a corrupt file in a tool | simple.js | Ff 1280 L (every tool), 390 L | none left | yes |
| Cancel a long run | tool page while working | simple.js | Ff 1880 L, 390 D | Cancel waited for the engine to arrive before it answered | yes |

## Advanced (developer) mode

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Nav, mobile nav menu | For developers, then scroll | index.html, app.js |  |  |  |
| Hero and stats | For developers, then scroll | index.html, app.js | Ff 1880 L, 390 L | none seen | - |
| Benchmarks | For developers, then scroll | index.html, app.js | Ff 1880 L, 390 L | none seen | - |
| Showcase tabs and terminal | For developers, then scroll | index.html, app.js | Ff 1880 L, 390 L | none seen | - |
| Families table | For developers, then scroll | index.html, app.js | Ff 1880 L, 390 L | none seen | - |
| Format route explorer | For developers, then scroll | index.html, app.js | Ff 1880 L, 390 L | none seen | - |
| Code tabs (snippets) | For developers, then scroll | index.html, app.js | Ff 1880 L, 390 L | none seen | - |
| Desktop app preview (interactive mock) | For developers, then scroll | index.html, app.js | Ff 1880 L, 390 L | none seen | - |
| Apple Vision section | For developers, then scroll | index.html, app.js | Ff 1880 L, 390 L | none seen | - |
| MCP section | For developers, then scroll | index.html, app.js | Ff 1880 L, 390 L | none seen | - |
| Security and limits | For developers, then scroll | index.html, app.js | Ff 1880 L, 390 L | none seen | - |
| Languages section | For developers, then scroll | index.html, app.js | Ff 1880 L, 390 L | none seen | - |
| Install section | For developers, then scroll | index.html, app.js | Ff 1880 L, 390 L | none seen | - |
| Footer columns | For developers, then scroll | index.html, app.js | Ff 1880 L, 390 L | none seen | - |

## Image editor

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Empty state | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1880 L, 390 L | none seen | - |
| Loaded sample | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280 L | none seen | - |
| Tool strip: every tool and its options bar | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280 L (text, select, crop, shapes, brush, gradient, retouch, redact) | none seen | - |
| Inspector: adjustments, filters, effects | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280 L | none seen | - |
| Layers panel (30 layers, long names) | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280 L; Cr check | copies all named the same and cut off; button row wrapped | yes |
| Zoom and pan to both ends | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280 L, 390 L/D; Cr check | scrolling or shrinking the window lost the picture, leaving a blank stage | yes |
| Crop | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280 L | none seen | - |
| Text editing | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280 L | none seen | - |
| Menus (File and more, layer menu) | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1880 L, 1280 D, 390 L | "New image" twice on a narrow screen; no icons | yes |
| New canvas dialog | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1880 L/D, 390 L | preset names cut off | yes |
| Templates dialog | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1880 L, 390 L | none seen | - |
| Several sizes dialog | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1880 L, 390 L | none seen | - |
| Batch edit dialog | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1880 L, 390 L (4 files) | the file picker sat far below on a phone | yes |
| Export dialog | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280, 390 L; Cr check | "under 500 KB" cut off; "engine" under seven formats meant nothing | yes |
| Keyboard shortcuts / gestures dialog | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1280 L | none seen | - |
| Replace / New confirm dialogs | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1880 L, 390 L | none seen | - |
| Phone bottom toolbar and sheet | open the editor | editors/image.js, image-studio.js, image-templates.js | Ff 1880 L, 390 L | none seen | - |

## Video editor (notes only: owned by someone else)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Empty state | open the editor | editors/video*.js | Ff 1024 L | none seen | - |
| Loaded sample | open the editor | editors/video*.js | Ff 1880 L, 390 L, dialogs D | none seen | - |
| Timeline | open the editor | editors/video*.js | Ff 1880 L, 390 L, dialogs D | none seen | - |
| Side tabs | open the editor | editors/video*.js | Ff 1880 L, 390 L, dialogs D | none seen | - |
| Inspector | open the editor | editors/video*.js | Ff 1880 L, 390 L, dialogs D | none seen | - |
| Export | open the editor | editors/video*.js | Ff 1880 L, 390 L, dialogs D | none seen | - |
| Auto captions dialog | open the editor | editors/video*.js | Ff 1880 L, 390 L, dialogs D | none seen | - |
| Shortcuts dialog | open the editor | editors/video*.js | Ff 390 L/D, 1880 L | the gestures list printed "null"; aspect choices wrapped (Project panel) | yes |
| Phone layout | open the editor | editors/video*.js | Ff 1880 L, 390 L, dialogs D | none seen | - |

## Audio editor

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Empty state | open the editor | editors/audio.js, audio.css | Ff 1880 L, 390 L, partly D | none seen | - |
| Loaded sample | open the editor | editors/audio.js, audio.css | Ff 1880,1280 L; Cr check | none seen | - |
| Timeline zoom/scroll | open the editor | editors/audio.js, audio.css | Ff 1880 L; Cr check | scrolled without end into blank time | yes |
| Track heads (30 tracks, long names) | open the editor | editors/audio.js, audio.css | Ff 1880 L; Cr check | long name pushed mixer faders into the next strip | yes |
| Clip selected inspector | open the editor | editors/audio.js, audio.css | Ff 1880 L; Cr check | fade dots drawn outside the clip | yes |
| Range selection | open the editor | editors/audio.js, audio.css | Ff 1880 L, 390 L, partly D | none seen | - |
| Context menu | open the editor | editors/audio.js, audio.css | Ff 1880 L, 390 L, partly D | none seen | - |
| Quick jobs | open the editor | editors/audio.js, audio.css | Ff 1880 L, 390 L, partly D | none seen | - |
| Mixer | open the editor | editors/audio.js, audio.css | Ff L; Cr check | see track heads | yes |
| History dialog | open the editor | editors/audio.js, audio.css | Ff 1880 L, 390 L, partly D | none seen | - |
| Insert silence dialog | open the editor | editors/audio.js, audio.css | Ff 1880 L, 390 L, partly D | none seen | - |
| Shorten pauses dialog | open the editor | editors/audio.js, audio.css | Ff 1880 L, 390 L, partly D | none seen | - |
| New confirm | open the editor | editors/audio.js, audio.css | Ff 1880 L, 390 L | none seen | - |
| Export dialog | open the editor | editors/audio.js, audio.css | Ff 1880 L, 390 L | the Export button was below the fold on a phone | yes |
| Shortcuts / gestures | open the editor | editors/audio.js, audio.css | Ff 1880 L, 390 L, partly D | none seen | - |
| Spectrogram | open the editor | editors/audio.js, audio.css | Ff 1880 L, 390 L, partly D | none seen | - |
| Recording states | open the editor | editors/audio.js, audio.css | Ff 1880 L, 390 L (fake microphone) | the pressed Record button turned white on white | yes |
| Phone layout and sheets | open the editor | editors/audio.js, audio.css | Ff 390 L; Cr check | More menu names cut off; selection readout cut off | yes |

## PDF editor

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Empty state | open the editor | editors/pdf.js, pdf.css | Ff 1880 L, 390 L | none seen | - |
| Loaded sample | open the editor | editors/pdf.js, pdf.css | Ff 1880,1280 L; Cr check | long file name cut "192 pages" to "192 p…" | yes |
| Page rail / strip (200 pages) | open the editor | editors/pdf.js, pdf.css | Ff 1280 L (192 pages) | none seen | - |
| Zoom and scroll | open the editor | editors/pdf.js, pdf.css | Ff 1280 L | none seen | - |
| Select and multi-select pages | open the editor | editors/pdf.js, pdf.css | Ff 1280 L | none seen | - |
| Insert menu | open the editor | editors/pdf.js, pdf.css | Ff 1880 L | none seen | - |
| Tools: text, draw, highlight, shapes, picture, redact | open the editor | editors/pdf.js, pdf.css | Ff 1880 L/D, 390 L (redact only) | none seen | - |
| Text line editing | open the editor | editors/pdf.js, pdf.css | Ff 1880 L | none seen | - |
| Find | open the editor | editors/pdf.js, pdf.css | Ff 1280 L; Cr check | match count cut off | yes |
| Forms | open the editor | editors/pdf.js, pdf.css |  |  |  |
| Signature dialog | open the editor | editors/pdf.js, pdf.css | Ff 1880 L | none seen | - |
| Crop dialog | open the editor | editors/pdf.js, pdf.css | Ff 1880 L | none seen | - |
| Split dialog | open the editor | editors/pdf.js, pdf.css | Ff 1880 L; Cr check | no space between fields | yes |
| Export dialog | open the editor | editors/pdf.js, pdf.css | Ff 1880 L/D, 390 L | see redact | yes |
| Password dialog | open the editor | editors/pdf.js, pdf.css | Ff 1880 L/D, 390 L | none seen | - |
| New confirm | open the editor | editors/pdf.js, pdf.css | Ff 1880 L, 390 L | none seen | - |
| Shortcuts / gestures | open the editor | editors/pdf.js, pdf.css | Ff 1880 L, 390 L | none seen | - |
| Phone layout | open the editor | editors/pdf.js, pdf.css | Ff 1880 L, 390 L | none seen | - |

## Document editor

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Start screen (empty) | open the editor | editors/doc.js, doc.css | Ff 1880 L, 390 L | none seen | - |
| Templates | open the editor | editors/doc.js, doc.css | Ff 1880 L, 390 L | none seen | - |
| Loaded sample | open the editor | editors/doc.js, doc.css | Ff 1280,1024,390 L, 1880 D | none seen | - |
| Toolbar and its overflow | open the editor | editors/doc.js, doc.css | Ff 1280,390 L; Cr check | text colour swatch invisible in dark; a menu name ran to a sentence | yes |
| Style / font / size / colour / spacing / list menus | open the editor | editors/doc.js, doc.css | Ff 1280 L; Cr check | "Hollow dots" broke over two lines | yes |
| Table menu and picker | open the editor | editors/doc.js, doc.css | Ff 1280 L | none seen | - |
| Outline / side panels | open the editor | editors/doc.js, doc.css | Ff 1280 L | none seen | - |
| Find and replace | open the editor | editors/doc.js, doc.css | Ff 1024 L | none seen | - |
| Links bubble and editor | open the editor | editors/doc.js, doc.css | Ff 1280 L | none seen | - |
| Pictures: resize, crop, alt text | open the editor | editors/doc.js, doc.css | Ff 1880 L, 390 L | none seen | - |
| Notes, header and footer | open the editor | editors/doc.js, doc.css | Ff 1880 L, 390 L/D | header tools wrapped on a phone | yes |
| Page setup | open the editor | editors/doc.js, doc.css | Ff 1880 L, 390 L | margin fields showed no numbers | yes |
| Word goal | open the editor | editors/doc.js, doc.css | Ff 1280 L; Cr check | progress bar, template focus ring and crop box used a colour that does not exist | yes |
| Tips | open the editor | editors/doc.js, doc.css |  |  |  |
| Export dialog | open the editor | editors/doc.js, doc.css | Ff 1280 L | none seen | - |
| New confirm | open the editor | editors/doc.js, doc.css |  |  |  |
| Shortcuts | open the editor | editors/doc.js, doc.css | Ff 1280 L | none seen | - |
| Phone layout | open the editor | editors/doc.js, doc.css | Ff 1880 L, 390 L | none seen | - |

## Spreadsheet editor

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Start screen (empty) | open the editor | editors/sheet.js, sheet.css | Ff 1880 L, 390 L | none seen | - |
| Loaded sample | open the editor | editors/sheet.js, sheet.css | Ff 1880,1280,1024,390 L, 390 D | none seen | - |
| Grid scroll to both ends (60 columns) | open the editor | editors/sheet.js, sheet.css | Ff 1280 L (to row 1000 and far right) | none seen | - |
| Formula bar and autocomplete | open the editor | editors/sheet.js, sheet.css | Ff 1880 L, 1280 D, 390 L | none seen | - |
| Toolbar and overflow | open the editor | editors/sheet.js, sheet.css | Ff 1024, 390 L; Cr check | two menu names cut off | yes |
| Sheet tabs (long names, many) | open the editor | editors/sheet.js, sheet.css | Ff 1280 L (20 sheets) | none seen | - |
| Cell context menu | open the editor | editors/sheet.js, sheet.css | Ff 1280 L | none seen | - |
| Format panel / palette | open the editor | editors/sheet.js, sheet.css | Ff 1024 L | none seen | - |
| Find and replace | open the editor | editors/sheet.js, sheet.css | Ff 1024, 390 L/D | none seen | - |
| Sort dialog | open the editor | editors/sheet.js, sheet.css | Ff 1024 L; Cr check | order choice cut off ("A to Z, smalles") | yes |
| Filter panel | open the editor | editors/sheet.js, sheet.css | Ff 1880 L | none seen | - |
| Conditional formatting | open the editor | editors/sheet.js, sheet.css | Ff 1024 L | none seen | - |
| Data validation | open the editor | editors/sheet.js, sheet.css | Ff 1024 L | none seen | - |
| Named ranges | open the editor | editors/sheet.js, sheet.css | Ff 1880 L, 390 L | none seen | - |
| Remove duplicates | open the editor | editors/sheet.js, sheet.css | Ff 1880 L | none seen | - |
| Split text | open the editor | editors/sheet.js, sheet.css | Ff 1880 L | none seen | - |
| Charts | open the editor | editors/sheet.js, sheet.css | Ff 1880 L, 390 L | the default range made an unreadable chart | yes |
| Pivot dialog | open the editor | editors/sheet.js, sheet.css | Ff 1880 L, 390 L | none seen | - |
| Notes | open the editor | editors/sheet.js, sheet.css | Ff 1880 L | none seen | - |
| Import dialog | open the editor | editors/sheet.js, sheet.css | Ff 1880 L/D | none seen | - |
| Export dialog | open the editor | editors/sheet.js, sheet.css | Ff 1024 L | none seen | - |
| New confirm | open the editor | editors/sheet.js, sheet.css | Ff 1880 L/D, 390 L | none seen | - |
| Shortcuts / gestures | open the editor | editors/sheet.js, sheet.css | Ff 1024 L; Cr check | keys clipped off the right edge, labels one word per line | yes |
| Phone layout | open the editor | editors/sheet.js, sheet.css | Ff 1880 L, 390 L | none seen | - |

## Tools: convert runner (1)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Convert anything (`convert-any`) | #/t/convert-any | convert.js | Ff 1280 L: result and bad input | none seen | - |

## Tools: pdf runner (9)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Merge PDFs (`pdf-merge`) | #/t/pdf-merge | simple-engines-pdf.js | Ff 1280 L: result and bad input | none seen | - |
| Split PDF (`pdf-split`) | #/t/pdf-split | simple-engines-pdf.js | Ff 1280 L: result and bad input | none seen | - |
| Rotate PDF pages (`pdf-rotate`) | #/t/pdf-rotate | simple-engines-pdf.js | Ff 1280 L: result and bad input | none seen | - |
| Watermark PDF (`pdf-watermark`) | #/t/pdf-watermark | simple-engines-pdf.js | Ff 1280 L: result and bad input | see "Second pass" | yes |
| Add page numbers (`pdf-page-numbers`) | #/t/pdf-page-numbers | simple-engines-pdf.js | Ff 1280 L: result and bad input | none seen | - |
| PDF to text (`pdf-extract-text`) | #/t/pdf-extract-text | simple-engines-pdf.js | Ff 1280 L: result and bad input | none seen | - |
| Extract images from PDF (`pdf-images`) | #/t/pdf-images | simple-engines-pdf.js | Ff 1280 L: result and bad input | none seen | - |
| Images to PDF (`images-to-pdf`) | #/t/images-to-pdf | simple-engines-pdf.js | Ff 1280 L: result and bad input | none seen | - |
| Text to PDF (`text-to-pdf`) | #/t/text-to-pdf | simple-engines-pdf.js | Ff 1280 L: result and bad input | none seen | - |

## Tools: wasm runner (36)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Compress PDF (`pdf-compress`) | #/t/pdf-compress | simple-engine-wasm.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | none seen | - |
| Password-protect PDF (`pdf-protect`) | #/t/pdf-protect | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Unlock PDF (`pdf-unlock`) | #/t/pdf-unlock | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| PDF to SVG (`pdf-to-svg`) | #/t/pdf-to-svg | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| PDF to Word (`pdf-to-word`) | #/t/pdf-to-word | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Clean PDF metadata (`pdf-strip`) | #/t/pdf-strip | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Trim video (`video-trim`) | #/t/video-trim | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Compress video (`video-compress`) | #/t/video-compress | simple-engine-wasm.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | none seen | - |
| Convert video container (`video-convert`) | #/t/video-convert | simple-engine-wasm.js | Ff 1280 L: result and bad input | see "Second pass" | yes |
| Extract audio from video (`video-extract-audio`) | #/t/video-extract-audio | simple-engine-wasm.js | Ff 1280 L: result and bad input | see "Second pass" | yes |
| Video to GIF (`video-to-gif`) | #/t/video-to-gif | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Grab a frame (`video-thumbnail`) | #/t/video-thumbnail | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Extract frames (`video-frames`) | #/t/video-frames | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Remove video metadata (`video-strip`) | #/t/video-strip | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Video info (`video-info`) | #/t/video-info | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| GIF to MP4 / WebM (`gif-to-video`) | #/t/gif-to-video | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Convert audio (`audio-convert`) | #/t/audio-convert | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Trim audio (`audio-trim`) | #/t/audio-trim | simple-engine-wasm.js | Ff 1280 L: result and bad input | see "Second pass" | yes |
| Fade in / fade out (`audio-fade`) | #/t/audio-fade | simple-engine-wasm.js | Ff 1280 L: result and bad input | see "Second pass" | yes |
| Change volume (`audio-volume`) | #/t/audio-volume | simple-engine-wasm.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | see "Second pass" | yes |
| Normalize loudness (`audio-normalize`) | #/t/audio-normalize | simple-engine-wasm.js | Ff 1280 L: result and bad input | see "Second pass" | yes |
| Cut silence (`audio-silence`) | #/t/audio-silence | simple-engine-wasm.js | Ff 1280 L: result and bad input | see "Second pass" | yes |
| Sample rate & channels (`audio-resample`) | #/t/audio-resample | simple-engine-wasm.js | Ff 1280 L: result and bad input | see "Second pass" | yes |
| Edit audio tags (`audio-tags`) | #/t/audio-tags | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Remove audio metadata (`audio-strip`) | #/t/audio-strip | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Audio info & loudness (`audio-info`) | #/t/audio-info | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Audio waveform image (`audio-waveform`) | #/t/audio-waveform | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Word to PDF (`docx-to-pdf`) | #/t/docx-to-pdf | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Markdown to PDF (`md-to-pdf`) | #/t/md-to-pdf | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Word to Markdown (`docx-to-md`) | #/t/docx-to-md | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| PowerPoint to PDF (`pptx-to-pdf`) | #/t/pptx-to-pdf | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Excel to CSV (`xlsx-to-csv`) | #/t/xlsx-to-csv | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Create TAR / TAR.GZ (`tar-create`) | #/t/tar-create | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Open 7z & TAR archives (`7z-extract`) | #/t/7z-extract | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Zstandard compress (`zstd-compress`) | #/t/zstd-compress | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| age encryption (`age-encrypt`) | #/t/age-encrypt | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |

## Tools: inspect runner (3)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| PDF info & page count (`pdf-info`) | #/t/pdf-info | simple-engines-pdf.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | none seen | - |
| Office file inspector (`office-inspect`) | #/t/office-inspect | simple-engines-pdf.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | none seen | - |
| What is this file? (`file-inspect`) | #/t/file-inspect | simple-engines-pdf.js | Ff 1280 L: result and bad input | none seen | - |

## Tools: image runner (19)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Compress image (`image-compress`) | #/t/image-compress | simple-engines-media.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | see "Second pass" | yes |
| Convert image (`image-convert`) | #/t/image-convert | simple-engines-media.js | Ff 1280 L: result and bad input | none seen | - |
| HEIC to JPEG (`apple-heic`) | #/t/apple-heic | simple-engines-media.js | Ff 1280 L: result and bad input | none seen | - |
| Resize image (`image-resize`) | #/t/image-resize | simple-engines-media.js | Ff 1280 L: result and bad input | see "Second pass" | yes |
| Crop image (`image-crop`) | #/t/image-crop | simple-engines-media.js | Ff 1280 L: result and bad input | none seen | - |
| Circle avatar (`image-avatar`) | #/t/image-avatar | simple-engines-media.js | Ff 1280 L: result and bad input | none seen | - |
| Rounded corners (`image-rounded`) | #/t/image-rounded | simple-engines-media.js | Ff 1280 L: result and bad input | none seen | - |
| Rotate & flip (`image-rotate`) | #/t/image-rotate | simple-engines-media.js | Ff 1280 L: result and bad input | none seen | - |
| Photo filters (`image-filters`) | #/t/image-filters | simple-engines-media.js | Ff 1280 L: result and bad input | none seen | - |
| Image to SVG (Vectorize) (`img-to-svg`) | #/t/img-to-svg | simple-engines-media.js | Ff 1280 L: result and bad input | see "Second pass" | yes |
| Remove solid background (`image-bg-remove`) | #/t/image-bg-remove | simple-engines-media.js | Ff 1280 L: result and bad input | none seen | - |
| Screenshot Studio (`screenshot-studio`) | #/t/screenshot-studio | simple-engines-media.js | Ff 1024 L (first screen) | none seen | - |
| Watermark image (`image-watermark`) | #/t/image-watermark | simple-engines-media.js | Ff 1280 L: result and bad input | see "Second pass" | yes |
| Pixelate image (`image-pixelate`) | #/t/image-pixelate | simple-engines-media.js | Ff 1280 L: result and bad input | none seen | - |
| Extract color palette (`image-palette`) | #/t/image-palette | simple-engines-media.js | Ff 1280 L: result and bad input | none seen | - |
| Image to Base64 (`image-base64`) | #/t/image-base64 | simple-engines-media.js | Ff 1280 L: result and bad input | none seen | - |
| SVG to PNG (`svg-to-png`) | #/t/svg-to-png | simple-engines-media.js | Ff 1280 L: result and bad input | none seen | - |
| Favicon & ICO maker (`image-icon`) | #/t/image-icon | simple-engines-media.js | Ff 1280 L: result and bad input | none seen | - |
| Remove photo metadata (`strip-exif`) | #/t/strip-exif | simple-engines-media.js | Ff 1280 L: result and bad input | none seen | - |

## Tools: text runner (15)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Markdown to HTML (`md-preview`) | #/t/md-preview | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| HTML to Markdown (`html-to-md`) | #/t/html-to-md | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| HTML to plain text (`html-to-text`) | #/t/html-to-text | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Word counter (`word-count`) | #/t/word-count | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Case converter (`case-convert`) | #/t/case-convert | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Slug generator (`slugify`) | #/t/slugify | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Sort & dedupe lines (`line-tools`) | #/t/line-tools | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Find & replace (`find-replace`) | #/t/find-replace | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Compare text (`text-diff`) | #/t/text-diff | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Extract emails & links (`text-extract`) | #/t/text-extract | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Smart quotes (`smart-quotes`) | #/t/smart-quotes | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Add line numbers (`line-numbers`) | #/t/line-numbers | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Fancy text styles (`fancy-text`) | #/t/fancy-text | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Lorem ipsum (`lorem-ipsum`) | #/t/lorem-ipsum | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Clean up text (`text-clean`) | #/t/text-clean | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |

## Tools: data runner (11)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| JSON formatter (`json-format`) | #/t/json-format | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| JSON minifier (`json-minify`) | #/t/json-minify | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Flatten / unflatten JSON (`json-flatten`) | #/t/json-flatten | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Compare JSON (`json-diff`) | #/t/json-diff | simple-engines-text.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | none seen | - |
| JSONPath query (`json-path`) | #/t/json-path | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| CSV to JSON (`csv-to-json`) | #/t/csv-to-json | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| JSON to CSV (`json-to-csv`) | #/t/json-to-csv | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| JSON ↔ YAML (`json-yaml`) | #/t/json-yaml | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| JSON ↔ TOML (`json-toml`) | #/t/json-toml | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Clean CSV (`csv-clean`) | #/t/csv-clean | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| CSV column stats (`csv-stats`) | #/t/csv-stats | simple-engines-text.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | none seen | - |

## Tools: zip runner (2)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Create ZIP (`zip-create`) | #/t/zip-create | simple-engines-media.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | none seen | - |
| Open ZIP (`zip-extract`) | #/t/zip-extract | simple-engines-media.js | Ff 1280 L: result and bad input | none seen | - |

## Tools: hex runner (1)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Hex viewer (`hex-viewer`) | #/t/hex-viewer | simple-engines-media.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | none seen | - |

## Tools: crypto runner (9)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Are these files identical? (`file-compare`) | #/t/file-compare | simple-engines-text.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | none seen | - |
| Password generator (`password-gen`) | #/t/password-gen | simple-engines-text.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | none seen | - |
| Passphrase generator (`passphrase-gen`) | #/t/passphrase-gen | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| UUID generator (`uuid-gen`) | #/t/uuid-gen | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Secret key generator (`secret-key`) | #/t/secret-key | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Checksum (SHA-256) (`checksum`) | #/t/checksum | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Encrypt a file (`file-encrypt`) | #/t/file-encrypt | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Decrypt a file (`file-decrypt`) | #/t/file-decrypt | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Redact personal info (`redact-text`) | #/t/redact-text | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |

## Tools: dev runner (14)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Base64 encode / decode (`base64`) | #/t/base64 | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| URL encode / decode (`url-encode`) | #/t/url-encode | simple-engines-text.js | Ff 1280 L: result and bad input | see "Second pass" | yes |
| Link cleaner (`link-cleaner`) | #/t/link-cleaner | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| HTML entities (`html-entities`) | #/t/html-entities | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Hex, binary & Morse (`text-encodings`) | #/t/text-encodings | simple-engines-text.js | Ff 1280 L: result and bad input | see "Second pass" | yes |
| JWT decoder (`jwt-decode`) | #/t/jwt-decode | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Regex tester (`regex-tester`) | #/t/regex-tester | simple-engines-text.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | none seen | - |
| SQL formatter (`sql-format`) | #/t/sql-format | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| CSS & HTML minifier (`code-minify`) | #/t/code-minify | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Cron explainer (`cron-explain`) | #/t/cron-explain | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| chmod calculator (`chmod-calc`) | #/t/chmod-calc | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| IP subnet calculator (`cidr-calc`) | #/t/cidr-calc | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| HTTP status codes (`http-status`) | #/t/http-status | simple-engines-text.js | Ff 1280 L: result and bad input | see "Second pass" | yes |
| Number base converter (`number-base`) | #/t/number-base | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |

## Tools: design runner (10)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Color converter (`color-picker`) | #/t/color-picker | simple-engines-text.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | none seen | - |
| Contrast checker (`contrast-check`) | #/t/contrast-check | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Palette harmonies (`color-harmony`) | #/t/color-harmony | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Tints & shades (`color-shades`) | #/t/color-shades | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| CSS gradient (`css-gradient`) | #/t/css-gradient | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Box shadow (`box-shadow`) | #/t/box-shadow | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Glassmorphism (`glassmorphism`) | #/t/glassmorphism | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Fluid type clamp() (`css-clamp`) | #/t/css-clamp | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| PX ↔ REM (`px-rem`) | #/t/px-rem | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| SVG viewer & optimizer (`svg-optimize`) | #/t/svg-optimize | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |

## Tools: qr runner (3)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| QR code generator (`qr-code`) | #/t/qr-code | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Wi-Fi QR code (`qr-wifi`) | #/t/qr-wifi | simple-engines-text.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | none seen | - |
| Contact QR (vCard) (`qr-vcard`) | #/t/qr-vcard | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |

## Tools: calc runner (9)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Unit converter (`unit-convert`) | #/t/unit-convert | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| File size converter (`byte-size`) | #/t/byte-size | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Unix timestamp (`timestamp`) | #/t/timestamp | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Date calculator (`date-diff`) | #/t/date-diff | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Aspect ratio (`aspect-ratio`) | #/t/aspect-ratio | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Percent, discount & tip (`percent-calc`) | #/t/percent-calc | simple-engines-text.js | Ff 1280 L: result and bad input | none seen | - |
| Loan & compound interest (`loan-calc`) | #/t/loan-calc | simple-engines-text.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | none seen | - |
| Stopwatch & Pomodoro (`timer`) | #/t/timer | simple-engines-text.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | none seen | - |
| Random picker & dice (`random-picker`) | #/t/random-picker | simple-engines-text.js | Ff 1280 L: result and bad input; 390 L and 1280 D (result) | none seen | - |

## Tools: ml runner (6)

| Screen | How to reach | File | Looked at | Fault | Fixed |
| --- | --- | --- | --- | --- | --- |
| Transcribe audio or video (`ai-transcribe`) | #/t/ai-transcribe | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Upscale image (AI) (`ai-upscale`) | #/t/ai-upscale | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Split vocals and instruments (`ai-stems`) | #/t/ai-stems | simple-engine-wasm.js | Ff 1280 L: result and bad input | see "Second pass" | yes |
| Scan to searchable PDF (`apple-ocr-pdf`) | #/t/apple-ocr-pdf | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Scan to Word or Markdown (`apple-ocr-doc`) | #/t/apple-ocr-doc | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |
| Lift Subject / remove background (`apple-lift`) | #/t/apple-lift | simple-engine-wasm.js | Ff 1280 L: result and bad input | none seen | - |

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
