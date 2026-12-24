# OxiSuite: architecture and roadmap

Dec 13, 2026 · @Planck · Status: **proposal.** Only Oxibench (Phase 0) exists today. Everything else here is a plan, not a promise of dates.

OxiSuite is the local-first, pure-Rust creative and engineering suite that grows out of Oxibench's engine: a raster studio, a vector studio, a video editor, a DAW, a speech studio, a parametric CAD tool and a 3D-print slicer. It reuses Oxibench's file engine for every import and export, so each app starts with 55+ formats and lossless PDF/SVG output without owning a codec.

This document fixes the architecture before any app is started, so that Oxibench stays small while the suite grows around it. It follows the same principles as [Architecture](architecture.md): local only, one engine, hostile input by default, pure Rust by default, permissive licences.

## Contents

1. [The decision: separate apps on one core](#the-decision-separate-apps-on-one-core)
2. [What ships today](#what-ships-today)
3. [Shared foundation](#shared-foundation)
4. [The `.oxiproj` container and inter-app handoff](#the-oxiproj-container-and-inter-app-handoff)
5. [The apps](#the-apps)
6. [OxiSuite Hub and the shared model cache](#oxisuite-hub-and-the-shared-model-cache)
7. [Roadmap](#roadmap)
8. [Cross-cutting rules](#cross-cutting-rules)
9. [Risks and open questions](#risks-and-open-questions)

---

## The decision: separate apps on one core

**Oxibench stays ultra-light. OxiSuite is a family of focused native apps on one shared engine and a few shared foundation crates. It is not one 400 MB monolith.**

Oxibench's value is that it is instant. The `oxi` CLI cold-starts in about 4.6 ms, ships as one static binary of 30.1 MiB, and converts files, merges PDFs, runs OCR and serves a five-tool MCP server without loading anything it does not need. That is the reason to install it in a Dockerfile, a CI job or an agent sandbox.

The creative and engineering apps have almost nothing in common with that budget:

| Concern | Oxibench (file workbench) | OxiSuite studios |
| --- | --- | --- |
| Time budget | Run to completion, tens of ms | Real time: 8.3 ms frame at 120 fps, 1-5 ms audio callback |
| Hot path | Parse, transform, write | GPU frame loop, lock-free audio thread, interactive solver |
| Memory shape | Streamed, bounded by `ctx.limits` | Resident canvases, timelines, undo history, caches |
| Optional weight | None | Multi-GB model weights, sample libraries, plugin hosts |
| Concurrency | Rayon for CPU work, no async | GPU queues, real-time threads, background proxy and render jobs |
| Failure mode | Return an `OxiError` and exit | Never glitch the audio thread, never lose the session |

Putting a `wgpu` renderer, a plugin host and an ML runtime into the `oxi` binary would break each of those constraints for every user who only wanted `oxi pdf merge`. Splitting the apps avoids that, and it costs very little, because the expensive parts are shared.

**What is shared**

1. **One design system.** Graphite surfaces, one oxide-copper accent per view, Geist type. Tokens live in [`assets/brand/`](https://github.com/oxibench/oxi/tree/main/assets/brand) (`workbench.css`, `svg/`, `brand-guide.html`). Every studio consumes the same tokens through `oxi-ui-kit`.
2. **One format and I/O backbone.** `oxi-core`, `oxi-render`, `oxi-image`, `oxi-pdf`, `oxi-audio`, `oxi-video`, `oxi-ml` and `oxi-apple` are the only place a codec lives. Studios call `ctx.convert`, `ctx.to_ir` and `ctx.to_format`; they never carry their own PNG, PDF or FLAC code.
3. **One model cache.** OxiSuite Hub downloads each model once, verifies it with BLAKE3, and every app reads the same directory. No app bundles weights.
4. **One project container.** `.oxiproj` is an open, documented format that lets a layer, a clip, a mesh or a drawing move from one studio to another without a lossy export.

**What is deliberately not shared**

- Binaries. Each studio ships and updates on its own and installs without the others.
- Real-time code. The audio engine and the GPU compositor are separate crates with their own rules (see [`oxi-dsp`](#oxi-dsp) and [`oxi-gpu`](#oxi-gpu)). Oxibench's "no thread-pool or async in family crates" rule does not apply to them, and they must never be linked into `oxi-core`.

**Rejected alternative: one big app with modes.** It couples release cadence, makes the install 10x larger for everyone, lets one studio's crash take down all of them, and forces the file-converter audience to pay for CAD. The cost of the split (a handoff format and a hub) is a few thousand lines; the cost of the monolith is paid on every launch.

**Rejected alternative: bind to existing C/C++ engines** (OpenCascade, FFmpeg, Skia, JUCE). They would let us ship faster, but they break the pure-Rust, `forbid(unsafe_code)`, permissive-licence rules that make Oxibench embeddable. Where no Rust crate is good enough yet, the plan is to build the minimum in-house and, only where unavoidable, load a C/C++ component as an optional, separately licensed, out-of-process plugin. See [Risks](#risks-and-open-questions).

---

## What ships today

Phase 0 is real and measured. Everything else in this document is not.

**Oxibench v0.1.0** (release notes still marked Unreleased in `CHANGELOG.md`):

- **Engine and shells:** `oxi` CLI, native desktop app (`oxi-desktop`, packageable as `Oxibench.app`), static WASM web workbench in `site/`, Python / Node / C11 bindings, and a compact MCP server that registers 5 tools.
- **Registry:** 212 registered tools, 111 user-facing, across `pdf`, `image`, `office`, `slides`, `sheet`, `archive`, `data`, `font`, `crypto`, `text`, `apple` and the opt-in `audio`, `video`, `ml` families.
- **Engine invariants:** `#![forbid(unsafe_code)]`, hard input limits on by default, no network in engine crates, `xtask check-deps` enforcing no cross-family imports and permissive licences only.
- **IRs:** `Raster`, `Vector`, `Pages`, `Doc`, `Table`, `Audio`, `Archive`, `Data`. There is no video IR and no 3D or geometry IR yet.

**Gaps that matter for OxiSuite, stated plainly** (taken from the crate docs, not from aspiration):

| Area | State today | What the suite needs |
| --- | --- | --- |
| Local ML | `oxi-ml` verifies manifest, size and SHA-256 of model files. `ml.remove-background` (u2netp), `ml.ocr` (ocrs), `ml.transcribe` (Whisper tiny/base) and `ml.upscale` (Real-ESRGAN) run on CPU in pure Rust through `rten`. Apple Vision OCR and Lift Subject do work on macOS through `oxi-apple`. | A real inference runtime (`oxi-inference`) with checked forward passes |
| Video | MP4/MOV/WebM/Matroska containers, stream-copy, AV1 encode (`rav1e`), AV1/VP8/VP9/H.264 decode in pure Rust. HEVC decode and H.264/HEVC/AAC encode are refused with `E-VIDEO-CODEC-UNSUPPORTED`. | Hardware codecs behind a platform layer, a timeline model |
| Audio | WAV, FLAC, OGG/Vorbis, MP3, AAC, ALAC decode and FLAC/Vorbis/Opus encode via `symphonia`, `flacenc`, `opus-pure`, `vorbis-enc`. Offline only. | A real-time graph, device I/O, DSP |
| Raster | CPU decode/encode and `tiny-skia` rasterization (`oxi-render`). 8-bit centric. | Tiled 16/32-bit float canvases, GPU compositing, ICC pipeline |
| Vector | Lossless SVG/PDF through the `Vector` IR. | An editable path kernel with exact booleans |
| 3D / CAD | Nothing. | Mesh and B-rep IRs, a geometry kernel |

Phase 1 must not start new apps on top of stubs. The first foundation work is making these gaps real (see [Roadmap](#roadmap)).

---

## Shared foundation

### Layering

Studios sit on foundation crates, which sit on the unchanged Oxibench engine. Dependencies only point downward, and studios never import each other.

```mermaid
flowchart TB
  subgraph Studios["OxiSuite studios (separate native apps)"]
    PX[OxiPixel]
    VC[OxiVector]
    CUT[OxiCut]
    WV[OxiWave]
    VO[OxiVoice]
    CAD[OxiCAD]
    SL[OxiSlice]
  end

  HUB[OxiSuite Hub<br/>installer · model cache · handoff broker]

  subgraph Foundation["Shared foundation crates (new)"]
    UIK[oxi-ui-kit<br/>tokens · widgets · Dioxus/GPU surfaces]
    GPU[oxi-gpu<br/>wgpu · tiled canvas · color]
    SCN[oxi-scene<br/>layers · paths · .oxiproj graph]
    TL[oxi-timeline<br/>tracks · edits · keyframes]
    GEO[oxi-geom<br/>B-rep · mesh · constraints]
    DSP[oxi-dsp<br/>real-time audio graph · DSP]
    INF[oxi-inference<br/>Candle · ONNX · CoreML]
  end

  subgraph Engine["Oxibench engine (shipped, unchanged contract)"]
    CORE[oxi-core<br/>Tool · Value · IR · planner]
    FAM[oxi-image · oxi-pdf · oxi-audio · oxi-video<br/>oxi-render · oxi-font · oxi-ml · oxi-apple]
  end

  PX --> GPU & SCN & UIK & INF
  VC --> SCN & GPU & UIK
  CUT --> TL & GPU & DSP & INF & UIK
  WV --> DSP & TL & UIK
  VO --> INF & DSP & UIK
  CAD --> GEO & GPU & UIK
  SL --> GEO & GPU & UIK

  GPU & SCN & TL & GEO & DSP & INF --> CORE
  CORE --> FAM
  HUB -.manages.-> INF
  HUB -.brokers.-> SCN
  Studios -.handoff via .oxiproj.-> HUB
```

### Crate responsibilities

| Crate | Owns | Must not do | Main dependencies |
| --- | --- | --- | --- |
| `oxi-core` + families | Format I/O, IRs, planner, limits. Unchanged. | Real-time work, GPU, threads beyond Rayon | existing |
| <a id="oxi-gpu"></a>`oxi-gpu` | `wgpu` device and queue, tiled canvas (256 px tiles, sparse), pixel formats (`RGBA8`, `RGBA16F`, `RGBA32F`), blend-mode and filter shaders (WGSL), GPU readback, frame pacing | Own any file format | `wgpu`, `bytemuck`, `naga` |
| `oxi-scene` | Layer / mask / adjustment / smart-object graph, path and text objects, object ids, undo journal, `.oxiproj` read/write | Rasterize (that is `oxi-gpu` and `oxi-render`) | `serde`, `ciborium`, `zip`, `zstd`, `blake3` |
| `oxi-timeline` | Tracks, clips, edit operations, nested sequences, keyframe curves, EDL/FCPXML/OTIO I/O | Decode media (calls `oxi-video` / `oxi-audio`) | `serde`, own code |
| `oxi-geom` | Sketch constraint solver, feature tree, B-rep kernel, tessellation, mesh repair, STEP/IGES/DXF | Render (hands tessellation to `oxi-gpu`) | `nalgebra`, `glam`, `robust`, own code |
| <a id="oxi-dsp"></a>`oxi-dsp` | Lock-free audio graph, DSP blocks, resampling, metering, plugin host bridge | Allocate, lock, log or syscall on the audio thread | `cpal`, `rtrb`, `fundsp`/own, `rubato`, `ebur128` |
| `oxi-inference` | One interface over Candle, ONNX and CoreML; tensor pre/post-processing; model manifest checks | Open sockets (the Hub downloads, this crate only reads) | `candle-core`, `tract` or `ort`, `safetensors` |
| `oxi-ui-kit` | Brand tokens as Rust constants, Dioxus components, GPU-viewport widgets, accessibility, keyboard maps | Hold app logic | `dioxus`, `accesskit` |

The Oxibench rules in [CLAUDE.md](https://github.com/oxibench/oxi/blob/main/CLAUDE.md) (family crates never import each other, no clock, no network, no async) stay in force for the engine. The foundation crates get their own written rules below; the point is that the exceptions are explicit and live in new crates, never in `oxi-core`.

### How a studio uses the engine without duplicating codecs

A studio holds no format logic. To open a HEIC photo, OxiPixel calls `ctx.to_ir(value, Kind::Raster)`; to export a technical drawing as PDF, OxiCAD hands a `Vector` IR to `ctx.to_format(ir, Format::Pdf)`. Any new codec added to Oxibench (say JPEG XL) appears in every studio with no studio change, exactly as a new tool appears in the CLI, desktop, WASM and MCP shells today.

New IRs the suite needs, added to the engine as new variants rather than hidden inside apps:

| IR | Holds | Used by |
| --- | --- | --- |
| `Raster` (extended) | 16-bit and float pixels, working-space ICC, layers kept separate on request | OxiPixel, OxiCut |
| `Vector` (extended) | Variable-width strokes, meshes, spot colours, overprint | OxiVector, OxiCAD drawings |
| `Mesh` | Triangle soup with units, normals, materials, per-vertex colour | OxiCAD, OxiSlice |
| `Brep` | Faces, edges, trims, tolerances, PMI | OxiCAD |
| `Timeline` | Tracks, clips, effects, markers | OxiCut, OxiWave, OxiVoice |
| `Midi` | Tempo map, tracks, events | OxiWave |

Adding an IR to `oxi-core` is a contract change. It needs a separate, versioned proposal against the frozen core and must not be smuggled in through a studio. Until then, studios keep these models inside `oxi-scene`, `oxi-timeline` and `oxi-geom` and convert at the edge.

---

## The `.oxiproj` container and inter-app handoff

Every studio saves and opens one project format so work moves between them without re-export.

### Container

- A ZIP archive with ZSTD-compressed entries (`oxi-archive` already reads and writes both).
- `manifest.json`: format version, producing app and version, list of top-level documents, schema ids, creation time (omitted when `ctx.deterministic`).
- `scene/*.cbor`: the scene graph for each document, in deterministic CBOR (sorted keys, no floats with multiple encodings). A JSON mirror is allowed for debugging and diffs. Deterministic encoding means identical edits give identical bytes, which makes projects version-control friendly and the container testable.
- `assets/<blake3-hex>.<ext>`: **content-addressed** media. Two layers using the same photo store it once. Assets keep their original format (PNG, FLAC, STEP) so any tool can read them without the suite.
- `previews/`: a PNG thumbnail and, for documents with pages, a rendered first page, so file managers and the Oxibench desktop app can show the project without loading a studio.
- Unknown entries and unknown fields must round-trip untouched, so an older studio does not destroy data written by a newer one.

### Handoff

The hub brokers a small, local-only protocol:

1. Studio A writes the selected object (a layer, a clip range, a mesh, a drawing) as a minimal `.oxiproj` fragment into the hub's session directory.
2. Studio A asks the OS to open it with Studio B (custom URL scheme `oxisuite://open?...`, or a Unix domain socket / named pipe on a running instance).
3. Studio B opens the fragment, edits, and on save writes back a fragment with the same object ids.
4. Studio A merges the result by id and refreshes.

No network, no cloud. If Studio B is not installed, Studio A offers a plain export through the engine (PNG, WAV, STL, SVG) and a link to install it.

| From | Action | Goes to | Carries |
| --- | --- | --- | --- |
| OxiCut | Edit Layer in OxiPixel | OxiPixel | A frame or still as a layer stack, returns an updated raster layer |
| OxiPixel | Place as Vector Trace | OxiVector | A bitmap region for tracing |
| OxiCut | Send Audio to OxiWave | OxiWave | Clip audio with its timeline range, returns the mixed stem |
| OxiCut | Auto-Caption with OxiVoice | OxiVoice | Audio track, returns a caption track with word timings |
| OxiVoice | Drop onto Timeline | OxiCut / OxiWave | Synthesized speech as a clip with its script attached |
| OxiCAD | Export Technical Drawing | Oxibench (`oxi pdf`) | A `Vector` IR page set, written as lossless vector PDF or SVG |
| OxiCAD | Send Mesh to OxiSlice | OxiSlice | A tessellated `Mesh` with units, plus the feature tree id for "re-send on change" |
| OxiVector | Place in Raster | OxiPixel | A vector smart object kept live and resolution-independent |

---

## The apps

Each section lists what the app is, which crates it uses, the hard constraints that shape it, and the milestones that make it real. "Formats" means what the app imports and exports through the engine. Where a format needs engine work first, it says so.

### 1. Oxibench (shipped, v0.1.0)

The universal local file workbench described in the project README: a CLI (`oxi`), a Dioxus desktop app, a WASM web workbench, Python, Node and C11 bindings, and a five-tool MCP server over 111 user-facing tools.

- **Role in the suite:** the engine every other app calls, and the standalone "do one thing to this file, now" tool.
- **Constraints it keeps:** under 5 ms cold start for `--version`, one static binary around 31 MiB, no network in engine crates, `forbid(unsafe_code)`, permissive-only dependencies.
- **What changes for the suite:** it gains new IR variants and codecs as the studios need them (see above), and the desktop app learns to open and preview `.oxiproj`. It does not gain a GPU renderer, a plugin host or a model runtime in the default build.

### 2. OxiPixel: raster and photo studio

A Photoshop-class editor for photographs and raster art.

**Architecture**

- **Canvas:** `oxi-gpu` stores each layer as sparse 256 px tiles on the GPU, working in linear-light `RGBA16F` by default with `RGBA32F` as an option. Tiles are evicted to host RAM and disk under memory pressure, so a 20,000 x 20,000 px document is edited without holding it all resident.
- **Colour:** ICC v4 profiles in and out, a documented working space (linear Rec.2020 or ProPhoto, user-selectable), soft-proofing against an output profile, gamut warnings, and rendering intents. Colour transforms run as GPU shaders; the CPU path is the reference for tests.
- **Document model (`oxi-scene`):** a non-destructive graph of pixel layers, groups, masks (raster and vector), adjustment layers, layer styles, and **smart objects** that reference an embedded `.oxiproj` document or an external asset. Every edit is an operation in an undo journal, so history is a list and a crash can be replayed.
- **Brush engine:** stamp and stroke-based dabs evaluated on the GPU, pressure, tilt and azimuth curves from the pen API, spacing and jitter, wet mixing, symmetric painting, stabilizer. Dab shapes are textures from the shared asset set.
- **Retouch:** clone, spot and patch healing, frequency separation, liquify (mesh warp), and content-aware fill built on PatchMatch with a local inpainting model as an optional upgrade.
- **RAW development:** demosaic (AMaZE-class and a fast bilinear path), white balance, camera profile (DCP/ICC), highlight recovery, lens correction from a bundled open profile database, then hand off to the normal layer pipeline.
- **Local AI (all optional, all through `oxi-inference`):**

  | Feature | macOS | Cross-platform |
  | --- | --- | --- |
  | Subject Lift | Apple Vision via `oxi-apple` (works today) | Segment-Anything-class model (SAM2) |
  | Upscale | CoreML where available | Real-ESRGAN class, tiled |
  | Denoise | CoreML | NAFNet / SCUNet class, tiled |
  | Inpaint / remove object | CoreML | LaMa / SD-inpaint class, GPU-gated |

**Formats**

- Import and export: PNG, JPEG, WebP, AVIF, TIFF (8/16/32-bit, LZW/ZIP, layered), HEIC (macOS via ImageIO, elsewhere when a pure-Rust decoder exists), OpenEXR (half and float, multi-layer), PSD (read layers, masks and adjustments to the extent documented; write flattened plus layered with a clear "not Photoshop-identical" warning), plus the `.oxiproj` native format.
- RAW: DNG first (open spec), then vendor RAW by demand through a pure-Rust decoder, never a C library in the default build.
- Everything else in the engine's `Raster` IR comes for free.

**Hard constraints**

- Interactive brush latency under one frame at 120 Hz on Apple M-series and a mid-range discrete GPU; stroke input is never blocked by a tile upload.
- A full-resolution export is deterministic and bit-exact with the CPU reference path for a given colour pipeline (tolerance table per filter, documented).
- Memory ceiling is a setting; exceeding it spills to disk instead of failing.
- Files from outside are hostile: dimension, layer-count and decompressed-size limits from `ctx.limits` apply to PSD, TIFF and EXR parsing.

**Milestones**

| Id | Milestone | Done when |
| --- | --- | --- |
| PX-1 | Viewer and layers | Opens PNG/JPEG/TIFF/EXR, pan and zoom at 120 fps on a 100 MP image, layer stack with blend modes, ICC display transform |
| PX-2 | Paint and select | Brush engine with pen pressure, marquee/lasso/magic-wand, masks, undo journal, `.oxiproj` save and load |
| PX-3 | Adjust and retouch | Curves, levels, HSL, LUTs as adjustment layers; clone, heal, liquify |
| PX-4 | RAW and colour | DNG develop, soft-proof, CMYK-aware export through the engine |
| PX-5 | Local AI | Subject Lift, upscale, denoise, inpaint working on macOS and one other platform, models via Hub |
| PX-6 | PSD interchange | Layered PSD import round-trip on a public test corpus within documented limits |

### 3. OxiVector: vector and typography studio

An Illustrator-class editor for illustration, logos, layout and print.

**Architecture**

- **Path kernel:** cubic Bezier paths with high-precision geometry (`f64` coordinates, exact predicates from `robust` for intersection tests). Spiro / clothoid tool for smooth curves that compile to cubic Beziers on commit.
- **Boolean operations:** union, subtract, intersect, exclude, divide and trim on closed and open paths, implemented as a Greiner-Hormann/Martinez-class sweep with explicit handling of degenerate overlaps, coincident edges and tolerance. Robustness is the hard problem here, so the kernel ships with a fuzzed and property-tested test suite (idempotence, associativity of union, area conservation) before any UI depends on it.
- **Strokes:** live, non-destructive strokes: caps, joins, dashes, align-to-path, variable-width profiles, and pressure-driven width. Expansion to outlines is an explicit, reversible-by-undo command.
- **Fills:** flat, linear/radial/conic gradients, gradient meshes (Coons patches), patterns, and spot-colour fills with tint.
- **Layout:** multiple artboards of different sizes, bleed and slug, guides, grids, symbols, and clipping/opacity masks. Print output supports CMYK and spot colours, overprint flags, and crop marks.
- **Type:** OpenType and variable-font shaping through `harfrust` (the maintained Rust port of HarfBuzz), UAX #14 line breaking and UAX #9 bidi, text on path, area type with threading, outlines on export. Font discovery uses `oxi-font` plus system fonts, with subsetting on PDF export.
- **Round-trip with Oxibench:** the document model maps directly onto the engine's `Vector` IR, so SVG and PDF page content are lossless in both directions for what the IR can express (paths, fills, strokes, clips, text runs, transforms). Extended features (variable-width strokes, gradient meshes) are stored in `.oxiproj` and flattened with a warning on SVG export. `EPS` and Illustrator-compatible output are written as PDF streams (modern `.ai` files are PDF-compatible); reading native `.ai` private data is best-effort and documented.

**Formats:** SVG 1.1 and a defined SVG 2 subset, PDF (multi-page, ICC-tagged, PDF/X-4 as a target), EPS (read and write via PDF conversion), `.ai` (PDF-compatible stream), PNG/JPEG/WebP raster export through `oxi-render`, DXF for 2D exchange with OxiCAD.

**Hard constraints**

- Boolean and offset results are watertight: no self-intersections, consistent winding, and a defined behaviour when input is degenerate (return an error, never a corrupt path).
- Exports are deterministic with `ctx.deterministic`; no timestamps or random ids in PDF/SVG.
- Text output never silently substitutes a font: missing fonts raise a warning and a visible indicator in the UI.

**Milestones**

| Id | Milestone | Done when |
| --- | --- | --- |
| VC-1 | Path kernel | Booleans, offset, simplify, stroke-to-outline pass the property suite with no panics under fuzzing |
| VC-2 | Editor core | Pen, node, shape and selection tools on `oxi-scene`, artboards, SVG import/export round-trip |
| VC-3 | Type | Shaped, threaded, on-path text; font embedding and subsetting in PDF |
| VC-4 | Print | CMYK and spot colours, overprint, PDF/X-4 export validated with the engine's `pdf.validate` |
| VC-5 | Advanced paint | Variable-width strokes, gradient meshes, symbols |

### 4. OxiCut: video editor and finishing suite

A Premiere / DaVinci-class non-linear editor.

**Architecture**

- **Timeline (`oxi-timeline`):** multi-track video and audio, clips with source in/out and speed, nested sequences, markers, and the full edit vocabulary: insert, overwrite, ripple, roll, slip, slide, trim, blade, lift, extract. Every parameter (opacity, transform, effect values) is animatable with Bezier keyframe curves and hold/linear/auto interpolation. All time is rational (`num/den` frames, never floats) so edits do not drift.
- **Decode and encode:** a platform layer with a pure-Rust fallback.

  | Platform | Hardware path | Fallback |
  | --- | --- | --- |
  | macOS | VideoToolbox (H.264, HEVC, ProRes) | `oxi-video` pure Rust: AV1, VP8, VP9, H.264 decode |
  | Windows | Media Foundation / D3D11 video | same |
  | Linux | VA-API and Vulkan Video | same |

  Hardware access needs OS APIs, which means FFI and therefore `unsafe`. That code lives in small, separately audited `oxi-hwcodec-*` platform crates that are **not** part of the `forbid(unsafe_code)` families and are never linked into Oxibench. This is an explicit exception, recorded here so it is not discovered later.
- **Proxies:** background proxy generation (half or quarter resolution, an intraframe-friendly codec) with automatic switching at playback and relink at export, so a 4K H.264 timeline scrubs smoothly on a laptop.
- **Compositor:** a `wgpu` shader graph in linear light: transforms, crops, blend modes, masks and tracking-driven mattes, colour wheels (lift/gamma/gain), curves, 3D LUTs (`.cube`), scopes (waveform, vectorscope, histogram, parade), transitions, and a title and motion-graphics layer that reuses `oxi-scene` text and vector objects and `oxi-render` shaping.
- **Captions:** live and batch speech-to-text via OxiVoice, producing a caption track with word timings that can be restyled and burned in or exported as sidecar files.
- **Interchange:** EDL (CMX3600), FCPXML, and OpenTimelineIO read and write, so a cut can leave for a colourist or arrive from another NLE.

**Formats:** MP4, MOV, WebM, MKV in and out; image sequences and stills through `Raster`; audio through `oxi-audio`; captions as SRT, VTT, TTML; LUTs as `.cube`; timeline interchange as above. ProRes and HEVC encode depend on the platform hardware path and are reported as unavailable otherwise, never silently downgraded.

**Hard constraints**

- Playback holds frame pacing (no dropped frames at the project rate on reference hardware with proxies on) and audio is the master clock; video drops or repeats frames to follow audio, never the reverse.
- Frame accuracy: seeking to frame N always shows frame N, for variable-frame-rate and open-GOP media.
- Export is reproducible: the same project and settings give the same pixels on the software path.
- Autosave journal makes a crash lose at most seconds of work.

**Milestones**

| Id | Milestone | Done when |
| --- | --- | --- |
| CUT-1 | Playback | Frame-accurate scrub and play of H.264/AV1 on all three platforms, audio-clocked |
| CUT-2 | Edit | Multi-track timeline with the full trim vocabulary, undo journal, `.oxiproj` save and load |
| CUT-3 | Look | GPU compositor, colour tools, scopes, LUTs, transitions, titles |
| CUT-4 | Speed | Hardware decode/encode paths, background proxies, export queue |
| CUT-5 | Interchange | EDL/FCPXML/OTIO round-trip on public sample timelines; captions from OxiVoice |

### 5. OxiWave: DAW and audio studio

A digital audio workstation for recording, editing, mixing and mastering.

**Architecture**

- **Real-time engine (`oxi-dsp`):** the audio thread is sacred. It runs a pre-built, topologically sorted processing graph and obeys these rules without exception: **no heap allocation, no locks, no syscalls, no logging, no unbounded loops, no panics.** All communication with the UI and disk threads goes through wait-free or lock-free single-producer/single-consumer ring buffers (`rtrb`) and atomics. Parameter changes are sent as timestamped events and smoothed per sample. Graph edits are built off-thread and swapped in with an atomic pointer exchange; the old graph is freed on a non-real-time thread.
- **Device I/O:** `cpal` for CoreAudio, WASAPI/ASIO, ALSA/JACK/PipeWire. The engine runs at the device's buffer size (32-1024 frames) and reports round-trip latency, with plugin delay compensation across the graph.
- **Tracks:** audio and MIDI tracks, buses, sends, groups, and a master. Recording is disk-streamed with pre-roll; comping lanes keep every take and let the user assemble a final take by region. Editing is non-destructive with crossfades, fades, clip gain and time-stretch/pitch-shift (a phase-vocoder and a transient-preserving mode).
- **MIDI and instruments:** piano roll, step sequencer, tempo and time-signature maps, quantize and humanize, MIDI 1.0 and MIDI 2.0 UMP input. Built-in instruments: a subtractive/wavetable synth and a sampler (WAV/FLAC multisamples, SFZ mapping).
- **Built-in DSP:** parametric EQ (linear- and minimum-phase), multiband compressor, brickwall look-ahead limiter, convolution reverb (partitioned FFT, zero-latency head), de-esser, gate, delay, chorus/flanger, spectral noise reduction, and **local AI stem separation** (vocals/drums/bass/other) running off the audio thread through `oxi-inference`.
- **Metering:** ITU-R BS.1770-4 / EBU R128 momentary, short-term and integrated loudness, loudness range, and true-peak, via `ebur128`-class code validated against the EBU test set.
- **Plugins:** CLAP first (open, simple ABI), then VST3 and AU. Plugins are third-party native code, so they run out-of-process behind a shared-memory audio bridge by default: a crashing plugin disables its slot and never takes the session down. This is also the safe place for the `unsafe` FFI.
- **Export:** WAV, FLAC, MP3, AAC, Opus and OGG through `oxi-audio`, with dither, sample-rate conversion, and loudness-target normalization.

**Formats:** WAV (16/24/32f, BWF), FLAC, MP3, AAC/M4A, Opus, OGG; MIDI (SMF 0/1); SFZ; `.oxiproj` for sessions; AAF/OMF are out of scope for v1.

**Hard constraints**

- Zero audio-thread allocations, verified in CI by an allocator that aborts on allocation inside the callback (a test-only `GlobalAlloc` guard, in test code only), plus a stress test that runs hours of synthetic load and checks for xruns.
- Sample-accurate event timing and deterministic offline bounce: rendering the same session twice gives bit-identical files.
- Worst-case callback time stays under 50% of the buffer period on reference hardware at 128 frames.
- Everything on the audio path is bounded-time: no `Vec` growth, no hash-map resize, no `Arc` drop that frees on the audio thread.

**Milestones**

| Id | Milestone | Done when |
| --- | --- | --- |
| WV-1 | Engine | Lock-free graph, device I/O, playback and record, allocation-guard CI test passing |
| WV-2 | Edit and mix | Multitrack editor, buses/sends, automation, offline bounce, WAV/FLAC/Opus export |
| WV-3 | DSP suite | EQ, compressor, limiter, reverb, de-esser, meters validated against reference results |
| WV-4 | MIDI | Piano roll, synth and sampler, tempo map |
| WV-5 | Plugins | CLAP hosting out-of-process, then VST3 and AU |
| WV-6 | AI | Stem separation and spectral denoise through the shared model cache |

### 6. OxiVoice: local speech studio

Offline speech-to-text and text-to-speech in one app, and the speech service for the other studios.

**Speech-to-text**

- **Models:** Whisper (several sizes), Moonshine (small, low-latency), and Parakeet-class transducer models, selected by language and hardware.
- **Backends:** Candle on CPU/Metal/CUDA, CoreML on Apple silicon, and Vulkan where available, all through `oxi-inference`. Quantized weights (int8/q4) are the default on laptops.
- **Modes:** real-time microphone dictation with voice-activity detection and streaming partial results; and batch transcription of long files with chunking, overlap merging and resumable progress.
- **Output:** word-level timestamps (forced alignment on top of the model's token timings), punctuation and casing, speaker diarization (a speaker-embedding model plus clustering), and confidence per word so the editor can highlight doubtful text.
- **Export:** SRT, VTT, TTML, plain text, Markdown, DOCX (through `oxi-office`), JSON with word timings, and a caption track handed to OxiCut.

**Text-to-speech**

- **Models:** Kokoro and Piper (fast, small, many languages) and Chatterbox-class voices (larger, expressive), as ONNX or Candle graphs.
- **Script studio:** a multi-speaker script (podcast, audiobook, voiceover) with per-line voice, speed, pitch and pause controls, SSML-subset markup, pronunciation dictionary, and per-sentence re-render so one bad line is fixed without re-synthesizing the chapter.
- **Voice reference cloning:** from a short local reference clip, with no cloud. Because cloning can impersonate people, OxiVoice requires the user to confirm they hold rights to the voice, embeds a machine-readable synthetic-speech marker in the output metadata and, where the format allows, an inaudible watermark. Only the user's local clips are ever used; there is no voice-sharing service.
- **Export:** WAV, MP3 and Opus through `oxi-audio`, chapter markers for audiobooks, or drop clips straight onto an OxiCut / OxiWave timeline.

**Hard constraints**

- Everything runs offline. The only network use anywhere in the suite is the Hub downloading models, on explicit request, after showing size and licence.
- Real-time dictation latency target: under 500 ms from speech to text on Apple silicon with a small model; reported honestly per model and device in the UI.
- Model licences are checked and displayed. Models with non-commercial or restricted licences are never bundled and are marked in the Hub, because the suite itself is MIT/Apache-2.0.
- Quality is measured, not claimed: word error rate on public test sets per model and language, published alongside releases.

**Milestones**

| Id | Milestone | Done when |
| --- | --- | --- |
| VO-1 | Inference proof | One Whisper size gives correct transcripts on CPU and Metal; matches or beats the CPU `rten` path `ml.transcribe` already ships |
| VO-2 | Transcribe | Batch and live STT with word timings, SRT/VTT/DOCX/Markdown export |
| VO-3 | Diarize | Speaker labels, editable transcript with audio sync |
| VO-4 | Speak | Kokoro and Piper TTS, multi-speaker scripts, WAV/MP3/Opus export |
| VO-5 | Clone and polish | Reference-voice cloning with the safeguards above, timeline handoff |

### 7. OxiCAD: parametric 3D CAD and technical drafting

A feature-tree CAD tool for parts, assemblies and dimensioned drawings. This is the highest-risk app in the suite (see [Risks](#risks-and-open-questions)).

**Architecture (`oxi-geom`)**

- **Sketcher:** 2D sketches on planes and faces with a geometric constraint solver: coincident, point-on-curve, horizontal/vertical, parallel, perpendicular, tangent, equal, symmetric, concentric, fixed, and dimensional constraints (distance, angle, radius, diameter). Dimensions are expressions that reference named parameters in a **live parameter spreadsheet** (`width = 2 * height + 3 mm`), with units. The solver is an iterative non-linear least-squares method (Levenberg-Marquardt on the constraint Jacobian) with a planar-graph decomposition to solve independent clusters separately, and it reports degrees of freedom and conflicting or redundant constraints rather than failing silently.
- **Feature tree:** an ordered, parametric history: sketch, extrude (blind, through, to face, symmetric), revolve, sweep, loft, fillet, chamfer, shell, draft, hole wizard, rib, linear/circular/mirror patterns, and boolean CSG (union, cut, intersect). Editing any parameter re-evaluates the tree downstream; failed features are flagged and suspended, not deleted.
- **Kernel:** a B-rep solid modeller: faces (planes, cylinders, cones, spheres, tori, NURBS surfaces), edges (lines, arcs, NURBS curves), and a half-edge topology with tolerances. The pieces, in the order they must be built and proven: NURBS evaluation and fitting, surface/surface intersection, trimmed-face booleans, then fillets and offsets (the genuinely hard part).
- **Persistent naming:** features refer to faces and edges by robust, topology-derived identities, not indices, so a model survives upstream edits ("the fillet stays on the same edge"). This is the unsolved-in-general problem of parametric CAD; the first version uses a documented heuristic, ships tests for the failure cases, and shows the user when a reference was lost instead of silently re-attaching it.
- **Assemblies:** multi-part files, mates (coincident, concentric, distance, angle, gear, slider, hinge), a kinematic solver for motion, interference checks, exploded views and bill of materials.
- **Viewport:** a `wgpu` PBR renderer with matcaps and environment lighting, visible-edge and silhouette rendering, section planes, explode, measure, and hidden-line mode, with GPU picking of faces and edges. Tessellation is adaptive with a deviation bound.
- **Drawings:** orthographic and section/detail views from the solid, hidden-line removal, dimensions and annotations (ISO/ASME styles), title blocks, BOM tables, multi-sheet. Drawings are built as a `Vector` IR and exported as **lossless vector PDF and SVG through Oxibench**, with real text and standard fonts embedded, so output is archivable and diff-able.

**Formats**

| Format | Direction | Notes |
| --- | --- | --- |
| STEP (AP203/AP214/AP242) | read, write | The interchange format that matters. B-rep and assemblies, PMI later |
| IGES | read, write | Legacy surface exchange |
| DXF | read, write | 2D sketches and drawings |
| STL | read, write | Mesh; ASCII and binary |
| 3MF | read, write | Mesh with units and colour, the preferred print handoff |
| OBJ | read, write | Mesh with materials |
| glTF 2.0 / GLB | write (read mesh) | For viewers and the web |
| `.oxiproj` | read, write | Native format, with the feature tree and parameters |
| PDF / SVG | write | Drawings, through the engine |

**Hard constraints**

- **Robustness over features.** Every kernel operation returns a valid solid or a precise error. It never returns a corrupt shape, and it never panics. Operations are fuzzed with random primitive combinations and checked by an independent validity pass (closed shell, consistent orientation, positive volume, Euler characteristic).
- Exact where it matters: robust geometric predicates, explicit tolerance policy (a single modelling tolerance carried in the document), and no silent tolerance widening.
- Solving an interactive sketch of a few hundred constraints stays under one frame.
- STEP import is hostile input like any other: entity-count, nesting and size limits, and no resolution of external references.
- Honest scope: v1 targets prismatic mechanical parts, sheet-free. Freeform surfacing, sheet metal, FEA and CAM are out of scope until after v1.

**Milestones**

| Id | Milestone | Done when |
| --- | --- | --- |
| CAD-1 | Sketch solver | Constraint solver with DOF reporting; DXF import/export; fuzzed |
| CAD-2 | Kernel core | Primitives, extrude, revolve, boolean CSG on planar/quadric solids with validity checks; STL/3MF export |
| CAD-3 | Feature tree | Parameters and spreadsheet, history rebuild, patterns, chamfer, simple fillets, persistent naming v1 |
| CAD-4 | STEP | STEP read/write round-trip on public NIST-style test models |
| CAD-5 | Drawings | Dimensioned multi-view sheets exported as vector PDF/SVG through Oxibench |
| CAD-6 | Assemblies | Mates, interference, exploded view, BOM; shell, draft and variable-radius fillet |

### 8. OxiSlice: 3D-print slicer

A fast slicer that turns meshes into G-code for FDM printers (resin support is a later stretch).

**Architecture (`oxi-slice`)**

- **Mesh intake and repair:** loads STL, 3MF, OBJ and glTF; welds vertices, removes degenerate and duplicate faces, fixes non-manifold edges and holes, resolves self-intersections with a robust (exact-predicate) boolean, and flags what it could not fix. An orientation optimizer scores candidate orientations by overhang area, support volume and print time.
- **Slicing:** a multi-threaded (`rayon`) planar slicer that produces closed, oriented polygon sets per layer with exact integer coordinates (`i64` nanometres, Clipper-style), so offsetting and booleans stay robust. Variable and adaptive layer heights follow surface slope and user-painted regions.
- **Perimeters and seams:** Arachne-style variable-width perimeters, scarf seams, seam painting, fuzzy skin, and elephant-foot compensation.
- **Infill:** gyroid, cubic, cross-hatch, rectilinear, honeycomb, and a lightning (support-less) infill, with adaptive density near surfaces and modifier volumes.
- **Supports:** organic/tree supports and a snug (grid/normal) option, with painted enforcers and blockers, interface layers, and soluble-material profiles.
- **Toolpaths:** travel minimization, retraction and wipe policy, combing, ironing, and **arc fitting** that turns polylines into `G2`/`G3` arcs within a tolerance.
- **Motion-aware G-code:** per-printer profiles encode acceleration, jerk or junction deviation, **input-shaper** settings, and **pressure/linear advance**, and the generator uses them in print-time estimation and in dynamic speed/flow limits. Flavours: Marlin, Klipper, RepRapFirmware, Bambu.
- **Multi-material:** AMS/MMU-style tool changes with a purge/prime tower, wipe-into-infill and flush-volume tables, plus colour painting on the mesh.
- **Preview (`wgpu`):** an interactive per-layer 3D toolpath view coloured by feature type, speed, flow, volumetric flow rate, and layer time, with a layer scrubber and a move scrubber.
- **Estimation:** print time from the real acceleration model (not a naive length/speed), filament length, mass and cost from material profiles.
- **Send:** LAN upload and start to Klipper/Moonraker, OctoPrint and PrusaLink, and Bambu LAN mode. These are the only local-network calls the suite makes, they are user-initiated, authenticated with a token stored in the OS keychain, and absent from the engine and from every non-slicer app. One-click **Send from OxiCAD** passes the mesh with units and re-slices when the part changes.

**Formats:** in: STL, 3MF, OBJ, glTF, STEP via OxiCAD's kernel; out: G-code, 3MF (with print settings), and a binary `.bgcode`-style compact G-code later.

**Hard constraints**

- G-code is verified, not trusted: an independent G-code simulator in CI checks bounds, temperature safety limits, and that every extrusion move belongs to a planned toolpath.
- Slicing a typical 100 k-triangle part with 0.2 mm layers completes in seconds on a laptop, and a multi-hundred-thousand-triangle model stays responsive.
- Machine safety is conservative by default: temperature and speed ceilings come from the printer profile and cannot be exceeded by user presets without an explicit override.
- No silent geometry loss: repair actions are listed to the user.

**Milestones**

| Id | Milestone | Done when |
| --- | --- | --- |
| SL-1 | Slice core | Repair, planar slicing, perimeters, rectilinear infill, G-code for a reference Marlin and Klipper printer |
| SL-2 | Preview | `wgpu` toolpath viewer with layer and speed colouring, time and filament estimate |
| SL-3 | Quality | Adaptive layers, gyroid/cubic/lightning, scarf seams, arc fitting, pressure advance |
| SL-4 | Supports | Tree and snug supports, enforcers/blockers |
| SL-5 | Multi-material and send | Purge tower, colour painting, Klipper/OctoPrint/PrusaLink/Bambu LAN send, OxiCAD handoff |

---

## OxiSuite Hub and the shared model cache

The Hub is a small background-capable app and library, not a launcher you must keep open.

- **Install and update:** lists installed studios, checks for new versions from a signed release manifest on explicit user action, and installs a studio without touching the others.
- **Model cache:** one directory per user (for example `~/.oxisuite/models/`), content-addressed by BLAKE3. A model is downloaded on demand, after the Hub shows its size, licence and which apps use it. Every studio reads from the same directory, so Whisper, Kokoro/Piper, SAM2 and Real-ESRGAN weights exist once on disk. The Hub verifies each file against a manifest of size and BLAKE3 on download and again on load; a mismatch refuses the model. The manifest extends the one `oxi-ml` already checks (size + SHA-256) rather than replacing it, so Oxibench keeps working against the same files.
- **Network rule preserved:** the Hub is the only component that opens network connections to fetch models, and only on a user action. `oxi-inference` and every studio treat the cache as read-only local files, exactly as `oxi-ml` does today ("the shell downloads weights and passes their directory").
- **Handoff broker:** owns the session directory and the `oxisuite://` scheme, launches the target studio, and brokers fragment exchange (see [handoff](#handoff)).
- **Plugin SDK (Phase 4):** a versioned, sandboxed extension surface: WASM components (Component Model) for filters, importers, exporters and scripted tools, with capability grants (no file or network access by default), and the native CLAP/VST3/AU path for audio only. Plugins declare their ids and options as `Tool` descriptors, so the existing schema, docs and MCP machinery list them for free.
- **Offline-first:** every studio runs fully with the Hub absent; without it a studio just cannot download a model or hand off.

---

## Roadmap

Phases are ordered by dependency, not by date. A phase is done when its exit criteria pass, and the next phase does not start on a stub.

```mermaid
flowchart LR
  P0["Phase 0<br/>Oxibench v0.1<br/>(shipped)"]
  P1["Phase 1<br/>Foundation + OxiVoice<br/>+ OxiPixel/OxiVector MVP"]
  P2["Phase 2<br/>OxiWave + OxiCut"]
  P3["Phase 3<br/>OxiCAD + OxiSlice"]
  P4["Phase 4<br/>.oxiproj handoff<br/>Plugin SDK + Hub"]
  P0 --> P1 --> P2 --> P3 --> P4
```

### Phase 0: Oxibench v0.1 (shipped)

Universal file engine, CLI, desktop app, WASM workbench, bindings and MCP. **Exit criteria (met):** 212 registered tools, CI gates on dependency and licence rules, fuzz targets, documented limits. Remaining items before the v0.1.0 tag are tracked in `CHANGELOG.md`.

### Phase 1: foundation, OxiVoice, and the raster/vector MVPs

Build the shared crates first and prove them with the app that needs the least real-time machinery.

- `oxi-ui-kit`: brand tokens, core widgets, accessibility, keyboard maps.
- `oxi-inference`: Candle and CoreML backends behind one trait; GPU forward passes for the models `oxi-ml` already runs on CPU through `rten` (Whisper, Real-ESRGAN, u2netp, ocrs). Model manifest and BLAKE3 verification. Hub MVP: model cache and downloader only.
- `oxi-gpu` and `oxi-scene`: tiled canvas, blend shaders, layer graph, undo journal, first `.oxiproj` writer and reader.
- **OxiVoice** VO-1 to VO-3 (transcription, diarization, caption export).
- **OxiPixel** PX-1 to PX-3 and **OxiVector** VC-1 to VC-2 as MVPs. Both prove `oxi-scene`, `oxi-gpu` and the engine's `Raster`/`Vector` extensions from opposite directions.

**Exit criteria:**
- The CPU `rten` paths in `oxi-ml` gain GPU backends, verified against the CPU results on public test audio and images.
- OxiPixel opens and saves a layered `.oxiproj` and exports PNG/TIFF/EXR through the engine; OxiVector round-trips SVG/PDF through the `Vector` IR.
- The Oxibench CLI size and cold-start numbers in the README benchmark table do not regress.

### Phase 2: OxiWave and OxiCut

The two real-time apps, built on proven foundations.

- `oxi-dsp`: lock-free graph, device I/O, allocation-guard CI test, DSP blocks, metering.
- `oxi-timeline`: tracks, edit operations, keyframes, EDL/FCPXML/OTIO.
- Platform codec crates for VideoToolbox, Media Foundation and VA-API/Vulkan Video, isolated behind a trait, with the pure-Rust fallback.
- **OxiWave** WV-1 to WV-4, then WV-5/WV-6 as capacity allows.
- **OxiCut** CUT-1 to CUT-4, including live captions from OxiVoice.
- **OxiVoice** VO-4 to VO-5 (TTS, cloning with safeguards).

**Exit criteria:**
- OxiWave runs an hour-long multitrack session at 128-frame buffers with zero audio-thread allocations and no xruns on reference hardware.
- OxiCut plays a 4K proxy timeline at project rate with audio as master clock and exports a deterministic software-path render.
- "Auto-Caption with OxiVoice" and "Send Audio to OxiWave" work end to end through the Hub.

### Phase 3: OxiCAD and OxiSlice

The geometry apps, last, because the kernel is the riskiest component and benefits from every earlier foundation.

- `oxi-geom`: constraint solver first, then the B-rep kernel, then STEP.
- `oxi-slice`: repair and slicing core, preview, then quality and supports.
- New `Mesh` and `Brep` IRs proposed to `oxi-core`, with STL/3MF/OBJ/glTF/STEP/DXF codecs landing in the engine so Oxibench itself converts them (`oxi convert part.step part.stl`).
- **OxiCAD** CAD-1 to CAD-5; **OxiSlice** SL-1 to SL-5. "Send Mesh to OxiSlice" and "Export Technical Drawing via Oxibench PDF" ship in this phase.

**Exit criteria:**
- A mechanical part with a sketch, parameters, fillets and a pattern is modelled, saved, re-opened and rebuilt identically; STEP round-trips on a public test set.
- A dimensioned drawing exports as a lossless vector PDF that passes `pdf.validate`.
- OxiSlice produces G-code that prints correctly on at least one Klipper and one Marlin printer, and passes the independent G-code verifier.

### Phase 4: unified handoff, plugin SDK and the full Hub

- Stabilize `.oxiproj` v1 with a public specification, a conformance test corpus and a validator in Oxibench (`oxi validate project.oxiproj`).
- Every handoff in the [handoff table](#handoff) works in both directions with object-id merge.
- Hub gains installer/updater, signed release manifests, and the plugin registry.
- Plugin SDK (WASM component model) with capability grants; CLAP/VST3/AU hosting stabilized in OxiWave.
- Consistency pass: one command palette, one shortcut map, one accessibility baseline (WCAG 2.2 AA) across studios.

**Exit criteria:** a project moves OxiVector → OxiPixel → OxiCut → OxiWave → export with no manual export step and no loss of editability; a third-party plugin runs sandboxed with only its granted capabilities.

---

## Cross-cutting rules

These extend the Oxibench rules to code that cannot follow them verbatim. They are enforced in CI the same way `xtask check-deps` enforces the current ones.

1. **Engine stays frozen and light.** No GPU, audio-device, plugin-host or model-runtime dependency may enter `oxi-core`, any engine family, or the default `oxi-cli` build. `xtask check-deps` gains a rule for it before the first foundation crate lands. Budgets (cold start, binary size) are checked on every release.
2. **Studios never import each other.** They share only foundation crates and the engine, and talk to each other only through `.oxiproj` handoff.
3. **`unsafe` is quarantined.** Foundation crates keep `#![forbid(unsafe_code)]` where possible. The unavoidable cases (OS hardware codecs, plugin ABIs, device I/O if a safe wrapper is not enough) live in dedicated, minimal crates with a documented safety argument per block and Miri/sanitizer coverage where feasible.
4. **Real-time code is its own discipline.** `oxi-dsp`'s audio path and the GPU frame loop follow the rules in their sections, with CI tests that fail on violations (allocation guard, xrun stress, frame-time budget).
5. **Hostile input everywhere.** Every importer (PSD, TIFF, EXR, STEP, DXF, FCPXML, OTIO, MIDI, plugin state) uses `ctx.limits`, returns an `OxiError` with a stable `E-<FAMILY>-<REASON>` code, never panics, has a fuzz target and at least one malformed-input test.
6. **Local only.** The suite never uploads project data and has no telemetry of content. The network is touched only by (a) the Hub fetching models and releases on user action and (b) OxiSlice talking to a printer on the user's LAN on user action.
7. **Deterministic output.** With `ctx.deterministic`, exports are byte-identical for identical input in every studio's export path; `.oxiproj` encoding is deterministic by construction.
8. **Permissive licences only.** MIT, Apache-2.0, BSD, ISC, Zlib, Unicode-3.0, CC0, MPL-2.0. This extends to model weights: non-commercial or restricted weights are never bundled and are labelled in the Hub.
9. **One design system.** Studios consume `assets/brand/` tokens through `oxi-ui-kit`; they do not fork them. One oxide accent per view.
10. **Honest status.** Every feature in the README, the site and the docs is either shipped and tested or marked planned. The "Hard constraints" in this document become test names, not slogans.

---

## Risks and open questions

| Risk | Why it matters | Mitigation |
| --- | --- | --- |
| **B-rep kernel maturity** | Robust booleans, fillets and persistent naming took commercial kernels decades. There is no production-grade pure-Rust equivalent today. | Phase 3 is last. Scope v1 to prismatic parts, fuzz and validate every operation, and decide at CAD-2 (with data) whether to continue in-house or add an optional out-of-process kernel plugin. |
| **Pure-Rust hardware video** | VideoToolbox, Media Foundation and VA-API need FFI. | Isolated, audited platform crates behind a trait; pure-Rust fallback always works. |
| **Real-time Rust ecosystem** | Plugin hosting and device I/O are younger than C++ equivalents (JUCE). | Out-of-process plugin bridge; `cpal` plus thin per-platform shims where needed; own the graph. |
| **Model licences and size** | Best-in-class weights are often non-commercial or multi-GB. | Hub shows size and licence before download; restricted weights never bundled; prefer permissive models and say so in the UI. |
| **Voice cloning misuse** | A local cloner can impersonate people. | Rights confirmation, embedded provenance marker, no sharing service; documented in the app and the licence notes. |
| **Scope** | Seven apps is years of work. | Strict phase gates; each studio ships as a useful MVP before the next starts; the foundation crates are the real deliverable of Phase 1. |
| **PSD / AI fidelity** | Proprietary formats cannot be matched exactly. | Document what is read and written; warn on lossy export; keep `.oxiproj` as the lossless native format. |
| **Contract changes** | New IRs and codecs need changes to `oxi-core`, which is frozen. | Treat each as a versioned proposal reviewed against the existing contract; keep studio-private models in foundation crates until accepted. |

**Open questions**

1. Is a single GUI toolkit (Dioxus with a `wgpu` surface) enough for dense pro-app UI, or do the timeline and node canvases need a dedicated retained-mode layer in `oxi-ui-kit`?
2. Should the suite ship a scripting layer (WASM or Rhai) in Phase 4, or leave extensibility to the plugin SDK?
3. Does the Hub handoff need Windows named pipes and Linux D-Bus variants of `oxisuite://`, or is a plain "write fragment, open with the OS" enough for v1?
4. Which first non-Apple GPU target is the performance reference: Vulkan on Linux, or D3D12 on Windows?

---

*See also: [Architecture](architecture.md) for the Oxibench engine this builds on, [Engine API](engine-api.md) for the `Tool` and IR contract, and the Security chapter for the hostile-input model every importer inherits.*
