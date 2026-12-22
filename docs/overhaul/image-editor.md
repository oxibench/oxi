# Image editor overhaul (2026-12-20)

Owner files: `site/editors/image.js`, `image-worker.js`, `image.css`, `heic-decode.js`, `site/scripts/dev/image-editor-*.mjs`.

## Baseline
- `image-editor-pro` 162/163 (only the wall-clock check failed, with the screenshot run on the same machine).

## Audit (hands-on, 1440 and 390 px, dark and light): prioritised problems and gaps
1. No layer effects. Only text has a shadow and an outline; photos, cut-outs, shapes and drawings have none (no sticker outline after Remove background, no drop shadow on a product shot, no glow).
2. Text: no curved text, no underline / strikethrough / all caps, no one-click text styles (Canva's Shadow, Lift, Hollow, Splice, Neon, Pill).
3. Shapes: only rectangle, ellipse, line, arrow. No triangle, polygon, star, heart, speech bubble; no dashed outlines.
4. Crop has only generic ratios; no social sizes (Instagram, Story, YouTube, Facebook cover, X header, LinkedIn banner, Pinterest) and no "crop to exact pixels".
5. No rulers or guides (Photopea has both); snapping only to the canvas and other layers.
6. Export: no target file size ("under 500 KB"), no presets for common jobs, no trim of transparent edges.
7. Shortcut gaps against Photoshop: number keys for opacity, ⌘[ / ⌘] to arrange, ⌘⇧N new layer, ⌘R rulers, ⌘; guides, Alt+Delete fill, Tab to hide panels.
8. "From selection" button label is cut off ("From selec…") in the layer mask section at 1440 px.
9. Accessibility: to check tool buttons, canvas label, layers list keyboard use.
10. 24 MP performance with the new effects to verify (open, slider, export).

## Done
New suite `site/scripts/dev/image-editor-design.mjs` (sections: effects text wrap shapes crop guides export keys fonts layout hostile phone).

1. **Layer effects** on photos, cut-outs, shapes, drawings (text gets the glow): drop shadow, outer glow, outline, plus one-click looks (Sticker, Soft, Lifted, Hard, Glow, Outline). Rendered in `compose` (`drawWithFx`), so preview, export, merge and flatten all show them; they follow the layer's alpha (masks, removed backgrounds), take the layer's opacity and blend mode, scale with Resize and crop-to-size. Over 64 MP of effect area the layer is drawn plain. Checks: `effects` section.
2. **Text**: Curve (−100…100 %, multi-line arcs, alignment), underline, strike-through (straight or along the arc), all capitals (the typed text is kept), hollow letters, 8 one-click text styles (Plain, Shadow, Lift, Hollow, Splice, Outline, Neon, Pill). Checks: `text` section.
3. **Shapes**: triangle, polygon (3–12 sides), star (3–20 points, inner size), heart, speech bubble; corner radius on all straight-edged shapes; solid, dashed, dotted outlines and lines. Checks: `shapes` section.
4. **Crop to a size**: 22 social, print and screen presets; the frame takes the ratio and Apply resizes to the exact pixels (one history step, "Crop to Instagram portrait"); warns when it will enlarge. Checks: `crop` section.
5. **Rulers and guides**: ⌘R rulers with a pointer mark; drag a guide out, move it with the Move tool, drop it on a ruler to remove; guides snap to the canvas and layers, layers snap to guides; ⌘; hides them; Clear guides; guides live in the document and follow rotate, flip, crop and resize. Checks: `guides` section.
6. **Export**: presets (Web, Email, Social, Print, Cut-out), Long side size mode, Limit the file size (binary search on quality, highest quality that fits, says when even quality 1 is over), Trim transparent edges. Checks: `export` section.
7. **Photoshop-style shortcuts**: ⌘S opens Export (with a one-time note that the work is saved in the browser by itself), ⌘C copies the selection, the selected layer alone or the whole picture, ⇧⌘C copies merged, ⌘] / ⌘[ and ⇧⌘] / ⇧⌘[ arrange layers, number keys set opacity (two quick digits for an exact value; with the brush they set brush opacity), Alt+Delete fills the selection with the brush colour, ⌘R rulers, ⌘; guides. Help lists them. Skipped on purpose: Tab to hide panels (it would break keyboard focus moving through the page) and ⌘⇧N (the browser takes it). Checks: `keys` section.
8. **Cut-off labels**: "From selection" (layer mask) and "Teal & orange" (filter gallery) were truncated; fixed in CSS. A scan of every panel for cut-off button and label text, and for controls without a name, now runs at 1440 px and 390 px. Checks: `layout` and `phone` sections.
9. **Accessibility and touch**: every control in the text and shape panels has a name; the style toggles report `aria-pressed`; shape-kind buttons were 37 px wide on a phone, now at least 40 px (checked with the effect looks, text styles and style toggles). Checks: `layout`, `phone` sections.
10. **24 MP performance with effects** (`image-editor-large`, new section). Measured first: on a 6000 × 4000 photo with a stickered star and a glowing heading, an effect slider frame took about 2.2 s, moving the layer 2.1 s a frame, and the full-size export 49.5 s. The outline was up to ~230 full-area copies at export. Now:
    - wide outlines come from a Euclidean distance transform (cost independent of the width, exact round corners); narrow ones (≤ 3 px) keep the few copies;
    - the live preview keeps each text and shape layer's finished effect picture, so moving it only redraws it (checked identical to a fresh render);
    - while an effect slider is dragged, large effects are drafted at half resolution, full quality on release.
    Result on the same (heavily loaded) machine: export with effects 2.8–4.6 s; moving the layer ≈ one plain frame (148 ms vs 152 ms); an effect slider frame about one plain frame. The checks compare with a plain recompose measured at the same moment, so they hold on a busy machine.
11. **Your own fonts**: "Add a font…" in the text panel (or drop a .ttf / .otf / .woff / .woff2 file on the picture). The font is used on the selected text (one history step), listed in the font menu, used by exports, and kept in a small font library in the browser for next time. Broken files and files over 20 MB give a clear message and change nothing. The check builds a TrueType font in code whose letters are solid blocks and confirms the export draws with it. Checks: `fonts` section.
12. **Text that wraps at a set width** (Canva text boxes, Photoshop paragraph text): "Wrap lines at a set width" and a Box width slider in the text panel; text layers now have left and right handles that set the wrap width (the size stays, the top edge stays put), while corner handles scale the size and the wrap width together. Words longer than the box break inside it; on-canvas editing wraps at the same width; resize and crop-to-size scale the width. Found and fixed while checking: a line that overflowed only by its trailing space started the next line with a space. Checks: `wrap` section.

## Not done (and why)
- Multi-select (several layers moved or aligned together) and layer groups: the selection is a single layer throughout the editor; changing that touches most tools and is a round of its own.
- Ready-made design templates were skipped in this round; built in round 3 below, drawn entirely by our own code.

## Verification (2026-12-21, after the last change)
- `image-editor-design` (new): 172/172, 74–163 s depending on machine load.
- `image-editor-pro` 163/163, `image-editor-features` 127/127, `image-editor-touch` 34/34, `image-editor-e2e` all passed, `image-editor-shell` 26/26.
- `image-editor-large` 30/30 (6 of them new: effects on a 24 MP photo). On this shared, heavily loaded machine its older SwiftShader slider checks (Vignette, Grain, Levels, < 200 ms) sometimes miss. The editor from before this round misses them the same way (Vignette 622 ms in one run), so the misses are load, not a regression.

## Round 2 (2026-12-22): several layers, align, groups

- Select several layers with Shift-click, ⌘-click, a marquee or ⌥⌘A; move, nudge, resize and turn them as one.
- Align to each other or to the canvas; distribute evenly.
- Layer groups: a click picks the group, ⌘-click one member; collapse, hide, arrange, drag in and out, export a group.
- Undo gives back the selection the undone edit acted on.
- Suite: `image-editor-r2.mjs` (multi 23, align 8, groups 20).
- The four items left open here (templates, history thumbnails, several sizes, batch) are built in round 3 below.

## Round 3 (2026-12-22): templates, history thumbnails, several sizes, batch

New files, loaded at idle after the editor starts (and so cached for offline use then): `editors/image-templates.js`, `editors/image-studio.js`.

- **Templates** (19): from the empty screen, the New canvas dialog and the menu. Social, video, banners, print and invitations. Each is data drawn with the editor's own text, shape and effect layers: no third-party images, fonts, logos or brand names. Previews are rendered from the same data. Photo frames ("Drop your photo here") are filled by a drop, a paste or the picker, cropped to fit; the panel can zoom and move the photo inside the frame, from the kept original.
- **History thumbnails**: at most 96 px, made in idle time from the already composed preview, never during a gesture, freed with their step (80 steps, under 3 MB). On a 24 MP photo one costs about 26 ms of drawing on the software GPU.
- **Export several sizes**: presets and custom sizes, Fit (with a chosen colour around) or Fill per size, JPEG, PNG or WebP, one ZIP, progress and Cancel.
- **Batch edit pictures**: applies the open picture's adjustments, filter and watermark text, shape or logo layers (kept at the same corner, scaled to each picture's short side), with optional crop and resize, to many files, one at a time. One result line per file; a broken file does not stop the rest; Cancel saves nothing.
  - Not carried over: brush strokes, retouching, masks, redactions, selections, guides, camera data.
