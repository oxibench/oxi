# Shell overhaul (area: `shell`)

Owner files: `site/index.html`, `app.js`, `boot.js`, `offline.js`, `simple.js`, `simple.css`, `styles.css`,
`simple-catalog.js`, `shell/*`, `editors/frame.*`, `editors/loader.js`, `coi-sw.js`, `DESIGN.md`, shell test scripts.

## Audit (2026-12-20, before changes)

Screenshots at 390, 768, 1280 and 1920 px in both themes (home, All tools, a category, five tool archetypes,
the home file card, palette, shortcuts, empty states). Baseline suites: shell-check, shell-ctx, shell-editor,
shell-smoke all pass. JellyKit's domain does not resolve (checked), so the comparison is with Smallpdf,
iLovePDF, 123apps and Raycast-style palettes.

Prioritised problems, with evidence:

1. **All tools: a wall of 25 format chips and no way to narrow the grid in place.** At 1280 px the filter bar is
   three rows of chips (`All`, `No file needed`, `Image`, … `Encrypted 1`); on phones there is no category
   navigation on this page at all (the sidebar is a drawer). Best-in-class hubs put a filter field over the grid.
2. **Studio on home shows 5 of the 7 studio tools**: the spreadsheet and document editors are missing
   (`STUDIO` in `simple.js`), so two whole editors cannot be discovered from home.
3. **Studio cards: the "Open editor" links do not line up** when the blurbs wrap differently (Image editor's
   link sits 18 px lower than its neighbours at 1280 px).
4. **Spreadsheet and document editors share the generic pencil glyph** (palette, cards), against DESIGN.md
   ("never show a grid of identical icons").
5. **Phone: "Jump back in" chips run into the screen edge** (first chip at x = 0 at 390 px): the scroller snaps
   its first chip to the edge instead of the 16 px gutter.
6. **Home file card, "Convert to" chips repeat themselves** ("PDF PDF", "BMP BMP", "WEBP WebP"), and the dot
   that marks lossy targets has no legend.
7. **Home file card, "Best tools" wrap into ragged rows** of different widths (phone especially).
8. **A disabled primary button is a faded accent** (`.btn:disabled { opacity: .5 }`; JSON formatter's Copy
   before input), against DESIGN.md ("Not ready: neutral grey, never a faded accent").
9. **Browse by category repeats Studio and leaves an orphan card** (13 categories in a 3-column grid), right under
   the Studio section.
10. **Card titles: the "New" badge drops onto a line of its own** under long names ("Image to SVG (Vectorize)").
11. **Theme: only light/dark.** Once toggled, the app never follows the system again; there is no "System"
    choice, and the change is an abrupt flash.
12. **No in-place search on phones' home** besides the small nav icon (checked; low priority).

## Work log

(newest first)

### Round 3 (2026-12-20): re-audit at 768 and 1920, error and success states

Problems found in the second audit, each with a check in `shell-ux.mjs` that failed before the change:

13. **One long card padded every row of a list.** `grid-auto-rows: 1fr` made all 26 "png" results 135 px tall
    because "Lift Subject / remove background" wraps; most need 96. Rows now take their own tallest card; home's
    Popular block (12 fixed cards) keeps equal rows.
14. **Error icon floated halfway down a long message** (centred on a 4-line JSON parse error on phones). The icon
    and spinner now sit on the first line.
15. **The left edge jumped 40 px between a list and a tool** at ≥1560 px (lists 1240 px wide, tools 1320 px).
    Every page is now 1320 px at most.
16. **Popular tools then ended in an orphan row** (5 columns × 12 cards at 1920). Popular uses 4, 3 or 2 columns only.
17. **Recent had only "Clear history".** Each Recent card now has a remove (×) beside the star, with Undo
    (restores the same position) and focus moving to the next card. The empty Recent state shows a clock, not the
    favourites star.
18. **The shortcuts list (`?`) didn't mention the arrow keys** between cards; it does now.
19. **Search knew format synonyms but not verbs.** "merge" missed Images to PDF and the audio editor ("combine",
    "join"); "stitch" found nothing; "lock pdf" put Unlock PDF first ("lock" sits inside "unlock"); "delete pages"
    led with Add page numbers. `shell/formats.js`: a small verb-synonym table (a synonym scores below a direct
    match), a match inside a word counts less than one at a word start, and a "delete / reorder pages" phrase →
    PDF editor, Split PDF. The sweep's curated list gains these 4 queries (115/115 pass).

Test fixes: `editor-frame.mjs` accepts the image editor's own ⌘S wording ("…saved in this browser as you go");
`qa-sweep.mjs` waits for entrance animations to finish before its contrast audit. A result row caught mid-fade
(qr-vcard at 320 dark) had read as 1.5:1 contrast.

### Round 2 (2026-12-20)

