# Oxibench web app: design system and layout contract

Everyone who touches `site/` follows this file. It exists so that 150 tools and the editors look and
behave like one product. When this file and the code disagree, fix the code or update this file in
the same change.

## 1. Principles

1. **One predictable layout per kind of screen.** A user who has used one tool knows where the
   input, the settings, the main button and the result are in every other tool.
2. **Fast and calm.** Every click answers within 100 ms (a pressed state, a skeleton, a progress bar).
   Motion is short (140 to 240 ms) and never blocks input. `prefers-reduced-motion` turns it off.
3. **Nothing fake.** No button that does nothing, no "coming soon", no option that is ignored. If a
   browser cannot do something, say so in one plain sentence and offer the alternative.
4. **The file is the hero.** Previews are large, file names and sizes are always visible, results show
   before → after.
5. **Local and private.** Nothing is uploaded. Say it once per screen, quietly, not in every panel.

## 2. Tokens (defined in `styles.css`; never hard-code colours, radii or durations)

- Colour: `--bg-canvas`, `--bg-surface`, `--bg-elevated`, `--bg-sunken`, `--border-subtle`,
  `--border-strong`, `--border-control`, `--text-primary|secondary|tertiary`, `--accent-primary`,
  `--accent-hover`, `--accent-text`, `--on-accent`, `--accent-surface`, `--accent-border`,
  `--success|warning|danger|info` and their `-surface` variants. Category colours: `.c-<cat>`.
- Radius: `--radius-2xs 2` (hairline bars only), `--radius-xs 3`, `--radius-sm 5`, `--radius-md 8`, `--radius-lg 12`, `--radius-xl 16`.
- Motion: `--dur-instant 80ms`, `--dur-fast 140ms`, `--dur-base 200ms`, `--dur-slow 320ms`;
  looping and staged animation: `--dur-stagger`, `--dur-spin`, `--dur-blink`, `--dur-shimmer`, `--dur-draw`;
  `--ease-standard`, `--ease-emphasized`, `--ease-spring`.
- Spacing: multiples of 4 px only. Panel padding 16 (mobile) / 20 (desktop). Gap between panels 16.
- Type: `--font-sans`, `--font-mono`. Sizes: 12 (meta), 13 (labels, controls), 14 (body in tools),
  16 (page body), 20 (section titles), 28 to 32 (page titles). Labels above controls, sentence case.
- Controls: height 36 px (32 px `--sm`), radius `--radius-md`. Touch targets at least 40 px on
  touch devices (`@media (pointer: coarse)`).
- Light and dark themes must both work; test both.
- Icons: categories have a glyph (`OXI_CATS[].icon`); every tool shows a **verb glyph** (merge, crop, lock,
  scissors…) tinted with its category colour, from `TOOL_GLYPH` in `simple.js`
  (`OXI_SHELL.toolIcon(tool, size)`). Add a rule there when you add a tool whose verb has no glyph; never
  show a grid of identical icons.
- Copy on cards fits: descriptions clamp at 3 lines (cards) / 2 (categories). Write descriptions that fit.

## 3. Tool workspace (every non-editor tool)

Every non-editor tool page has the same frame (header, workbench, About) and **one of four layout
archetypes**. The archetype decides what goes in each column and in what order; nothing else does.
A tool never invents its own arrangement.

```
Workbench ≥ 860 px wide (.sx-wb.is-rail)            Narrower (tablet portrait, phone)
┌──────────────────────────────────────────────┐    ┌──────────────────────┐
│ Home › Category › Tool          ★  Share  ⋯  │    │ ← Category      ★ ⛓ ⋯│
│ [icon] Title  [badge]                         │    │ [icon] Title         │
│        One-line description                   │    │        description   │
├────────────────────────────┬─────────────────┤    ├──────────────────────┤
│ INPUT                      │ OPTIONS (sticky)│    │ INPUT                │
│  drop zone / file list /   │  grouped fields │    │ OPTIONS ┐ order set  │
│  text editor               │                 │    │ OUTPUT  ┘ by archetype│
│                            │ [ Primary  ⌘↵ ] │    │ ABOUT THIS TOOL      │
├────────────────────────────┤                 │    ├──────────────────────┤
│ OUTPUT                     │ ABOUT THIS TOOL │    │ [ Primary action   ] │ ← fixed bar,
│  status, preview, results, │  takes, makes,  │    └──────────────────────┘   safe-area aware
│  Download, Use in…         │  CLI, related   │
└────────────────────────────┴─────────────────┘
```

