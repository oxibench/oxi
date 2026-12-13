# `@oxibench/oxi`

Node.js bindings for the [Oxibench](https://github.com/oxibench/oxi) engine. One native addon runs a job and probes a file. `convert`, `tools` and the pipeline builder are JavaScript on top of those two calls, so a new engine tool shows up here without a binding change.

Work runs on the libuv thread pool and returns a promise. The prebuilt packages under `npm/<triple>/` are optional dependencies, so `npm install` does not compile.

```js
import { convert, probe, pipeline, tools, Engine } from "@oxibench/oxi";

await convert("report.docx", "report.pdf");

const info = await probe("scan.pdf");
console.log(info.format, info.flags);

const png = await pipeline("photo.png")
  .compress({ quality: 70 })
  .run();

await pipeline("photo.png")
  .step("image.compress", { quality: 70 })
  .save("small.jpg", { overwrite: true });

for (const tool of tools()) {
  console.log(tool.id, tool.summary);
}
```

## Inputs and outputs

An input is a path, a `Buffer` or `Uint8Array` (with an optional `name`), a Node `Readable`, or an array of those. A stream is read up to the engine's input limit and then rejected with `E-LIMIT-INPUT`.

```js
import { Readable } from "node:stream";

await convert(
  { stream: Readable.from([Buffer.from('{"a":1}')]), name: "a.json" },
  "a.yaml",
);

const stream = await convert(
  { data: Buffer.from('{"a":1}'), name: "a.json" },
  { type: "stream" },
  { format: "yaml" },
);
```

An output string is a file, a directory when it ends in `/`, or a template when it contains `{stem}`, `{name}`, `{ext}`, `{n}` or `{page}`. A directory does not name a format, so pass `format` (or a pipeline step) when you write one. Omit the output and the promise resolves to buffers. `{ type: "stream" }` (and `pipeline(...).stream()`) is a `Readable` of those buffers. `readable.summary` is the run result.

## Pipeline

```js
const recipe = pipeline({ data, name: "notes.json" })
  .step("data.format", { indent: 2 })
  .minify()
  .toRecipe();

const lines = await pipeline({ data, name: "notes.json" })
  .format({ indent: 2 })
  .explain();
```

`.compress({ quality: 70 })` is `.step("compress", { quality: 70 })`. Option names are the tool's (`quality`, `indent`), the same ones `tools()` lists. `toRecipe()` does not read a stream; pass a path or a buffer.

## Events and cancellation

Every run promise is an async iterator of the engine's event objects (`started`, `progress`, `warning`, `output`, `error`, `finished`). `onEvent` receives the same objects. Aborting the signal rejects with `code === "E-CANCELLED"` and `exitCode === 130`.

```js
const ac = new AbortController();
const pending = convert("in.json", "out.yaml", {
  signal: ac.signal,
  onEvent(event) {
    if (event.event === "progress") console.log(event.done, event.total);
  },
});
for await (const event of pending) {
  if (event.event === "error") ac.abort();
}
```

## Errors

Failures reject with `OxiError`: `code`, `message`, `hint`, `exitCode`, `location`. A batch where some inputs succeed resolves with `ok: false` and a `failures` array. A Rust panic becomes a rejected promise (`E-INTERNAL`), not a process abort.

## Engine

Module-level functions use one default engine. Build another to change limits or the thread count:

```js
const engine = new Engine({
  jobs: 2,
  deterministic: true,
  limits: { maxInputBytes: 32 * 1024 * 1024, timeoutMs: 0 },
});
await engine.convert("a.json", "a.yaml");
```

Unknown config keys fail with `E-CONFIG-PARSE`.

## Building

`npm run build` compiles the addon for the host and copies it into `npm/<triple>/`. CI cross-compiles the other seven triples (Linux glibc and musl, macOS, Windows, x64 and arm64). This checkout enables the full default engine family set (`pdf`, `image`, `office`, `slides`, `sheet`, `archive`, `data`, `font`, `crypto`, `text`).

## Licence

MIT OR Apache-2.0. The native addon is built with [napi-rs](https://napi.rs) (`napi`, `napi-derive`, `napi-build`, `@napi-rs/cli`), which is MIT.
