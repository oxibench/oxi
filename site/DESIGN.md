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
- Radius: `--radius-xs 3`, `--radius-sm 5`, `--radius-md 8`, `--radius-lg 12`, `--radius-xl 16`.
- Motion: `--dur-instant 80ms`, `--dur-fast 140ms`, `--dur-base 200ms`, `--dur-slow 320ms`;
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

```
Workbench ≥ 860 px wide (.sx-wb.is-rail)            Narrower (tablet portrait, phone)
┌──────────────────────────────────────────────┐    ┌──────────────────────┐
│ Home › Category › Tool          ★  Share  ⋯  │    │ ← Category      ★ ⛓ ⋯│
│ [icon] Title  [badge]                         │    │ [icon] Title         │
│        One-line description                   │    │        description   │
├────────────────────────────┬─────────────────┤    ├──────────────────────┤
│ INPUT                      │ OPTIONS (sticky)│    │ INPUT                │
│  drop zone / file list /   │  grouped fields │    │ OPTIONS (<details>)  │
│  text editor               │                 │    │ OUTPUT               │
│                            │ [ Primary  ⌘↵ ] │    │ ABOUT THIS TOOL      │
├────────────────────────────┤                 │    ├──────────────────────┤
│ OUTPUT                     │ ABOUT THIS TOOL │    │ [ Primary action   ] │ ← fixed bar,
│  status, result list,      │  takes, makes,  │    └──────────────────────┘   safe-area aware
│  Download, Use in…         │  CLI, related   │
└────────────────────────────┴─────────────────┘
```

- The rail appears when the **workbench itself** is at least 860 px wide (a ResizeObserver sets
  `.is-rail`), not at a viewport breakpoint: with the 248 px sidebar that is a viewport of about
  1150 px; with the sidebar in its drawer (below 1200 px) a landscape tablet gets the rail too.
- Main column = the user's content: **input on top, output below**. Never side by side at the panel
  level. (Inside a panel, a before/after pair of previews may sit side by side.)
- Right rail (320 px, 340 px at ≥ 1440; sticky only while it fits the window, `.is-tallrail` otherwise)
  = **options, then the primary action, then About** (accepted
  formats, output formats, how it runs, CLI equivalent with copy, related tools). It is always there,
  even for tools with no options, so every tool page has the same frame. Stacked, the order is
  input → options → output → About (CSS `order` on `display: contents` columns).
- One primary action per tool. In the rail when there is one, in the fixed bottom bar otherwise.
  `⌘/Ctrl + Enter` runs it. Live tools (most text and data tools) have none.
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

- **Empty**: the input section shows a drop zone with what it accepts and a "Try a sample" button.
- **Loading the engine**: progress with bytes (`Downloading engine: 1.2 of 3.4 MB`), then "Working…".
- **Not ready** (no file yet): the primary button is disabled and neutral grey, never a faded accent.
- **Working**: the primary button shows a spinner and progress; Cancel is available for long runs.
- **Success**: result list with before → after sizes and a clear Download.
- **Error**: one sentence saying what went wrong and what to do, plus the error code in small mono text.
  Never a raw stack trace.

## 4. Editors (image, video, PDF, audio, …)

Editors are full-screen apps inside the site. The shell gives them a mount that fills the viewport
under the top nav (`.sx-editor-mount`, height `calc(100dvh - var(--nav-h))`), hides the tool header and
collapses the sidebar. Anatomy, the same in every editor:

```
┌──────────────────────────────────────────────────────────────────────────┐
│ ← Tools  │ file name · size          │ undo redo │ zoom │   Export ▾  │ 48 px top bar
├────┬────────────────────────────────────────────────────┬──────────────┤
│tool│                                                    │ Inspector    │
│strip                   canvas / stage                   │ (properties, │
│48px│                                                    │  layers)     │
│    │                                                    │ 300 px       │
├────┴────────────────────────────────────────────────────┴──────────────┤
│ timeline (video, audio) or page strip (PDF)                    ~200 px  │
└──────────────────────────────────────────────────────────────────────────┘
```

- Empty state: a large centred drop zone ("Open a photo", "Open a video") plus "Try a sample".
- Undo / redo for every edit (`⌘Z`, `⇧⌘Z`, `Ctrl+Y`), with a bounded history.
- Keyboard shortcuts shown in tooltips and in a `?` overlay.
- Sessions persist in IndexedDB (the open file and the edit list) so a reload does not lose work;
  "New" clears it.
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

## 5. App shell (`simple.js`, `shell/formats.js`, `shell/palette.js`)

**Routes** (hash, with history; `?mode=` is kept): `#/` home · `#/tools` all tools · `#/c/<cat>` ·
`#/t/<id>` · `#/search/<q>` · `#/recent` · `#/favorites` · `#/shared` (Web Share Target inbox).
Every sidebar item and card is a real `<a href>`, so middle-click and "copy link" work. Hashes that do
not start with `#/` are left to Advanced mode. Back/forward gets a View Transition cross-fade; in-app
clicks render synchronously with a short CSS enter animation (`prefers-reduced-motion` turns both off).

**Command palette** (`⌘K`/`Ctrl+K`, `/`, the nav search box): fuzzy search over names, descriptions,
tags, categories and file formats (`OXI_FORMATS.search`, which knows synonyms such as jpg → image,
word → docx), recent tools ranked up, matches highlighted. Empty query shows Favorites, Recent, Studio, Actions and
Categories. Back/forward closes it. `window.OXI_PALETTE = { open, close, toggle }`.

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
