/*
 * End-to-end C consumer for liboxi. Built and run by tests/c_consumer.rs:
 *
 *   cc -std=c11 -Wall -Wextra -Werror -pedantic -I include tests/smoke.c \
 *      <liboxi> -o oxi_smoke
 *   ./oxi_smoke <corpus/smoke/valid> <scratch dir>
 *
 * Every string the library hands back is freed with oxi_string_free. Each
 * check prints one line; the exit status is the number of failed checks
 * (capped at 100), so 0 means every check passed.
 */
#include "oxi.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int failures;
static int checks;

static void check(int ok, const char *what, const char *detail) {
    checks += 1;
    if (ok) {
        printf("ok   %s\n", what);
        return;
    }
    failures += 1;
    printf("FAIL %s: %s\n", what, detail != NULL ? detail : "(null)");
}

/* Reads a whole file. Returns NULL on error. `*len` gets the byte count. */
static unsigned char *read_file(const char *path, size_t *len) {
    FILE *file = fopen(path, "rb");
    unsigned char *buf = NULL;
    long size;

    *len = 0;
    if (file == NULL) {
        return NULL;
    }
    if (fseek(file, 0, SEEK_END) != 0 || (size = ftell(file)) < 0 ||
        fseek(file, 0, SEEK_SET) != 0) {
        fclose(file);
        return NULL;
    }
    buf = malloc((size_t)size + 1u);
    if (buf == NULL) {
        fclose(file);
        return NULL;
    }
    if (fread(buf, 1, (size_t)size, file) != (size_t)size) {
        free(buf);
        fclose(file);
        return NULL;
    }
    buf[size] = '\0';
    fclose(file);
    *len = (size_t)size;
    return buf;
}

/* Appends `text` to `out` as a JSON string body (quotes and backslashes escaped). */
static int json_escape(char *out, size_t cap, const char *text) {
    size_t used = strlen(out);
    for (; *text != '\0'; text++) {
        int needs = (*text == '"' || *text == '\\');
        if (used + (size_t)needs + 2u > cap) {
            return 0;
        }
        if (needs) {
            out[used++] = '\\';
        }
        out[used++] = *text;
    }
    out[used] = '\0';
    return 1;
}

static int join(char *out, size_t cap, const char *dir, const char *name) {
    int n = snprintf(out, cap, "%s/%s", dir, name);
    return n > 0 && (size_t)n < cap;
}

/* {"inputs":["<in>"],"output":"<out>","format":"<fmt>","overwrite":true} */
static int recipe_for(char *out, size_t cap, const char *in, const char *dst, const char *fmt) {
    out[0] = '\0';
    if (strlen("{\"inputs\":[\"") + 1u > cap) {
        return 0;
    }
    strcpy(out, "{\"inputs\":[\"");
    if (!json_escape(out, cap, in) || strlen(out) + 13u > cap) {
        return 0;
    }
    strcat(out, "\"],\"output\":\"");
    if (!json_escape(out, cap, dst) || strlen(out) + 13u > cap) {
        return 0;
    }
    strcat(out, "\",\"format\":\"");
    if (!json_escape(out, cap, fmt) || strlen(out) + 21u > cap) {
        return 0;
    }
    strcat(out, "\",\"overwrite\":true}");
    return 1;
}

/* Runs `in` -> `dst` as `fmt`. Returns the exit code; `*body` is summary or error JSON. */
static int convert(oxi_engine *engine, const char *in, const char *dst, const char *fmt,
                   char **body) {
    char recipe[4096];
    *body = NULL;
    if (!recipe_for(recipe, sizeof recipe, in, dst, fmt)) {
        return -1;
    }
    return oxi_run_ex(engine, recipe, NULL, NULL, NULL, body);
}

static int starts_with(const unsigned char *data, size_t len, const char *prefix) {
    size_t n = strlen(prefix);
    return data != NULL && len >= n && memcmp(data, prefix, n) == 0;
}

struct events {
    int count;
    int finished;
};

static void on_event(const char *event_json, void *user_data) {
    struct events *seen = user_data;
    if (seen == NULL || event_json == NULL) {
        return;
    }
    /* The smoke run uses jobs:1, so callbacks do not overlap. */
    seen->count += 1;
    if (strstr(event_json, "\"finished\"") != NULL) {
        seen->finished = 1;
    }
}

static void version_and_abi(void) {
    const char *version = oxi_version();
    check(version != NULL && version[0] != '\0' && strchr(version, '.') != NULL,
          "oxi_version is a dotted version", version);
    check(oxi_abi_version() == OXI_ABI_VERSION, "oxi_abi_version == OXI_ABI_VERSION", NULL);
    check(OXI_ABI_VERSION == 1u, "OXI_ABI_VERSION is 1", NULL);
}