### Columns (all archetypes)

- The rail appears when the **workbench itself** is at least 860 px wide (a ResizeObserver sets
  `.is-rail`), not at a viewport breakpoint: with the 248 px sidebar that is a viewport of about
  1150 px; with the sidebar in its drawer (below 1200 px) a landscape tablet gets the rail too.
- Rail: **320 px** (**340 px** at a viewport ≥ 1440), gap 24 (28). Main column: the rest. Sticky only
  while it fits the window (`.is-tallrail` otherwise; the action then sticks to its bottom edge).
- Main column = **input on top, output below**. Panels (`.sx-sec`) are always the full width of their
  column; two panels never sit side by side. Inside one panel a pair may (A/B inputs: `.sx-split`;
  before/after previews: `.sx-previews`), and collapses to one column under 700 px of panel width.
- Rail = **options, then the primary action, then About** (takes, makes, how it runs, CLI with copy,
  related tools, Details). It is there even for tools with no options.
- Stacked, every panel is full width, 16 px apart, in the archetype's order (below), then About.
  `display: contents` columns + CSS `order`; `.is-live` (set from the archetype) swaps options and
  output.

### The four archetypes

`OXI_SHELL.archetypeOf(tool)` (simple.js) gives each tool its archetype from its engine and mode
(`ARCH_BY_ENGINE`, `ARCH_BY_KIND`); a catalog entry may override it with `arch: "<name>"`. The shell
writes it on the workbench as `data-arch` and `.sx-wb--<name>`. Count at the time of writing (144
non-editor tools): process 68, live 43, generate 25, inspect 8 — the QA sweep prints the current count.

| Archetype | What it is | Input column | Rail | Output column | Stacked order | Primary action |
|---|---|---|---|---|---|---|
| **process** | file(s) in → options → run → result files (compress, convert, merge, trim…) | drop zone (`ctx.fileDrop`), then the file list; an *interactive* preview of the input (page picker, video scrubber, audio player with Set start/end) sits here, under the file list | options | hidden until there is something: status, then a result preview (before / after), then `ctx.results` | input → options → output | **required** (`ctx.action`): rail button; bottom bar when stacked; disabled grey until a file is in |
| **inspect** | file in → a report or value appears by itself (file facts, palette, hex, PDF text, compare) | drop zone + file list | view options, or nothing | the report (key/value list, table, text with Copy) | input → options → output | none: loading the file is the action |
| **live** | text in → result follows as you type (formatters, encoders, converters, counters) | the text editor (`textarea` with Paste · Try a sample · Open file · Clear · count), or a single field (search, number) | options | shown from the start: readable result first (big value, table, preview), then the copyable text and its Copy / Download / Use as input bar | input → **output** → options | none; Copy is the output's primary button |
| **generate** | nothing to load: values and options → a result (passwords, QR codes, colours, CSS, calculators, timer) | only the values a user types or picks, if any (colour wells, numbers, a list); never a preview | options | shown from the start: the preview or result first, then the code/text with Copy / Download | (input) → **output** → options | optional (`Generate new`, `Start`, `Pick`); when present it is the page's only primary and Copy goes ghost |

Placement rules that follow from the table:

- **Preview of the result** (what the output will look like: a compressed image, a shadow, a
  gradient, a QR code) belongs in the **output**, titled "Preview". **Preview of the input** that the
  user acts on (choose pages, scrub to a cut point) belongs in the **input**, under the file list.
- **Results** (`ctx.results`) are always in the output column, never in the input or rail.
- A drop zone is always in the input column. Generators have none.
- An options panel holds controls. A sentence alone (a first-run download note) is not options: the
  shell turns such a panel into a quiet note without a box or heading (`.sx-sec--note`).

### Spacing, type and controls (every archetype)

- Spacing scale: 4 · 8 · 12 · 16 · 20 · 24. Panel padding 20 (16 on phones). Gap between panels 16.
  Gap between fields in a panel 12. Field label to control 6.