- **Sidebar "Pinned":** up to 8 favourite tools under Favorites, with the open tool marked; "All N favorites" when
  there are more. Pressing `f` on a tool page pins or unpins it live. `simple.js` (`renderSidebar`).
- **Arrow keys move between cards** in the list grids and Popular by geometry (↓ the card below, → the next one in
  the row); ↑ from the top row returns to the filter field. Cards scroll into view clear of the sticky header.
- **Phone palette has a Cancel button** (the Esc hint means nothing on a touch keyboard).
- **Category chips stay on one scrolling row up to 900 px** (they wrapped to three rows on tablets).
- **Studio no longer shows 7 "New" badges** (a badge on everything marks nothing); `simple-catalog.js`.
- **Cards opened with a preset say so:** "Opens with JPG picked" under converter shortcuts.
- **overflow.mjs** clicked a link text that no longer exists ("All 124 tools"); it now opens `#/tools` directly,
  takes `BASE`, deletes its temp profile and exits 1 when a page overflows.
- DESIGN.md: Home, List pages, Sidebar, Theme sections; palette ranking and phone Cancel; "Not ready" covers every
  disabled primary.

Audited the success state of a process tool (Compress image, 1440 light) and a multi-file tool (Merge PDFs, 390
dark): result header, file row, Download / Use in… and the phone's sticky Download / Run again bar line up; no change
needed.

### Round 1 (2026-12-20)

- **Home Studio shows all 7 studio tools** (adds Spreadsheet and Document editors, with their own pictures). Even rows:
  4 columns (converter 2 wide + 2, then 4), 3 columns (converter full width, then 3 + 3) or 2 on phones. The body of
  each card fills it, so every "Open editor" link sits on one line. `simple.js` (`STUDIO`, `studioArt`), `simple.css`.
- **Own glyphs for the spreadsheet and document editors** (`G.sheet`, `G.doc` in `simple.js`).
- **Browse by category leaves out Studio** (its own section is just above): 12 cards, no orphan in 2, 3 or 4 columns.
- **Card titles:** the "New" badge stays beside the first line of the name (`.sx-card__n` wraps on its own).
- **Disabled primary buttons are neutral grey** at full opacity, never a faded accent (`.btn--primary:disabled`).
- **Home file card:** "Convert to" chips show the format once (`PDF`, `DOCX Word`, `SVG vector`), the lossy dot has a
  legend line, the suggested tools sit in even columns (one full-width column on phones).
- **Phone:** "Jump back in" starts at the 16 px gutter (`scroll-padding-inline`).
- **All tools and category pages: a filter bar.** A field that narrows the grid as you type (same ranking and
  highlighting as search, "5 of 150 tools", Esc clears, ↓ / Enter go to the first card), category chips on All tools
  (one scrolling row on phones), a "Takes …" select instead of 25 format chips, and the sort. The state is kept per
  list, so Back returns to the narrowed list. Empty result: Clear filters and "Search all tools for …".
- **Theme follows the system** until the user picks one, live when the OS switches; the button still toggles and saves;
  a 260 ms cross-fade where View Transitions
  exist (none with reduced motion). `app.js` (`window.OXI_THEME`), `styles.css`.
- **Palette:** an action whose words all match ("match system", "dark mode") ranks above tools that match only some.

Verified by the new suite `site/scripts/dev/shell-ux.mjs` (34 checks, about 25 s): every check that covers the items
above failed on the code before the change (run against a copy of HEAD) and passes now. shell-check 31/31 still passes.

---

# Round 2 (overhaul round 2, 2026-12-21): the first five minutes

Audit as a first-time visitor at 1440×900 and 390×844, light and dark (home, All tools, a category, search, a process
tool, a live tool, Recent, Favorites, the home file card, the drop overlay, the palette, error state of a broken PDF),
plus CDP probes (focus after navigation, tab order, landmarks, live regions, card sizes) and `perf-check` (baseline:
cold LCP 412 ms, TBT 37 ms, CLS 0.006, all within budget). Ranked by how much each one hurts a first visit:

1. **Keyboard / screen reader: opening a card leaves focus on `<body>`** and nothing announces the new page (probe:
   Enter on a Popular card → `document.activeElement` is BODY). Keyboard users start over from the top of the page.
2. **"Skip to content" lands before the 18-link sidebar** (`#main` wraps the sidebar), so it skips nothing.
3. **After a file is dropped on home, the full-size drop zone stays above the file card**: on a phone the card starts
   1.3 screens down, under a box that still says "Open any file". The file is the hero once it is in.
4. **No search field on the phone home page** (the nav has only a 36 px icon). (request)
5. **The search results page has no field to refine the query** (any width): to change "jpg" to "jpg to pdf" you start
   over from the palette.