- ⌘S now uses the shared wording of the other editors.

### Limits
- The ZIP writer stores without compressing (pictures are already compressed) and stops at 4 GB or 65 000 files.
- Batch and several-size ZIPs are built in memory before they are saved.
- Text in templates uses system fonts, so line widths differ a little between computers; text shrinks to fit its box.
- On a phone the "Add your photo" button can cover the bottom edge of a tall design until the frame is filled.

### Verification
- `image-editor-r3.mjs` (new): 65/65, about 2.5 minutes. Sections: templates frames history sizes batch phone.
- `image-editor-r2` 49/49, `pro` 163/163, `design` 172/172, `features` 127/127, `shell` 26/26, `e2e` all, `editors-early-drop.mjs image-editor` 7/7.
- `image-editor-touch` 34/34. Before this round's changes one pinch check failed once (picture point moved 46 px); it passed on the run after them.
- `image-editor-large`: 30/30 on the new code in one run. Under heavy machine load the SwiftShader slider checks (Vignette, Levels, < 200 ms) miss; alternating runs show the previous `image.js` missing them the same way (Vignette 343 ms) and matching timings otherwise.

## Used-state fixes (2026-12-22, Firefox)

Found by using the editor (scrolled, zoomed, long names, small window). Checks: `site/scripts/dev/used-states.mjs`.

- Scrolling, dragging or shrinking the window can no longer push a zoomed picture off the stage.
- Each copy of a layer gets its own name; the layer buttons fit one line; export preset text is not cut off; the unexplained "engine" label is gone.