static void config_errors(void) {
    char *err = NULL;
    oxi_engine *bad = oxi_engine_new_ex("{", &err);
    check(bad == NULL && err != NULL && strstr(err, "E-CONFIG-PARSE") != NULL,
          "bad config -> NULL + E-CONFIG-PARSE", err);
    oxi_engine_free(bad);
    oxi_string_free(err);

    static char sentinel[] = "sentinel";
    err = sentinel;
    bad = oxi_engine_new_ex("", &err);
    check(bad != NULL && err == NULL, "empty config -> engine, NULL error slot", NULL);
    oxi_engine_free(bad);
}

static void tools_and_probe(oxi_engine *engine, const char *pdf_path) {
    char *json = NULL;
    unsigned char *bytes;
    size_t len;
    int code;

    code = oxi_tools(engine, &json);
    check(code == OXI_OK && json != NULL && strstr(json, "\"tools\"") != NULL &&
              strstr(json, "\"pdf.") != NULL,
          "oxi_tools lists pdf tools", json);
#ifdef __APPLE__
    check(json != NULL && strstr(json, "\"apple.encode.heic\"") != NULL,
          "oxi_tools lists apple.encode.heic on macOS", NULL);
#endif
    oxi_string_free(json);

    json = NULL;
    code = oxi_probe(engine, pdf_path, &json);
    check(code == OXI_OK && json != NULL && strstr(json, "\"pdf\"") != NULL,
          "oxi_probe hello.pdf reports pdf", json);
    oxi_string_free(json);

    bytes = read_file(pdf_path, &len);
    json = NULL;
    code = oxi_probe_bytes(engine, bytes, len, NULL, &json);
    check(bytes != NULL && code == OXI_OK && json != NULL && strstr(json, "\"pdf\"") != NULL,
          "oxi_probe_bytes hello.pdf reports pdf", json);
    oxi_string_free(json);
    free(bytes);

    json = NULL;
    code = oxi_probe_bytes(engine, NULL, 4, NULL, &json);
    check(code == OXI_ERR_USAGE && json != NULL && strstr(json, "E-USAGE") != NULL,
          "oxi_probe_bytes NULL data -> usage error", json);
    oxi_string_free(json);
}

static void pdf_svg_round(oxi_engine *engine, const char *corpus, const char *scratch) {
    char in[1024], out[1024];
    char *body = NULL;
    unsigned char *data;
    size_t len;
    int code;

    if (!join(in, sizeof in, corpus, "hello.pdf") || !join(out, sizeof out, scratch, "hello.svg")) {
        check(0, "pdf -> svg paths fit", NULL);
        return;
    }
    code = convert(engine, in, out, "svg", &body);
    check(code == OXI_OK, "hello.pdf -> svg exits 0", body);
    oxi_string_free(body);
    data = read_file(out, &len);
    check(data != NULL && strstr((const char *)data, "<svg") != NULL, "svg output has <svg",
          data != NULL ? "no <svg in output" : "output missing");
    free(data);

    if (!join(in, sizeof in, corpus, "tiny.svg") || !join(out, sizeof out, scratch, "tiny.pdf")) {
        check(0, "svg -> pdf paths fit", NULL);
        return;
    }
    code = convert(engine, in, out, "pdf", &body);
    check(code == OXI_OK, "tiny.svg -> pdf exits 0", body);
    oxi_string_free(body);
    data = read_file(out, &len);
    check(starts_with(data, len, "%PDF-"), "pdf output starts with %PDF-",
          data != NULL ? "bad magic" : "output missing");
    free(data);
}

static void no_route(oxi_engine *engine, const char *corpus, const char *scratch) {
    char in[1024], out[1024];
    char *body = NULL;
    int code;

    if (!join(in, sizeof in, corpus, "tiny.png") || !join(out, sizeof out, scratch, "tiny.docx")) {
        check(0, "png -> docx paths fit", NULL);
        return;
    }
    code = convert(engine, in, out, "docx", &body);
    check(code != OXI_OK && body != NULL && strstr(body, "\"code\":\"E-NO-ROUTE\"") != NULL &&
              strstr(body, "\"message\"") != NULL && strstr(body, "\"exit_code\"") != NULL,
          "tiny.png -> docx is structured E-NO-ROUTE", body);
    check(code == OXI_ERR_UNSUPPORTED, "E-NO-ROUTE exits OXI_ERR_UNSUPPORTED", body);
    oxi_string_free(body);
}