- Headings: the tool title is the page's only `h1`. A panel heading is an `h2.sx-sec__h`, **13 px /
  600, sentence case**, one or two words: "Input", "Options", or the task noun ("Watermark",
  "Passphrase"). Never "Settings" (use "Options") or "Engine". Small caps labels (11–12 px, 600,
  uppercase, tracked) are only for About and key/value keys (`.sx-kv dt`, `.tx-row__k`).
- Field: `.sx-field` = label `span` (13 px / 500, secondary colour, sentence case) above the control.
  Several short fields in a row: `.sx-row` (wraps). Value read-outs next to a label: `output`.
- Text controls and selects: 36 px tall (40 on coarse pointers), radius `--radius-md`, sunken fill.
- Checkbox rows: `label.sx-check` (16 px box, 8 px gap, 36 / 40 px row). Choice of 2–4 values:
  segmented `.sx-seg` with `aria-pressed`; more than 4: a `select`.
- File rows: `.sx-files li` (name, size in mono, `Remove`); the previewed row is tinted only when a
  tool holds two or more files. Once a file is in, the drop zone shrinks to one line
  ("Choose another file" / "Add more files").
- Buttons in a panel: ghost `btn--sm` in a `.sx-btns`/`.tx-bar` row under what they act on.
- The QA sweep (`site/scripts/qa-audit.js`, frame phase, every tool at 1440, 1024, 768, 390 and
  320 px) fails when a page breaks any rule above that can be measured: archetype slots and order,
  panel widths, rail width, heading / label / control sizes, checkbox rows, note-only options.

- Legacy engines (everything that still calls `ctx.panel` / appends to `mount`) render into the main
  column. The shell then: remembers named `select`/`range`/`checkbox`/`number`/`radio` fields per tool,
  mirrors the first `.btn--primary` whose label looks like a run action into the bottom bar while the
  real button is off-screen, and makes that button the `⌘↵` target.

### The `ctx` API engines use (implemented in `simple.js`, `makeCtx`)

```js
// What the tool was opened with
ctx.tool                      // catalog entry
ctx.file / ctx.files          // File(s) from the home drop zone, a drop anywhere, a share or "Use in…"
ctx.params                    // extra route data, e.g. { format: "pdf" } from a "Convert to" chip

// Layout (sections are <section class="sx-sec">; a title of null gives an untitled section)
ctx.input(title, ...nodes)    // main column, top. Returns the <section>.
ctx.options(title, ...nodes)  // rail on desktop; a collapsible <details> when stacked (always open in the rail).
ctx.output(title, ...nodes)   // main column under input. Hidden while its body has no text, media or
                              // controls (e.g. an empty results host); shows when content arrives.
ctx.panel(title, ...nodes)    // legacy: returns a .sx-panel to append to mount. Do not use in new code.
ctx.fileDrop({ accept, multiple, label, hint, onFiles, sample })
                              // the standard drop box (accept chips, "or paste", "Try a sample").
                              // The first one on a page also receives drops/pastes made anywhere on the page.
                              // sample(): optional; returns File | File[] (or a promise) for "Try a sample".
ctx.acceptFiles(handler)      // explicit page-wide drop/paste target: handler(files[]). Editors use this.

// The primary action
const act = ctx.action({ label, run, kbd })   // run may return a promise: the button is busy until it
act.setBusy(bool, text?)                      // settles, and a rejection becomes ctx.status("err", …).
act.setDisabled(bool); act.setLabel(text)
act.setProgress(0..1 | null)                  // bar inside the button; null = indeterminate
act.run()                                     // what ⌘↵ calls

// Feedback
ctx.status(kind, text, { code, progress, autoHide })   // inline, top of the output area.
                              // kind: "info" | "ok" | "warn" | "err" | "busy"; ctx.status(null) clears.
ctx.results(list, opts)       // standard result list. list: [{ name, blob | bytes, mime?, before?: number, note?, thumb? }]
                              // thumb: Blob | image URL | Node | () => (promise of) one — overrides the preview
                              // → thumbnail, name, size, before → after %, Download, Copy (text),
                              // "Use in…" (tools that accept the file, editors, Convert anything),
                              // and "Download all (.zip)" via OXI_BUILD_ZIP when there are several.
                              // opts: { title, zipName }. Returns the list element.
ctx.toast(text, kind | { kind, action: { label, run }, duration })   // stacked, max 4, pause on hover.
                              // kind: "ok" (default) | "info" | "warn" | "err"; also accepts
                              // "success", "warning", "error", "danger".
ctx.sound(name)               // "click" | "drop" | "save" | "success" | "error" (off unless the user turns sound on)

// Utilities
ctx.prefs(key, default)       // { get(), set(v) }: per-tool, per-key, in localStorage "oxi-prefs".
ctx.copy(text, what?)         // clipboard + toast
ctx.download(blob | bytes, name, mime?)
ctx.openTool(id, files?, params?)   // navigate to another tool, handing files over
ctx.close()                   // leave the tool: back to where the user came from; with no in-app
                              // history, editors go home and other tools to their category.
ctx.back()                    // alias of ctx.close(). Editors' "← Tools" button calls one of them.
ctx.onCleanup(fn)             // runs when the view changes (listeners on window, timers, workers)
ctx.gotoAdvanced(hash?)
ctx.el, ctx.fmtBytes
```

