# Design review of the Simple shell (2026-12-17)

A fresh-eyes audit of Simple mode after the shell rebuild. I took screenshots with headless Chrome for Testing:

- **Pages (31):** home, All tools, Images category, Recent and Favourites (with seeded data), search, the palette (empty and with "pdf" typed), 20 tools, the four editors and Convert anything.
- **Viewports:** 1440 and 390 px for every page, plus a sweep at 320, 768 and 1024 px, all in light and dark.

The screenshot names below (`page-width-theme`) refer to that set. The screenshots were temporary and have been deleted. To regenerate them, run `site/scripts/dev/shell-shots.mjs` or the audit loop described under "How this was checked".

Each finding lists the problem, the evidence, the fix and its status. P1 is a visible defect or a strong "generated" tell, P2 hurts polish or clarity, P3 is a nice-to-have.

## P1

1. **Every tool in a category had the same icon.**
   - **Problem:** The Images page showed 17 identical picture glyphs, and Popular tools showed four identical PDF glyphs. Cards could only be told apart by reading them. This was the strongest "template" tell in the product.
   - **Evidence:** `cat-image-1440-light`, `home-1440-light`.
   - **Fix:** A set of about 60 verb glyphs on the same 16 px stroke grid as the category icons: merge, split, compress, crop, rotate, lock and unlock, scissors, waveform, braces, dropper and so on. Each one keeps the category tint. `TOOL_GLYPH` in `simple.js` maps tool ids to glyphs, and `OXI_SHELL.toolIcon(tool, size)` exposes them. The glyphs are used on cards, the tool header, "Jump back in", About → related tools, "Use in…", the home file card and the palette. **Fixed.**
2. **A disabled primary action looked broken.**
   - **Problem:** With no file yet, "Compress" or "Convert" was a 55 %-opacity accent button. In light mode it was salmon. In dark mode it was brown with dark text, at about 2:1 contrast. It read as a rendering bug.
   - **Evidence:** `t-image-compress-1440-light`, `t-image-compress-390-dark`, `convert-1440-light`.
   - **Fix:** The disabled `.sx-act` is now a neutral elevated button with tertiary text. The busy state still uses the accent. **Fixed.**
3. **Text was clipped mid-sentence everywhere.**
   - **Problem:** Card descriptions were cut at two lines ("in the order you…"). Category descriptions were cut at one line ("Merge, split, compress, protect…"). Studio blurbs were cut too ("shapes an…"). The cards had room for more.
   - **Evidence:** `home-1440-light`, `cat-image-1440-light`.
   - **Fix:** Cards now clamp at three lines and categories at two. The Studio cards use short copy written for the card (`STUDIO_BLURB`). **Fixed.** A few long catalog descriptions still clip at three lines. The real fix is a `short` field in `simple-catalog.js`, which the shell does not own.
4. **The options rail was cut off at the bottom of the window.**
   - **Problem:** The sticky rail had `max-height` and an inner scroll, so About and Related ended in a hard cut with no scroll cue. Scrolling the page never revealed them.
   - **Evidence:** `t-image-compress-1440-light`.
   - **Fix:** The rail stays sticky only while it fits the window. A ResizeObserver sets `.is-tallrail`, and a taller rail then scrolls with the page. **Fixed.**
5. **The home hero showed a hard-edged tinted box on phones.**
   - **Problem:** The glow was a fixed 1000 px wide and clipped by the hero, so a tinted rectangle with straight edges sat behind the headline at 390 and 320 px.
   - **Evidence:** `home-390-light`.
   - **Fix:** The glow width is now `min(1000px, 100%)`, so it fades out inside the hero. **Fixed.**

## P2

6. **"Local only" was said five times on one screen.**
   - **Problem:** The nav pill, the sidebar footer, the drop-zone line, the trust strip and the page footer all said it. DESIGN.md §1.5 says to say it once per screen, quietly.
   - **Evidence:** `home-1440-light`.
   - **Fix:** The sidebar footer is hidden from 1280 px, where the nav pill shows. Below that, the footer is the only "local" cue in the chrome. **Fixed.** The trust strip at the end of home stays because it carries the Developer mode and Desktop app links.
