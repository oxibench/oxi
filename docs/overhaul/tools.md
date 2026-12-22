# Tools overhaul (area: `tools`)

Owner files: `site/simple-engines-text.js`, `site/simple-engines-media.js`, `site/simple-engines-pdf.js`,
`site/simple-engine-wasm.js`, `site/convert.js`, `site/convert.css`, `site/scripts/dev/tools-*.mjs`.

Baseline (2026-12-20, before any change): tools-text 1574/1574, tools-pdf 173/173, tools-media 362/362, tools-wasm 78/78.

## Audit (2026-12-20)

Every non-editor tool (143) opened in headless Chrome at 1440 px, "Try a sample" clicked, the primary action run,
status, results, options and console errors recorded, and a screenshot taken. No tool logged a console error.
Problems found, in priority order:

1. Engine tools named the output exactly like the input (`sample-video.mp4` → `sample-video.mp4`,
   `report.pdf` → `report.pdf` for Compress PDF, every audio edit). Two downloads collide and the user cannot tell them apart.
2. Split PDF: after loading a PDF the main button stayed disabled until pages were clicked; the most common wish
   (every page as its own PDF) needed a mode change. No way to save selected pages as separate files.
3. Trim audio / Trim video / Video to GIF: only a plain player and "Set start/Set end"; no picture of the file,
   no draggable range, no way to hear just the selection (competitors: waveform with handles).
4. Compress image: no file size goal ("under 200 KB"), the most asked-for compressor option.
5. Text encodings: its own sample ("Oxibench é") showed the warning "No Morse code for: É".
6. Resize image: no presets (social sizes) and no fit / fill choice for an exact box.
7. Watermark image: text only, fixed size and colour, three placements; no logo picture, no position grid.
8. Crop image: position by sliders only; no crop box to drag on the picture.
9. Watermark PDF: one grey diagonal text only. Competitors offer colour, position, tiling, a logo and "under the content".
10. Images to PDF: PNG screenshots were re-encoded as JPEG (blurred text, ringing); no "one PDF per image" (iLovePDF has "merge all images" on/off).
11. Grab a frame: the only way to choose the frame was the player's seek bar plus "Use current time"; no frame strip like the trim tools.
12. Compress PDF never touched photos in the browser: the `pdf` engine module has no JPEG codec (`W-PDF-NO-IMAGE-CODEC`), so a 1.8 MB photo PDF came back 1.8 MB at every setting. No one-click levels; a result larger than the input was handed back as is.
13. Page numbers: no mirrored ("outside") position for double-sided printing (iLovePDF and Acrobat offer it).
14. Merge PDF: the merged file has no bookmarks, so a long merge cannot be navigated by source file (Acrobat Combine and Sejda add one per file).
15. Audio tags: the fields start empty even when the file has tags, and a tag cannot be removed (empty fields are ignored).

## Done

