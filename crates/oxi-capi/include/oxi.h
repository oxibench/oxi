/*
 * oxi.h — C ABI for liboxi (Oxibench), ABI version 1.
 *
 * This is the stable header. It matches the `extern "C"` exports in
 * `crates/oxi-capi/src/lib.rs`. `cbindgen.toml` can regenerate a draft;
 * keep `oxi_engine` and `oxi_cancel` as incomplete types (a zero-length
 * array is not C99).
 *
 * Strings returned through `char **` are owned by the caller and freed with
 * `oxi_string_free`. `oxi_version` is a static string: do not free it.
 * Event JSON passed to `oxi_event_cb` is valid only for that call.
 *
 * Exit codes match the CLI: 0 ok, 1 internal, 2 usage, 3 unsupported,
 * 4 corrupt, 5 limit, 6 password, 7 partial batch, 130 cancelled.
 * A NULL engine, recipe, path or data pointer returns 2 and, when the
 * `char **` out-parameter is non-NULL, writes error JSON there.
 */
#ifndef OXI_H
#define OXI_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/** ABI version returned by `oxi_abi_version`. Bump only on a breaking change. */
#define OXI_ABI_VERSION 1u

#define OXI_OK 0
#define OXI_ERR_INTERNAL 1
#define OXI_ERR_USAGE 2
#define OXI_ERR_UNSUPPORTED 3
#define OXI_ERR_CORRUPT 4
#define OXI_ERR_LIMIT 5
#define OXI_ERR_PASSWORD 6
#define OXI_ERR_PARTIAL 7
#define OXI_ERR_CANCELLED 130

/** Opaque engine. One per process is enough; concurrent runs share it. */
typedef struct oxi_engine oxi_engine;

/** Opaque cancel flag. Clone-like: triggering it stops a run that holds it. */
typedef struct oxi_cancel oxi_cancel;

/**
 * Called once per engine event, possibly from a worker thread, possibly
 * overlapping another call. `event_json` is NUL-terminated and valid only
 * until this function returns. Do not free it. Synchronize `user_data`.
 */
typedef void (*oxi_event_cb)(const char *event_json, void *user_data);

/** Static NUL-terminated package version. Do not free. */
const char *oxi_version(void);

/** ABI version. `OXI_ABI_VERSION` (1) on success. */
uint32_t oxi_abi_version(void);

/**
 * Engine from config JSON. NULL or "" uses defaults. Returns NULL if the
 * config is invalid or the worker pool cannot start.
 */
oxi_engine *oxi_engine_new(const char *config_json);

/**
 * Like `oxi_engine_new`. On failure writes error JSON to `*err_json` when
 * `err_json` is non-NULL (free it with `oxi_string_free`). On success stores
 * NULL there.
 */
oxi_engine *oxi_engine_new_ex(const char *config_json, char **err_json);

/** Free an engine. NULL is a no-op. Do not use `engine` after this returns. */
void oxi_engine_free(oxi_engine *engine);

/** A cancel flag that is not yet triggered. */
oxi_cancel *oxi_cancel_new(void);

/** Ask runs holding this flag to stop. NULL is a no-op. Safe to call twice. */
void oxi_cancel_trigger(oxi_cancel *cancel);

/** Free a cancel flag. NULL is a no-op. */
void oxi_cancel_free(oxi_cancel *cancel);

/**
 * Run a recipe. `on_event` may be NULL to drop events. Returns the CLI exit
 * code. NULL `engine` or `recipe_json` returns `OXI_ERR_USAGE`.
 */
int oxi_run(oxi_engine *engine, const char *recipe_json, oxi_event_cb on_event,
            void *user_data);

/**
 * Like `oxi_run`. `cancel` may be NULL. When `out_summary_json` is non-NULL,
 * stores summary JSON on a finished run (including a partial batch) or error
 * JSON when the job itself is rejected or cancelled. Free that string with
 * `oxi_string_free`.
 */
int oxi_run_ex(oxi_engine *engine, const char *recipe_json,
               oxi_event_cb on_event, void *user_data, oxi_cancel *cancel,
               char **out_summary_json);

/**
 * Probe a filesystem path. On success `*out_json` is the probe report.
 * On failure it is error JSON when `out_json` is non-NULL. NULL `engine` or
 * `path` returns `OXI_ERR_USAGE`.
 */
int oxi_probe(oxi_engine *engine, const char *path, char **out_json);

/**
 * Probe `len` bytes. `name_hint` may be NULL. `data` NULL with `len` 0 probes
 * an empty buffer. `data` NULL with `len` > 0 is `OXI_ERR_USAGE`.
 */
int oxi_probe_bytes(oxi_engine *engine, const uint8_t *data, size_t len,
                    const char *name_hint, char **out_json);

/**
 * Every tool in this build, codecs included, as
 * `{"schema_version":1,"tools":[...]}`. Each tool matches `oxi tools --json`.
 */
int oxi_tools(oxi_engine *engine, char **out_json);

/**
 * What a recipe would run: `{"schema_version":1,"lines":[...]}`.
 * Does not write outputs.
 */
int oxi_explain(oxi_engine *engine, const char *recipe_json,
                char **out_json);

/** Free a string returned through a `char **` out-parameter. NULL is a no-op. */
void oxi_string_free(char *ptr);

#ifdef __cplusplus
}
#endif

#endif /* OXI_H */
