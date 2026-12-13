/* End-to-end smoke test for liboxi. Compile with cc -std=c99. */
#include "oxi.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int saw_finished;

static void on_event(const char *event_json, void *user_data) {
    int *count = user_data;
    if (count != NULL) {
        *count += 1;
    }
    if (event_json != NULL && strstr(event_json, "\"finished\"") != NULL) {
        saw_finished = 1;
    }
}

static void fail(const char *message) {
    fprintf(stderr, "c_smoke: %s\n", message);
}

static char *must_read(const char *path) {
    FILE *file = fopen(path, "rb");
    long size;
    char *buf;
    if (file == NULL) {
        return NULL;
    }
    if (fseek(file, 0, SEEK_END) != 0) {
        fclose(file);
        return NULL;
    }
    size = ftell(file);
    if (size < 0) {
        fclose(file);
        return NULL;
    }
    if (fseek(file, 0, SEEK_SET) != 0) {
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
    return buf;
}

int main(void) {
    char json_path[128];
    char yaml_path[128];
    char recipe[512];
    oxi_engine *engine;
    char *tools = NULL;
    char *probe = NULL;
    char *summary = NULL;
    char *err = NULL;
    char *yaml;
    const char *version;
    int events = 0;
    int code;
    FILE *file;
    int pid = (int)getpid();

    version = oxi_version();
    if (version == NULL || version[0] == '\0') {
        fail("oxi_version");
        return 1;
    }
    if (oxi_abi_version() != OXI_ABI_VERSION || oxi_abi_version() != 1u) {
        fail("oxi_abi_version");
        return 1;
    }

    engine = oxi_engine_new(NULL);
    if (engine == NULL) {
        fail("oxi_engine_new");
        return 1;
    }

    code = oxi_tools(engine, &tools);
    if (code != OXI_OK || tools == NULL || strstr(tools, "\"tools\"") == NULL) {
        fprintf(stderr, "c_smoke: oxi_tools -> %d %s\n", code, tools != NULL ? tools : "(null)");
        oxi_string_free(tools);
        oxi_engine_free(engine);
        return 1;
    }
    oxi_string_free(tools);

    snprintf(json_path, sizeof json_path, "/tmp/oxi-c-smoke-%d.json", pid);
    snprintf(yaml_path, sizeof yaml_path, "/tmp/oxi-c-smoke-%d.yaml", pid);
    file = fopen(json_path, "wb");
    if (file == NULL) {
        fail("fopen json");
        oxi_engine_free(engine);
        return 1;
    }
    {
        const char *payload = "{\"hello\":\"world\"}\n";
        size_t payload_len = strlen(payload);
        if (fwrite(payload, 1, payload_len, file) != payload_len) {
            fclose(file);
            fail("fwrite json");
            oxi_engine_free(engine);
            return 1;
        }
    }
    fclose(file);

    code = oxi_probe(engine, json_path, &probe);
    if (code != OXI_OK || probe == NULL || strstr(probe, "\"json\"") == NULL) {
        fprintf(stderr, "c_smoke: oxi_probe -> %d %s\n", code, probe != NULL ? probe : "(null)");
        oxi_string_free(probe);
        oxi_engine_free(engine);
        remove(json_path);
        return 1;
    }
    oxi_string_free(probe);

    snprintf(recipe, sizeof recipe,
             "{\"inputs\":[\"%s\"],\"output\":\"%s\",\"format\":\"yaml\",\"overwrite\":true}",
             json_path, yaml_path);
    code = oxi_run_ex(engine, recipe, on_event, &events, NULL, &summary);
    if (code != OXI_OK || !saw_finished || events < 2) {
        fprintf(stderr, "c_smoke: oxi_run_ex -> %d events=%d finished=%d %s\n", code, events,
                saw_finished, summary != NULL ? summary : "(null)");
        oxi_string_free(summary);
        oxi_engine_free(engine);
        remove(json_path);
        remove(yaml_path);
        return 1;
    }
    oxi_string_free(summary);

    yaml = must_read(yaml_path);
    if (yaml == NULL || strstr(yaml, "hello") == NULL || strstr(yaml, "world") == NULL) {
        fprintf(stderr, "c_smoke: yaml was %s\n", yaml != NULL ? yaml : "(missing)");
        free(yaml);
        oxi_engine_free(engine);
        remove(json_path);
        remove(yaml_path);
        return 1;
    }
    free(yaml);

    code = oxi_run(NULL, recipe, NULL, NULL);
    if (code != OXI_ERR_USAGE) {
        fprintf(stderr, "c_smoke: null engine -> %d\n", code);
        oxi_engine_free(engine);
        remove(json_path);
        remove(yaml_path);
        return 1;
    }

    {
        oxi_engine *bad = oxi_engine_new_ex("{", &err);
        if (bad != NULL || err == NULL || strstr(err, "E-CONFIG-PARSE") == NULL) {
            fprintf(stderr, "c_smoke: bad config %s\n", err != NULL ? err : "(null)");
            oxi_engine_free(bad);
            oxi_string_free(err);
            oxi_engine_free(engine);
            remove(json_path);
            remove(yaml_path);
            return 1;
        }
        oxi_string_free(err);
    }

    oxi_string_free(NULL);
    oxi_engine_free(engine);
    oxi_engine_free(NULL);
    remove(json_path);
    remove(yaml_path);
    printf("c_smoke: ok (%s)\n", version);
    return 0;
}
