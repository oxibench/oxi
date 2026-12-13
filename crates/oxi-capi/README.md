# oxi-capi

C ABI for the Oxibench engine. The library cargo builds is `liboxi_capi`. The installed SONAME is `liboxi.so.1` (ABI version 1). Format logic stays in the engine; this crate only crosses the C boundary.

The header is [`include/oxi.h`](include/oxi.h). It is C99. `cbindgen.toml` can draft a replacement (`cbindgen --config crates/oxi-capi/cbindgen.toml --crate oxi-capi --output crates/oxi-capi/include/oxi.h`). Keep `oxi_engine` and `oxi_cancel` as incomplete structs: cbindgen prints a zero-length array, which is not C99.

## Build

```sh
cargo build -p oxi-capi
```

That writes, under `target/debug` (or `target/release`):

| Artifact | Crate type |
| --- | --- |
| `liboxi_capi.so` / `liboxi_capi.dylib` / `oxi_capi.dll` | `cdylib` |
| `liboxi_capi.a` / `oxi_capi.lib` | `staticlib` |
| `liboxi_capi.rlib` | Rust tests |

The crate name stays `oxi_capi` so it can depend on the `oxi` crate. Link with `-loxi_capi`.

The macOS install name is `@rpath/liboxi.1.dylib` and the Linux SONAME is `liboxi.so.1`, so the loader looks for that name, not `liboxi_capi`. Create it next to the library first, then build the consumer into the same directory so `@loader_path` (Linux: `$ORIGIN`) finds it. From the repository root:

```sh
ln -sfn liboxi_capi.dylib target/debug/liboxi.1.dylib   # macOS
ln -sfn liboxi_capi.so target/debug/liboxi.so.1         # Linux

cc -std=c11 -Wall -Wextra -Werror -pedantic \
  -I crates/oxi-capi/include \
  crates/oxi-capi/tests/smoke.c \
  -L target/debug -loxi_capi \
  -Wl,-rpath,@loader_path \
  -o target/debug/oxi_smoke
target/debug/oxi_smoke corpus/smoke/valid /tmp/oxi-smoke-out
```

On Linux use `-Wl,-rpath,'$ORIGIN'` instead of `@loader_path`. To put the executable elsewhere, copy both library names beside it or pass `-Wl,-rpath,<dir>` for the directory that holds `liboxi.1.dylib` / `liboxi.so.1`.

`cargo test -p oxi-capi` does all of this for you: `tests/c_consumer.rs` compiles `tests/smoke.c` with `$CC` (default `cc`) against the cdylib from the same test build and runs it on `corpus/smoke/valid` (probe, PDF→SVG, SVG→PDF, a structured `E-NO-ROUTE`, events, cancel, and PNG→HEIC→JPEG on macOS). It also compiles `oxi.h` alone as C99 and C++11. `tests/header_parity.rs` fails if a `#[unsafe(no_mangle)]` export in `src/lib.rs` and its prototype or doc comment in `oxi.h` drift apart.

On macOS the crate links the facade's `apple` feature (Vision OCR, barcodes, native HEIC codecs); elsewhere it links the default family set.

Static link: the cdylib is enough for callers. For `liboxi_capi.a`, pass the native libraries rustc wants:

```sh
cargo rustc -p oxi-capi -- --print native-static-libs
```

## ABI version

`oxi_abi_version()` returns `1` (`OXI_ABI_VERSION`).

| Platform | What changes on a break |
| --- | --- |
| Linux, BSD | SONAME `liboxi.so.1` → `liboxi.so.2` |
| macOS | compatibility version `1.0.0`, install name `liboxi.1.dylib` → `liboxi.2.dylib` |
| Windows | no SONAME; ship a new DLL name and a new `oxi_abi_version` |

Add fields to JSON inside a major version. Do not remove or rename an export, a struct, or an exit code without bumping the ABI. `oxi_version()` is the Rust package version and is not the ABI.

Exit codes match the CLI: 0 ok, 1 internal, 2 usage, 3 unsupported, 4 corrupt, 5 limit, 6 password, 7 partial batch, 130 cancelled.

## Memory

- `oxi_version` is a static string. Do not free it.
- Strings stored through `char **` belong to the caller. Free them with `oxi_string_free`. NULL is safe.
- `oxi_engine_free(NULL)`, `oxi_cancel_free(NULL)` and `oxi_cancel_trigger(NULL)` are no-ops.
- Do not free an engine or a cancel flag twice, and do not call into an engine after freeing it.
- A run holds its own reference, so freeing the handle from that run's event callback does not free the engine still running. The pointer is dead afterwards.
- Event JSON is valid only until the callback returns. Do not free it. Callbacks can run on worker threads and can overlap; synchronize `user_data`.
- NULL engine, recipe, path, or a NULL byte pointer with a non-zero length returns 2 and writes error JSON when the out-pointer is non-NULL.

Config NULL or `""` is the library defaults. A panic inside an export becomes exit code 1 (or a NULL handle) and does not unwind into C.

## Example

```c
#include "oxi.h"
#include <stdio.h>

static void on_event(const char *event_json, void *user_data) {
    (void)user_data;
    printf("%s\n", event_json);
}

int main(void) {
    oxi_engine *engine = oxi_engine_new("{\"jobs\":2}");
    char *summary = NULL;
    const char *recipe =
        "{\"inputs\":[\"hello.json\"],\"output\":\"hello.yaml\",\"format\":\"yaml\"}";
    int code;

    if (engine == NULL) {
        return OXI_ERR_INTERNAL;
    }
    code = oxi_run_ex(engine, recipe, on_event, NULL, NULL, &summary);
    if (summary != NULL) {
        fprintf(code == OXI_OK ? stdout : stderr, "%s\n", summary);
        oxi_string_free(summary);
    }
    oxi_engine_free(engine);
    return code;
}
```