static void json_yaml_events_cancel(oxi_engine *engine, const char *corpus, const char *scratch) {
    char in[1024], out[1024], recipe[4096];
    struct events seen = {0, 0};
    char *body = NULL;
    oxi_cancel *cancel;
    unsigned char *data;
    size_t len;
    int code;

    if (!join(in, sizeof in, corpus, "note.json") || !join(out, sizeof out, scratch, "note.yaml") ||
        !recipe_for(recipe, sizeof recipe, in, out, "yaml")) {
        check(0, "json -> yaml paths fit", NULL);
        return;
    }
    code = oxi_run_ex(engine, recipe, on_event, &seen, NULL, &body);
    check(code == OXI_OK && body != NULL && strstr(body, "\"outputs\"") != NULL,
          "note.json -> yaml summary", body);
    check(seen.count >= 2 && seen.finished, "event callback saw started..finished", NULL);
    oxi_string_free(body);
    data = read_file(out, &len);
    check(data != NULL && len > 0, "yaml output written", NULL);
    free(data);

    check(oxi_run(engine, recipe, NULL, NULL) == OXI_OK, "oxi_run without events", NULL);

    body = NULL;
    code = oxi_explain(engine, recipe, &body);
    check(code == OXI_OK && body != NULL && strstr(body, "\"lines\"") != NULL, "oxi_explain",
          body);
    oxi_string_free(body);

    cancel = oxi_cancel_new();
    oxi_cancel_trigger(cancel);
    oxi_cancel_trigger(cancel);
    body = NULL;
    code = oxi_run_ex(engine, recipe, NULL, NULL, cancel, &body);
    check(code == OXI_ERR_CANCELLED && body != NULL && strstr(body, "E-CANCELLED") != NULL,
          "triggered cancel -> 130 E-CANCELLED", body);
    oxi_string_free(body);
    oxi_cancel_free(cancel);

    check(oxi_run(NULL, recipe, NULL, NULL) == OXI_ERR_USAGE, "NULL engine -> usage", NULL);
    body = NULL;
    code = oxi_run_ex(engine, "{", NULL, NULL, NULL, &body);
    check(code == OXI_ERR_USAGE && body != NULL && strstr(body, "E-JOB-PARSE") != NULL,
          "broken recipe -> E-JOB-PARSE", body);
    oxi_string_free(body);
}

#ifdef __APPLE__
static void heic_round(oxi_engine *engine, const char *corpus, const char *scratch) {
    char in[1024], heic[1024], jpeg[1024];
    char *body = NULL;
    unsigned char *data;
    size_t len;
    int code;

    if (!join(in, sizeof in, corpus, "tiny.png") || !join(heic, sizeof heic, scratch, "tiny.heic") ||
        !join(jpeg, sizeof jpeg, scratch, "tiny.jpg")) {
        check(0, "heic paths fit", NULL);
        return;
    }
    code = convert(engine, in, heic, "heic", &body);
    check(code == OXI_OK, "tiny.png -> heic exits 0 (macOS ImageIO)", body);
    oxi_string_free(body);
    data = read_file(heic, &len);
    check(data != NULL && len > 12 && memcmp(data + 4, "ftyp", 4) == 0,
          "heic output is an ISO-BMFF ftyp box", data != NULL ? "bad magic" : "output missing");
    free(data);

    code = convert(engine, heic, jpeg, "jpeg", &body);
    check(code == OXI_OK, "tiny.heic -> jpeg exits 0", body);
    oxi_string_free(body);
    data = read_file(jpeg, &len);
    check(data != NULL && len > 3 && data[0] == 0xff && data[1] == 0xd8 && data[2] == 0xff,
          "jpeg output starts with FF D8 FF", data != NULL ? "bad magic" : "output missing");
    free(data);
}
#endif

int main(int argc, char **argv) {
    char pdf_path[1024];
    oxi_engine *engine;

    if (argc != 3) {
        fprintf(stderr, "usage: %s <corpus/smoke/valid> <scratch dir>\n", argv[0]);
        return 2;
    }
    if (!join(pdf_path, sizeof pdf_path, argv[1], "hello.pdf")) {
        fprintf(stderr, "corpus path too long\n");
        return 2;
    }

    version_and_abi();
    config_errors();

    engine = oxi_engine_new("{\"jobs\":1,\"deterministic\":true}");
    check(engine != NULL, "oxi_engine_new", NULL);
    if (engine == NULL) {
        return 1;
    }

    tools_and_probe(engine, pdf_path);
    pdf_svg_round(engine, argv[1], argv[2]);
    no_route(engine, argv[1], argv[2]);
    json_yaml_events_cancel(engine, argv[1], argv[2]);
#ifdef __APPLE__
    heic_round(engine, argv[1], argv[2]);
#endif

    oxi_engine_free(engine);
    oxi_engine_free(NULL);
    oxi_cancel_free(NULL);
    oxi_cancel_trigger(NULL);
    oxi_string_free(NULL);

    printf("%d/%d checks passed\n", checks - failures, checks);
    return failures > 100 ? 100 : failures;
}