6. **47 catalog descriptions are stale or wrong** (Watermark image, Crop image, Watermark PDF, Compress PDF, Images to
   PDF and 42 more: `json-format` promised minify, `image-filters` brightness/contrast, `image-pixelate` faces,
   `date-diff` "date + N days", none of which exist; two editors' blurbs ran to 150–170 characters). (request)
7. **Theme is a two-way toggle**; "match my system" is only in the palette. (request: light / dark / system menu)
8. **A mistyped tool link (`#/t/pdf-compres`) dumps you on All tools** with a toast; the closest tool is not offered.
9. **No type or spacing tokens**: `simple.css` uses 21 font sizes (12.5, 13.5, 14.5, 15.5, 10.5, 17, 19, 22, 26 px…),
   about 30 hard-coded radii (6, 7, 10, 14 px) and hard-coded transition times, against DESIGN.md §2.
10. **Layout shift on every load**: the sidebar's "For developers" button moves down when the nav fills
    (perf-check: shift 0.0058 on `.sx-side__dev`, every run, cold and warm).
11. **Simple-mode footer is the developer site's footer**: three columns of Architecture / Engine API / CLI links,
    587 px tall on a phone, on every page.
12. **Installable but never offered**: the PWA manifest and service worker are there, but nothing says "Install".
13. **Phone Popular tools: 12 cards of 126 px that show only a name** (796 px of mostly empty boxes).
14. **Recent cards squeeze the description to 131 of 269 px** (space reserved for the star and × even when hidden).
15. **The home file card's whole content is an `aria-live` region**: a screen reader reads 30+ chips and tools on a drop
    instead of one summary line.
16. **⌘S wording differs between the frame and the image editor** ("Saved in this browser. Export to get a file." vs
    "Your work is saved in this browser as you go. Export makes a file."). (request)
17. **Home Popular shows "New" on 6 of 12 cards** for a first-time visitor (a badge on everything marks nothing).
18. **Search with no match is a dead end** on phones (check below).
19. **Theme change has no visible state in the nav for "system"**: the icon shows sun/moon only.
20. **No landmark for the page content**: the view (`#sx-view`) is a plain `div` inside `main` with the sidebar, so
    "jump to main" in a screen reader lands on the sidebar too.

## Work log (round 2)

### Round 3 (2026-12-22): the rest of the list

- **6, done.** All 150-odd tools were opened in headless Chrome, their controls and results dumped (samples run where
  there is one; editors: toolbar), and compared with their blurbs; doubtful ones checked in the code. Reworded (22):
  image, video, audio, PDF, spreadsheet and document editors; Compress image; Resize image; Remove solid background;
  Excel to CSV; Open ZIP; Hex viewer; Open 7z; Checksum; Redact personal info; Compare text; Extract emails & links;
  JWT decoder; Unit converter; Aspect ratio & DPI; Percent, discount & tip; Stopwatch & Pomodoro. No card outside the
  `apple` category is cut off at 1440 px. The `apple` category was another builder's and was not reviewed.
  Still wrong, and not a blurb: the *name* "Aspect ratio & DPI" (the tool has no DPI), and "Open 7z / RAR-free
  archives" reads oddly.
- **9, done.** The last literal radii and durations in `simple.css` are tokens (`--radius-2xs`, `--dur-spin`, …,
  `--fs-7`), same values.
- **10, done.** The sidebar foot and "For developers" are invisible until `html.sx-ready`, so they are first painted
  in place. CLS 0.000 cold and warm (was 0.006).
- **11, done.** Short Simple-mode footer (93 px at 1440, about 180–230 px on a phone, was 587). `index.html`, `simple.css`.
- **12, done.** Install offer in the footer (`boot.js`, `offline.js`). See DESIGN.md.
- **16, done** (nothing to change): all six editors answer ⌘S with "Saved in this browser. Export to get a file."
  The image editor also opens Export on ⌘S, which the others do not.
- **18, done.** No match leads to the closest or popular tools, Clear search and All tools (page and palette).
- **20, done.** `#sx-view` is the `<main>`; the sidebar is outside it.

Checks: `shell-r3.mjs` (37 checks, about 1 min).

Done (2026-12-22): 1, 2, 3, 4, 5, 7, 8 (a mistyped link searches only when a name or tag really matches, score 8 and up),
13, 14, 15, 17, 19. Checks: `shell-ux`, `shell-check`, `shell-ctx`, `shell-editor`.

- 6, partly: the descriptions the audit named were compared with what the tools do. Where the promise was good and
  small, the tool gained it (Date calculator adds days, Photo filters has brighter / darker / more contrast); the others
  were reworded. "Blur a face" now leads to the Image editor (Pixelate works on the whole picture only). The rest of the
  47 were read once more, but not tried one by one.
- 9, partly: font, radius and spacing tokens exist and `simple.css` uses them for most sizes; some one-off values remain.
- Left: 10 (sidebar shift), 11 (developer footer on phones), 12 (offer to install), 16 (⌘S wording), 18, 20 (landmark).