7. **Hero type was set too tight.**
   - **Problem:** At 52 px with `-0.04em` tracking, the letters in the headline touched. The lede also left one word alone on the last line.
   - **Evidence:** `home-1440-light`.
   - **Fix:** Tracking is now `-0.03em` with `text-wrap: balance`, and the lede is shorter. **Fixed.**
8. **The palette was noisy and missed favourites.**
   - **Problem:** Every row under the RECENT heading also had a "Recent" tag, and every Studio row had a "Studio" tag. Favourites did not appear when the palette opened. Matches were drawn as heavy orange boxes.
   - **Evidence:** `palette-1440-dark`, `palette-q-1440-light`.
   - **Fix:**
     - With an empty query, the palette now shows a Favorites group, then Recent without the favourites.
     - Rows show their category tag, and the redundant group tags are gone.
     - `mark` is now accent text with a soft underline instead of a box.
     - Back and forward close the palette. Before, it stayed open over a page that had changed.

     **Fixed.**
9. **Convert anything showed an empty "Results" panel.**
   - **Problem:** Before any file was added, the page showed an empty "Results" panel under an empty "Convert to" panel.
   - **Evidence:** `convert-1440-light`.
   - **Fix:** `ctx.output()` now keeps a section hidden while its body has no text and no media or controls. It reappears when content arrives and hides again when the tool clears it. This applies to every tool. **Fixed.**
10. **A select label was truncated.**
    - **Problem:** Compress image showed "Smart: JPEG stays JPEG, others beco…".
    - **Evidence:** `t-image-compress-1440-light`, `t-image-compress-390-dark`.
    - **Fix:** The label is now "Auto (JPEG stays JPEG, else WebP)", which fits at 320 px. **Fixed** in `simple-engines-media.js`.

## P3 (quality of life)

11. **There was no undo for clearing the home file card.**
    - **Problem:** The × on the "what can I do with this file" card threw the analysed file away with no way back.
    - **Fix:** It now shows a toast with Undo, which re-opens the same files. **Fixed.**
12. **Recent could not be cleared.**
    - **Problem:** The Recent page had no way to clear history.
    - **Fix:** Recent now shows "Kept only in this browser" and a "Clear history" button, with an Undo toast. **Fixed.**
13. **Search ranking is not ideal.**
    - **Problem:** Typing "pdf" puts PDF editor and PDF to Word above Merge PDFs, which is the most used PDF tool. It is acceptable, but popularity could weigh more for one-word queries.
    - **Status:** Not changed, because `shell/formats.js` search scoring is shared with the tests.
14. **Long catalog descriptions.**
    - **Problem:** Some descriptions are written like marketing ("vector SVG — unlimited, …") and still clip in cards.
    - **Fix:** Add a `short` field to the catalog for cards.
    - **Status:** Not changed, because the catalog is outside the shell.
15. **Home layout pattern.**
    - **Problem:** The page follows the familiar pattern: centred hero, then drop box, then grids.
    - **Status:** It works because the drop box is the product. I kept it and made it more distinctive through the per-tool icons and better copy instead of a redesign.

## What already works well

These were checked and need no change:

- Focus rings are visible on cards and controls (`:focus-visible` uses the accent with a 2 px outline).
- Reduced motion turns off all animation.
- There is no horizontal overflow at any width tested.
- The pages logged no console errors.
- The editors share one top-bar anatomy and have a good empty state with blank-canvas presets.
- The home file card answers "what can I do with this file": format facts, Convert to chips, best tools, multi-file tools and the editors.
- Undo is offered when un-favouriting.
- Options are remembered per tool, and there is a Reset entry in the ⋯ menu.

## How this was checked

- **Screenshots:** a CDP loop over the pages and viewports above, using `shell-cdp.mjs` and launching Chrome with `--mute-audio`. Each page is a full reload, with Recent and Favourites seeded in localStorage. Before/after pairs were taken for every fix listed as fixed.
- **Overflow:** the `overflow()` check from `shell-cdp.mjs` at 320, 390, 768, 1024 and 1440 px.
- **Tests:** `shell-check`, `shell-ctx`, `shell-editor`, `tools-media` and `tools-pdf` were re-run after the changes. The results are in the final report.