| # | Change | Files | Verified by |
|---|---|---|---|
| 1 | Engine outputs get a suffix when they would carry the input's name (`-trimmed`, `-compressed`, `-clean`, `-faded`, `-normalized`, `-protected`, `-unlocked`, …); names in one result list are made unique (`a.webp`, `a-2.webp`). | `simple-engine-wasm.js` (`OUT_SUFFIX`, `withSuffix`, `uniqueName`) | tools-wasm pdf-compress, video-trim, video-compress, video-strip, audio-trim name checks |
| 2 | Split PDF: with nothing picked the button reads "Split into N PDFs" and makes one PDF per page (named `-page-1` …); new "Save each selected page as its own PDF" checkbox. | `simple-engines-pdf.js` (`TOOLS.split`) | tools-pdf split 37/37 (4 new) |
| 3 | Range strip for Trim audio, Trim video, Video to GIF: waveform (audio, decoded in the page) or a row of frames (video), two handles (drag, arrow keys ±0.1 s, Shift ±1 s, Home/End), drag the selection to move it, click to seek, a playhead, "Play selection" that stops at the end, a read-out ("0:00.5 → 0:01.5 · keeps 1.0 s of 2.0 s"). Handles, typed times and Set start/Set end stay in sync; the GIF length is capped at 60 s. | `simple-engine-wasm.js` (`makeRangeStrip`, `spec.range`) | tools-wasm 3 new cases (keys, typing, drag, result length; frame strip; GIF start/length) |
| 4 | Compress image: "File size goal" (50 KB … 2 MB, or custom KB). Binary search for the highest quality under the goal, then a smaller picture only if needed; the result says the quality and size used; PNG goes to WebP (keeps transparency), JPEG stays JPEG; already-small files are kept. | `simple-engines-media.js` (`compressToGoal`) | tools-media image-compress 7 new checks |
| 5 | Morse: É, À, Ä, Ç, È, Ñ, Ö, Ü have their codes; other accents fall back to the plain letter. | `simple-engines-text.js` | tools-text dev 2 new checks |
| 6 | Watermark image: Text or Picture (a logo, decoded once, any image type), colour with an automatic contrasting outline, placement Centre / Tiled / Position with a 3 × 3 position grid, Size (Auto or % of the picture), Angle, opacity up to 100 %. The old "Corner" choice is migrated to bottom right. | `simple-engines-media.js` | tools-media image-watermark 15/15 (5 new: position + colour pixels, picture without a file refused, logo at 25 % top left) |
| 7 | Resize image: size presets (Instagram, Story/Reel, YouTube thumbnail, X, Open Graph, LinkedIn banner, Full HD, 4K, app icon); for an exact box "Fill (crop)", "Fit inside (border)" or "Stretch"; the border can be a blurred copy of the photo, white, black or transparent; "Never make an image larger". | `simple-engines-media.js` (`drawResize`) | tools-media image-resize 18/18 (5 new, pixel checks) |
| 8 | Crop image: a crop box on the original (drag to move, corners to resize, arrow keys / Shift+arrows to nudge, rule-of-thirds lines), a Free ratio and 2:1, a read-out of the crop in pixels; zoom up to 800 %, sliders in 0.1 % steps so the box and the output agree to the pixel. | `simple-engines-media.js` (`cropRect`, `makeCropBox`) | tools-media image-crop 16/16 (5 new) |
| 9 | Watermark PDF: Text or Picture mark (any image, transparency kept as a soft mask, one shared image object); layouts Diagonal, Straight across the middle, Tiled, Header, Footer; colour picker with Grey/Red/Blue/Black presets (the old grey "tone" carries over); "Put it behind the page content". Non-Latin text still goes through the engine (Type0 font) for every layout but Tiled, where it is drawn as a picture and the page says so. | `simple-engines-pdf.js` (`stampPdf` colour/layout/behind/image, `pictureMark`, `textPicture`, `engineStamp` mapping) | tools-pdf watermark 35/35 (13 new: red fill operator, tile rows and columns, header position, behind order + engine read, tiled Cyrillic picture, picture refused without a file, picture read, picture XObject + SMask + rotation, preview, prefs remembered) |