Field helpers (`.sx-field`, `.sx-row`, `.sx-seg`, `.sx-check`, `.sx-btns`, `.btn`, `.btn--primary`,
`.btn--ghost`, `.btn--sm`, `.sx-msg--ok|warn|err`, `.sx-meter`, `.sx-kv`) are the only control styles.

### States every tool must handle

Every state has one place, the same in every archetype: **status line at the top of the output
column** (`ctx.status`), **progress in the primary button** (`act.setProgress`), **results under the
status** (`ctx.results`).

- **Empty**: process / inspect: the drop zone says what it accepts and has "Try a sample". Live: the
  editor's placeholder says what to paste and "Try a sample" is in its bar; the output panel shows
  its empty text field. Generate: never empty, it shows a result for the default values.
- **Loading the engine**: progress with bytes (`Downloading engine: 1.2 of 3.4 MB`), then "Working…".
- **Not ready** (no file yet): the primary button is disabled and neutral grey, never a faded accent. This holds
  for every `.btn--primary:disabled` (a live tool's Copy before there is output too), not only `ctx.action`.
- **Working**: the primary button shows a spinner and progress; Cancel is available for long runs.
  Live tools show "Working…" in the status line only after 250 ms (most runs never show it).
- **Success**: result list with before → after sizes and a clear Download; the "Done" line moves into
  the result header (one success message, not two). On phones the bottom bar becomes Download.
- **Error**: one sentence saying what went wrong and what to do, plus the error code in small mono text
  (`sx-status--err`). Never a raw stack trace. Non-fatal notes: `warn`.
- **Transitions**: status lines, result lists, output panels and file rows ease in with `sx-in`
  (opacity + 8 px, `--dur-base` 200 ms, `--ease-emphasized`); controls change colour in
  `--dur-fast`. `prefers-reduced-motion` cuts every animation and transition to 1 ms.

## 4. Editors (image, video, PDF, audio, …)

Editors are full-screen apps inside the site. The shell gives them a mount that fills the viewport
under the top nav (`.sx-editor-mount`, height `calc(100dvh - var(--nav-h))`), hides the tool header and
collapses the sidebar. Anatomy, the same in every editor:

```
┌──────────────────────────────────────────────────────────────────────────┐
│ ‹ Tools │ name · facts · ● status ··· ↶ ↷ │ editor area │ Open New │ ? ⋯ │ Export │ 48 px frame (§4.1)
├────┬────────────────────────────────────────────────────┬──────────────┤
│tool│                                                    │ Inspector    │
│strip                   canvas / stage                   │ (properties, │
│48px│                                                    │  layers)     │
│    │                                                    │ 300 px       │
├────┴────────────────────────────────────────────────────┴──────────────┤
│ timeline (video, audio) or page strip (PDF)                    ~200 px  │
└──────────────────────────────────────────────────────────────────────────┘
```

- Home (nothing open): `OXI_EDFRAME.home({...})`, the same in every editor: a drop box with the ways to start, then
  Recent, then anything the editor adds (templates, a blank canvas).
- Undo / redo for every edit (`⌘Z`, `⇧⌘Z`, `Ctrl+Y`), with a bounded history.
- Keyboard shortcuts shown in tooltips and in a `?` overlay.
- Work is saved in IndexedDB as it changes (`editors/store.js`, `editors/frame.js`) and opens again after a reload, a
  close or a crash. "New" puts the document away; it stays in Recent until the person deletes it. The video editor
  keeps one project.
- Export dialog: format, quality, size, with an estimate where cheap; progress and Cancel for long
  exports.
- Phone: the tool strip becomes a bottom toolbar, the inspector a bottom sheet.
- Each editor lives in `site/editors/<name>.js` with its own CSS file `site/editors/<name>.css`, all
  classes prefixed `ed-<name>-`. Both load on demand when the editor opens (`editors/loader.js`), so
  they cost nothing on other pages. An editor registers `window.OXI_EDITORS.<name> = (mount, ctx) => {}`
  and may return a cleanup function; it also calls `ctx.onCleanup(fn)` for listeners on `window`.
- In editor mode the shell sets `#sx.is-editor`, hides the header and footer and puts the sidebar in its
  drawer. **Esc returns to the previous page** unless the editor handled it: an editor that uses Esc
  (close a dialog, drop a selection) must call `e.preventDefault()`. Single-key shortcuts of the shell
  (`/`, `?`, `f`, `g …`) are off in editors; `⌘K` still opens the palette.
- Files dropped or pasted on an editor go to the handler it registered with `ctx.acceptFiles(fn)`; if
  it registered none, the shell ignores them (no overlay).

### 4.1 The editor frame (`editors/frame.js`, `editors/frame.css`)

Every editor builds its header with `OXI_EDFRAME.create({...})` and fits its toolbars with
`OXI_EDFRAME.fit(bar)`. `editors/loader.js` loads the frame before any editor. The frame holds the
layout, the keys and the overflow rules, and the editor keeps its own commands. An editor never
builds a header by hand.

**Header slots, always in this order** (each is `[data-fr-slot=<id>]`, so tests and styles can find them):

1. `back`: "‹ Tools" returns to the page before (`ctx.close`).
2. `name`: an editable `<input>` with the document or project name. An extension that the editor keeps
   fixed (`.pdf`, `.jpg`) sits beside the input, not inside it. Quiet facts such as size or duration
   follow in `meta`, which is hidden below 1100 px.
3. `status`: a dot and a short line that say whether the work is safe.
   - The states are `saving` ("Saving…"), `saved` ("Saved on this device"), `error` ("Couldn't save") and `working`
     (a long job is running; `fr.busy(text)` shows it over the save state). The frame sets them from the real result
     of the write; an editor never sets "saved" itself.
   - It means the copy on this device only. A file exists only after Export.
   - Leaving, New, opening another document and closing the tab ask first when changes are in no file yet
     (`fr.exported()` clears that), or when saving failed.
4. A flexible gap.
5. `history`: Undo and Redo. They are always present and disabled when there is nothing to undo.
6. `extra`: the editor's own area, such as zoom, compare, a view switch or a panel toggle. It is a
   labelled group, and it holds no file commands.
7. `file`: Open and New.
   - Open says "Open" when it replaces the document (image, sheet, doc) and "Add" when it appends
     (PDF pages, audio and video clips).
   - New goes to the editor's home.
8. `help`: the shortcut sheet, or the gesture sheet on touch screens.
9. `more` (⋯): only shown when something has collapsed or the editor adds commands of its own
   (the image editor's "File and more").
10. `export`: the one primary button. It opens the editor's format choices (`aria-haspopup="dialog"`).

**Empty state** (`fr.empty(true)`): the header shows the editor's title instead of the name. History,
the editor area and the status step aside, and New and Export are disabled. Open stays available.

**Keys** (the frame handles them unless the editor already did, i.e. called `preventDefault`):
- `⌘/Ctrl+Z`, `⇧⌘Z` or `Ctrl+Y` undo and redo (editor-owned).
- `⌘S` saves the session now and says "Saved on this device. Export to get a file." It never
  triggers the browser's "Save page".
- `⌘O` runs Open, and `⌘E` opens Export.
- Esc closes the frame's open menu first. Otherwise the editor gets it, and the shell leaves the editor
  only if no one handled it.
- Every button's tooltip names its shortcut, "Undo (⌘Z)", while its `aria-label` stays the plain
  action.

**Toolbar rows and rails** (`fit(bar)`):
- A toolbar is a row (or a vertical rail on desktop) of 32 px controls (40 px on touch), in groups
  split by thin separators (`*-sep` or `[data-fr-sep]`).
- Toolbars never scroll sideways. What does not fit is hidden from the end, and a "More" button
  (`[data-fr-more]`) lists it.
  - Each entry in that menu runs the hidden control itself, so state and popups stay the same.
  - Separators never start or end a run.
  - `[data-fr-pin]` keeps a control out of the menu.
- Active toggles use `aria-pressed="true"` and the accent surface. Disabled controls are dimmed and
  `disabled`, never hidden.

**Menus** (`OXI_EDFRAME.menu`):
- Menus have `role="menu"` and support the arrow keys, Home, End, typeahead and Esc. Tab or a click
  outside closes them.
- A menu opens below its button and flips up or sideways when there is no room.
- In editors with a text caret (doc), menus keep focus in the document.

**Phone (≤ 760 px):**
- The header stays one row of 40 px targets. Text buttons become icons, and the status keeps only its
  dot (the words stay for screen readers).
- When space runs out, items collapse into More in this order:
  1. the editor area (except pinned items)
  2. Help
  3. New
  4. Open
  5. the pinned items
  6. Redo and Undo, last, and only at 320 px
- Back, the name and Export always stay.
- The editor's rail moves to a bottom bar under the stage. The doc editor's formatting row stays at
  the top, because the on-screen keyboard covers the bottom.

**Tests:** `scripts/dev/editor-frame.mjs` checks all six editors at 1440×900 and 390×844:
- the slots and their order
- Export lists formats
- undo and redo are present
- no overflow and no dead buttons
- no console errors

## 5. App shell (`simple.js`, `shell/formats.js`, `shell/palette.js`)

**Routes** (hash, with history; `?mode=` is kept): `#/` home · `#/tools` all tools · `#/c/<cat>` ·
`#/t/<id>` · `#/search/<q>` · `#/recent` · `#/favorites` · `#/shared` (Web Share Target inbox).
Every sidebar item and card is a real `<a href>`, so middle-click and "copy link" work. Hashes that do
not start with `#/` are left to Advanced mode. Back/forward gets a View Transition cross-fade; in-app
clicks render synchronously with a short CSS enter animation (`prefers-reduced-motion` turns both off).

**Home**: hero with the drop zone; the file card after a drop (format facts, "Convert to" chips that name the
format once, with a legend for the lossy dot; best tools in even columns; editors); "Jump back in" (favourites,
then recent); **Studio** (all seven studio tools: the converter twice as wide with its picture beside the text,
then six editors; rows stay even at 4, 3 or 2 columns, and every "Open editor" link sits on one line); Popular
tools (12 cards in 4, 3 or 2 columns, never 5); Browse by category (every category except Studio, which has its own
section: 12 cards, no orphan). Every page (home, lists, a tool) is at most 1320 px wide, so the left edge never moves
between pages.

**List pages** (All tools, a category): a filter bar under the title. The field narrows the grid as you type,
with the search ranking and highlighting ("5 of 150 tools"; Esc clears; ↓ or Enter go to the first card). All
tools adds category chips (one sideways-scrolling row below 900 px); a "Takes …" select filters by input format;
the sort is Popular first or A to Z. Each list keeps its own filter, so Back returns to the narrowed list. With
no match: Clear filters, and "Search all tools for …". Cards: the "New" badge sits beside the first line of the
name; a card opened from a "pdf to jpg" search says "Opens with JPG picked". Arrow keys move between cards.
In list grids each row is as tall as its own tallest card (never the tallest card of the whole list); only
home's Popular block keeps equal rows. **Recent**: each card has a remove (×) beside the star, with Undo that puts
the tool back in its place; "Clear history" empties the list, also with Undo. A status line's icon sits on the
first line of a message that wraps.

**No match** (results page and palette): the closest tools by name and tags (`OXI_FORMATS.nearest`), or the popular
ones when nothing is alike, then Clear search and All tools. Never a dead end.

**Landmarks**: the page content is the one `<main>` (`#sx-view`; in Advanced mode `#advanced`), beside the sidebar
`aside`, never around it. Every `nav` has its own label.

**Footer** (Simple mode): one short block: the privacy line, the install offer, and For developers, Desktop app,
Source, Security, the licences, Back to top. The column footer is Advanced mode's.

**Install app**: one quiet footer button, shown when the browser sends `beforeinstallprompt` (captured in `boot.js`)
or on iPhone / iPad Safari (it then says "Share, then Add to Home Screen"). Never a pop-up, hidden once installed,
and a "no" (the prompt's or the ×) is remembered in `oxi-install`.

**Sidebar**: Home, All tools, Recent, Favorites, then **Pinned** (up to 8 favourite tools, the open one marked
current, one click from any page), then the categories.

**Theme**: follows the system until the user picks one with the nav button (then saved), and follows OS changes
live. One press switches light and dark: no menu (the owner asked for this on 2026-12-22). The change cross-fades in 260 ms with
View Transitions (instant with reduced motion). `window.OXI_THEME = { pref, current, set(pref), toggle() }`.

**Command palette** (`⌘K`/`Ctrl+K`, `/`, the nav search box): fuzzy search over names, descriptions,
tags, categories and file formats (`OXI_FORMATS.search`, which knows synonyms such as jpg → image,
word → docx, and verbs for the same job: merge / combine / join / stitch, shrink → compress, delete → remove; a
synonym ranks below a direct match, and a match inside a word ("lock" in "Unlock") counts less than one at a word
start), recent tools ranked up, matches highlighted. Empty query shows Favorites, Recent, Studio, Actions and
Categories. An action whose words all match ("match system", "dark mode") ranks above tools that match only
some of them. On phones it is full screen with a Cancel button. Back/forward closes it.
`window.OXI_PALETTE = { open, close, toggle }`.

**Keyboard**: `?` shortcuts overlay · `⌘↵` primary action · `Esc` close / back · `g h` home ·
`g a` all tools · `g f` favourites · `g r` recent · `f` favourite the current tool.

**Drop and paste anywhere**: a full-window overlay says where the files will go. On a tool page they
go to `ctx.acceptFiles` / the first `ctx.fileDrop` if it accepts them; otherwise (and on every other
page) to the home file card: format facts, "Convert to" chips (from `OXI_CONVERT.targets(file)` when
present), best tools for the file, multi-file tools, and "Open in <editor>". Pasted text on home
becomes a file.

**Formats** (`shell/formats.js`, `window.OXI_FORMATS`): `inputsOf(tool)` and `acceptsFile(tool, file)`
infer what a tool takes from an override table, `OXI_WASM_BRIDGE.SPECS[id].accept`, then the category.
A catalog field (`accepts: ["pdf"]`, `outputs: ["docx"]`) would replace the inference.

**PWA**: `manifest.webmanifest` declares `file_handlers` (opened files arrive through `launchQueue`
into the home flow), a POST `share_target` that `coi-sw.js` stores in the `oxibench-share` cache and
redirects to `#/shared`, and `shortcuts` to Convert anything and the editors. The SW precaches the
shell; editor files are cached on first use.

**Reserved attributes and classes.** The shell routes clicks on `.brand`, on `a[href^="#/"]` and on
`[data-view]` whose value is a shell view (`home`, `all`, `recent`, `fav`, `cat:<id>`) outside tool
content. Inside `.sx-editor-mount` and the workbench columns, `data-view` is free for tools to use,
but do not give tool links an `href` starting with `#/` unless they mean an app route. The shell's
own classes are prefixed `sx-`; editors use `ed-<name>-`, engines should not style `sx-` classes.

**`window.OXI_SHELL`** for other scripts: `go(hash)`, `back(fallback)`, `close()` (closes the current
tool like `ctx.close`), `openTool(id, files, params)`,
`toast`, `copyText`, `el`, `svgUse`, `iconBox`, `fmtBytes`, `byId`, `catById`, `tools`, `cats`,
`recent()`, `favorites()`, `current()`, `toggleFav(id)`, `toggleTheme()`, `showShortcuts()`,
`openFiles(files)`, `setMode(mode)`.

## 6. Engine access

`window.OXI_WASM_BRIDGE` (`simple-engine-wasm.js`) gives `loadManifest`, `pickModule`, `formatOf`,
`getClient` (an `OxiClient`; `client.run(job, inputs).result`, `client.explain(...)`, `client.probe`).
Use it for anything the Rust engine does (codecs, PDF, office, archives, media). Use browser APIs
(Canvas, WebCodecs, Web Audio) for interactive preview.

## 7. Quality bar before calling anything done

- Works at 320, 390, 768, 1024, 1440 px wide; no horizontal scroll; dark and light.
- No console errors. Keyboard reachable, visible focus rings, labels on every control.
- Real files in, real files out, verified by opening the output (decode it again, check dimensions,
  page count, duration).