| 10 | Images to PDF: PNG, GIF and BMP go in pixel-exact (FlateDecode RGB) unless "Keep … pixel-exact" is turned off; JPEGs stay byte-identical; new "Save as: One PDF / A PDF per image" (one result per image, named after it, Download all as .zip from the shell). | `simple-engines-pdf.js` (`buildPdfFromJpegs` takes `flateBytes`, `TOOLS.images`) | tools-pdf images 23/23 (4 new: inflated PNG pixels exact, per-image label + names + page counts, JPEG when the option is off) |
| 11 | Grab a frame: the range strip in one-point mode: a row of frames with one handle; click the strip, drag, or arrow keys (±0.1 s, Shift ±1 s) to pick the frame; the player follows; the Time field and the handle stay in sync. | `simple-engine-wasm.js` (`makeRangeStrip` `range.at`) | tools-wasm 1 new case (click 50 % → 1.5 s, Shift+→ → 2.5 s, typed 0.5 → handle, PNG result) |
| 12 | Compress PDF: levels Strong (96 DPI, 50 %) / Recommended (150 DPI, 75 %) / Light (300 DPI, 90 %) / Custom (shows the two old fields). After the engine pass, the page re-encodes the JPEG photos with the browser's codec (`recompressImages`): a content scan (q/Q/cm/Do, forms) finds the DPI each photo is drawn at; it is downsampled to the level's DPI (page size as the fallback bound, so never below it) and only replaced when ≥ 10 % smaller; RGB and grey only (CMYK left alone). The codec warning is dropped and the status says how many photos were re-encoded. A result not smaller than the input gives back the original, said plainly. | `simple-engines-pdf.js` (`imagePlacements`, `recompressImages`), `simple-engine-wasm.js` (`pdfLevel`, `spec.post`, `spec.keepSmaller`) | tools-wasm pdf-compress 4 cases (levels: 1.82 MB → 156 KB Strong / 1.36 MB Light, photo 1600 → 960 px = 96 DPI at its 10 in placement; no gain → original byte-identical; damaged JPEG left alone) — the levels case failed before (all levels 1.82 MB) |
| 13 | Page numbers: Position "Outside": right on odd pages, left on even ones, with a one-line explanation. Non-Latin formats (engine path, which counts by selection) are refused with a reason instead of placing numbers wrongly. | `simple-engines-pdf.js` (`stampPdf`, `TOOLS.stamp`) | tools-pdf numbers 17/17 (3 new: hint, x of 4 pages, non-Latin refused) |
| 14 | Merge PDF: "Add a bookmark for each file" (on by default): a flat outline, one entry per file named after it, pointing at its first page; the reader opens with the bookmarks panel. | `simple-engines-pdf.js` (`assemble` `outline`, `mergePdfs` `titles`, `TOOLS.merge`) | tools-pdf merge 34/34 (2 new: titles and target pages c→1, a→2, b→4; none when off); the engine still reads the result |
| 15 | Audio tags: on load the engine reads the file's tags (`audio.tags`) into the fields ("3 tags read from the file…"); only changed fields are written, and clearing a filled field removes that tag; running with no change says "Nothing changed". A field typed into during the read keeps what was typed. | `simple-engine-wasm.js` (`spec.prefill`, `prefill()`, `audio-tags` job) | tools-wasm 1 new case (tags shown, no-change refused, artist removed + album added, others kept) |

## Verification (2026-12-21, full runs on port 8320)

tools-text 1576/1576 (baseline 1574), tools-pdf 199/199 (173), tools-media 383/383 (362), tools-wasm 86/86 (78).
Test-only updates: the wasm edge check for opening Clean PDF with a file now expects `report-clean.pdf`; the wasm
1440 rail check waits for the shell's ResizeObserver to set `.is-rail`.

## Left / ideas

- Compress PDF re-encodes JPEG photos only. Photos stored losslessly (Flate RGB) and CMYK JPEGs are left as they are; the engine would do both if the browser's `pdf` module carried the JPEG codec (an engine/build change, not in this area).
- Watermark PDF: tiled text outside Latin-1 is a picture (not searchable). The engine's `pdf.watermark` has no tiled layout.
- Page numbers: Outside works for Latin text only (the engine numbers by selection order and has no mirrored position).
- Catalog descriptions in `simple-catalog.js` (shell-owned) are out of date for Watermark image ("text … once or tiled"), Crop image ("zoom and position"), Watermark PDF ("Stamp text") and Compress PDF.

## 2026-12-22

- New tool: Extract images from PDF (`pdf-images`). JPEGs come out byte for byte; RGB, grey, CMYK, indexed and 1-bit images
  become PNG with their soft mask. JBIG2, CCITT and other unusual formats are counted and reported, not guessed.
- Rotate PDF: each page has its own turn buttons.
- Trim video refuses to run when nothing is cut.
- Date calculator: add or subtract days. Photo filters: Brighter, Darker, More contrast.
- Fixed for browsers without canvas filters (Safari): Photo filters saved the picture unchanged, because the check for
  support always said yes. The pixel fallback also ignored each filter's strength. Tested by removing
  `CanvasRenderingContext2D.prototype.filter` in Chrome, not in Safari itself.
