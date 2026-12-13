/* Oxibench Simple mode · Data, Crypto/Privacy, Text, Developer, Design & Calculator engines.
 * Pure vanilla ES2022, zero external dependencies, zero unsafe innerHTML.
 */
"use strict";

(function () {
  const E = (window.OXI_ENGINES = window.OXI_ENGINES || {});

  /* ------------------------------------------------ helpers */
  function parseCsv(text) {
    const rows = [];
    let row = [], cell = "", inQ = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQ) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cell += ch;
      } else {
        if (ch === '"') inQ = true;
        else if (ch === ",") { row.push(cell); cell = ""; }
        else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
        else if (ch !== "\r") cell += ch;
      }
    }
    if (cell.length || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((c) => c !== ""));
  }

  function toCsv(rows) {
    return rows.map((r) => r.map((c) => {
      const s = String(c ?? "");
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(",")).join("\n");
  }

  function toYaml(val, indent = 0) {
    const sp = "  ".repeat(indent);
    if (val === null || val === undefined) return "null";
    if (typeof val === "boolean" || typeof val === "number") return String(val);
    if (typeof val === "string") return /[:#\n"']|^\s|\s$/.test(val) || val === "" ? JSON.stringify(val) : val;
    if (Array.isArray(val)) {
      if (!val.length) return "[]";
      return val.map((item) => typeof item === "object" && item !== null
        ? `${sp}-\n${toYaml(item, indent + 1)}`
        : `${sp}- ${toYaml(item, 0)}`).join("\n");
    }
    const entries = Object.entries(val);
    if (!entries.length) return "{}";
    return entries.map(([k, v]) => (typeof v === "object" && v !== null)
      ? `${sp}${k}:\n${toYaml(v, indent + 1)}`
      : `${sp}${k}: ${toYaml(v, 0)}`).join("\n");
  }

  function fromSimpleYaml(text) {
    const out = {};
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#")) continue;
      const idx = line.indexOf(":");
      if (idx < 0) continue;
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (v === "true") out[k] = true;
      else if (v === "false") out[k] = false;
      else if (v === "null") out[k] = null;
      else if (/^-?\d+(\.\d+)?$/.test(v)) out[k] = Number(v);
      else out[k] = v.replace(/^["']|["']$/g, "");
    }
    return out;
  }

  function toToml(obj) {
    const lines = [];
    for (const [k, v] of Object.entries(obj)) {
      if (v !== null && typeof v === "object" && !Array.isArray(v)) {
        lines.push(`\n[${k}]`);
        for (const [sk, sv] of Object.entries(v)) lines.push(`${sk} = ${JSON.stringify(sv)}`);
      } else {
        lines.push(`${k} = ${JSON.stringify(v)}`);
      }
    }
    return lines.join("\n").trim();
  }

  function flattenObj(obj, prefix = "", out = {}) {
    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
      for (const [k, v] of Object.entries(obj)) flattenObj(v, prefix ? `${prefix}.${k}` : k, out);
    } else if (Array.isArray(obj)) {
      obj.forEach((v, i) => flattenObj(v, `${prefix}[${i}]`, out));
    } else {
      out[prefix || "value"] = obj;
    }
    return out;
  }

  function sortKeys(v) {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
    }
    return v;
  }

  function diffLines(a, b) {
    const A = a.split(/\r?\n/), B = b.split(/\r?\n/);
    const out = [];
    let i = 0, j = 0;
    while (i < A.length || j < B.length) {
      if (i < A.length && j < B.length && A[i] === B[j]) {
        out.push({ t: "eq", v: `  ${A[i]}` }); i++; j++;
      } else if (j < B.length && (i >= A.length || B.indexOf(A[i], j) > j)) {
        out.push({ t: "add", v: `+ ${B[j]}` }); j++;
      } else {
        out.push({ t: "del", v: `- ${A[i]}` }); i++;
      }
    }
    return out;
  }

  /* ------------------------------------------------ DATA ENGINE */
  E.data = function runData(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "json";
    const { el } = ctx;
    const sampleJson = JSON.stringify({ project: "Oxibench", version: "0.1.0", localOnly: true, binaryMiB: 30.1, tools: ["pdf.merge", "image.compress", "apple.ocr"] }, null, 2);
    const sampleCsv = "name,role,ms\npdf.merge,transform,16.9\noffice.md,convert,14.6\ncrypto.hash,inspect,7.8\npdf.merge,transform,16.9";

    const inA = el("textarea", { value: mode.startsWith("csv") ? sampleCsv : sampleJson });
    const inB = el("textarea", { value: JSON.stringify({ project: "Oxibench", version: "0.1.0", localOnly: true, binaryMiB: 30.1, tools: ["pdf.merge", "apple.ocr", "pdf.to-svg"] }, null, 2) });
    const pathIn = el("input", { type: "text", value: "$.tools[*]" });
    const outEl = el("textarea", { readonly: true });
    const msg = el("div", { class: "sx-msg sx-msg--ok" });
    const extra = el("div", {});

    function run() {
      extra.textContent = "";
      try {
        if (mode === "json") {
          const parsed = JSON.parse(inA.value);
          outEl.value = JSON.stringify(parsed, null, 2);
          msg.className = "sx-msg sx-msg--ok"; msg.textContent = "Valid JSON";
        } else if (mode === "jsonmin") {
          const parsed = JSON.parse(inA.value);
          outEl.value = JSON.stringify(parsed);
          msg.className = "sx-msg sx-msg--ok";
          msg.textContent = `${inA.value.length} → ${outEl.value.length} chars`;
        } else if (mode === "flatten") {
          outEl.value = JSON.stringify(flattenObj(JSON.parse(inA.value)), null, 2);
          msg.className = "sx-msg sx-msg--ok"; msg.textContent = "Flattened to dot paths";
        } else if (mode === "jsondiff") {
          const a = JSON.stringify(sortKeys(JSON.parse(inA.value)), null, 2);
          const b = JSON.stringify(sortKeys(JSON.parse(inB.value)), null, 2);
          const diff = diffLines(a, b);
          const box = el("div", { class: "sx-diff" }, ...diff.map((d) => el("div", { class: d.t === "eq" ? null : d.t, text: d.v })));
          extra.append(ctx.panel("JSON Diff (keys sorted)", box));
          msg.className = "sx-msg sx-msg--ok";
          msg.textContent = `${diff.filter((d) => d.t !== "eq").length} changed lines`;
        } else if (mode === "jsonpath") {
          const data = JSON.parse(inA.value);
          const expr = pathIn.value.trim().replace(/^\$\.?/, "");
          let cur = [data];
          for (const seg of expr.split(".").filter(Boolean)) {
            const m = seg.match(/^([^[]*)(?:\[(\*|\d+)\])?$/);
            if (!m) continue;
            if (m[1]) cur = cur.flatMap((x) => (x && typeof x === "object" && m[1] in x ? [x[m[1]]] : []));
            if (m[2] === "*") cur = cur.flatMap((x) => (Array.isArray(x) ? x : Object.values(x || {})));
            else if (m[2] !== undefined) cur = cur.flatMap((x) => (Array.isArray(x) && x[Number(m[2])] !== undefined ? [x[Number(m[2])]] : []));
          }
          outEl.value = JSON.stringify(cur, null, 2);
          msg.className = "sx-msg sx-msg--ok"; msg.textContent = `${cur.length} match(es)`;
        } else if (mode === "csvjson") {
          const rows = parseCsv(inA.value);
          const hdr = rows[0] || [];
          const objs = rows.slice(1).map((r) => Object.fromEntries(hdr.map((h, i) => [h, r[i] ?? ""])));
          outEl.value = JSON.stringify(objs, null, 2);
          msg.className = "sx-msg sx-msg--ok"; msg.textContent = `${objs.length} rows converted`;
        } else if (mode === "jsoncsv") {
          const arr = JSON.parse(inA.value);
          const list = Array.isArray(arr) ? arr : [arr];
          const cols = [...new Set(list.flatMap((o) => Object.keys(o || {})))];
          outEl.value = toCsv([cols, ...list.map((o) => cols.map((c) => o?.[c] ?? ""))]);
          msg.className = "sx-msg sx-msg--ok"; msg.textContent = `${list.length} rows → CSV`;
        } else if (mode === "yaml") {
          const t = inA.value.trim();
          outEl.value = (t.startsWith("{") || t.startsWith("[")) ? toYaml(JSON.parse(t)) : JSON.stringify(fromSimpleYaml(t), null, 2);
          msg.className = "sx-msg sx-msg--ok"; msg.textContent = "Converted";
        } else if (mode === "toml") {
          outEl.value = toToml(JSON.parse(inA.value));
          msg.className = "sx-msg sx-msg--ok"; msg.textContent = "Converted to TOML";
        } else if (mode === "csvclean") {
          const rows = parseCsv(inA.value).map((r) => r.map((c) => c.trim()));
          const hdr = rows[0] || [];
          const seen = new Set();
          const body = rows.slice(1).filter((r) => { const k = JSON.stringify(r); if (seen.has(k)) return false; seen.add(k); return true; });
          outEl.value = toCsv([hdr, ...body]);
          msg.className = "sx-msg sx-msg--ok"; msg.textContent = `${rows.length - 1} → ${body.length} unique rows`;
        } else if (mode === "csvstats") {
          const rows = parseCsv(inA.value);
          const hdr = rows[0] || [];
          const body = rows.slice(1);
          const tbody = el("tbody");
          hdr.forEach((col, i) => {
            const vals = body.map((r) => r[i] ?? "").filter((v) => v !== "");
            const nums = vals.map(Number).filter((n) => !Number.isNaN(n));
            const mean = nums.length ? (nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2) : "—";
            tbody.append(el("tr", {},
              el("td", { text: col }),
              el("td", { class: "num", text: String(vals.length) }),
              el("td", { class: "num", text: String(new Set(vals).size) }),
              el("td", { class: "num", text: mean }),
            ));
          });
          extra.append(ctx.panel("Column profile",
            el("div", { class: "sx-table-wrap" }, el("table", { class: "sx-table" },
              el("thead", {}, el("tr", {}, el("th", { text: "Column" }), el("th", { class: "num", text: "Non-empty" }), el("th", { class: "num", text: "Unique" }), el("th", { class: "num", text: "Mean" }))),
              tbody,
            )),
          ));
          msg.className = "sx-msg sx-msg--ok"; msg.textContent = `${body.length} rows, ${hdr.length} columns`;
        }
      } catch (err) {
        msg.className = "sx-msg sx-msg--err";
        msg.textContent = err.message || String(err);
      }
    }

    inA.addEventListener("input", run);
    inB.addEventListener("input", run);
    pathIn.addEventListener("input", run);

    const extraBtns = [];
    if (mode === "json") {
      extraBtns.push(el("button", { type: "button", class: "btn btn--ghost", text: "Sort keys", onClick: () => { try { inA.value = JSON.stringify(sortKeys(JSON.parse(inA.value)), null, 2); run(); } catch {} } }));
    }

    if (mode === "jsondiff") {
      mount.append(el("div", { class: "sx-split" }, ctx.panel("JSON A", inA), ctx.panel("JSON B", inB)), msg, extra);
    } else if (mode === "csvstats") {
      mount.append(ctx.panel("CSV Input", inA), msg, extra);
    } else {
      mount.append(
        mode === "jsonpath" ? ctx.panel("JSONPath expression", pathIn) : null,
        el("div", { class: "sx-split" },
          ctx.panel("Input", inA),
          ctx.panel("Output", outEl, el("div", { class: "sx-btns", style: { marginTop: "8px" } },
            el("button", { type: "button", class: "btn btn--primary", text: "Copy", onClick: () => ctx.copy(outEl.value) }),
            el("button", { type: "button", class: "btn btn--ghost", text: "Download", onClick: () => ctx.download(outEl.value, `oxibench-${mode}.txt`, "text/plain") }),
            ...extraBtns,
          )),
        ),
        msg,
      );
    }
    if (ctx.file) ctx.file.text().then((t) => { inA.value = t; run(); });
    else run();
  };

  /* ------------------------------------------------ CRYPTO & PRIVACY ENGINE */
  const WORDS = "amber anchor apple arrow atlas badge baker bamboo barrel beacon berry birch blade bloom board bolt border boulder brass breeze brick bridge bronze brook brush bucket cabin cable cactus canyon carbon cedar chain chalk cedar chest cider cinder cipher circle cliff cloak clock cloud clover cobalt comet compass copper coral corner crater creek crest crown crystal cube current cypress dagger dawn delta denim desert diamond diesel dock dolphin domino dragon drift drum dusk eagle earth ember emerald engine epoch falcon feather fern fiber field figment Finch flame flint float flora flute focus forge fossil frost galaxy garden garnet gear glacier globe granite grape graph gravel harbor hazel helium heron hollow honey horizon humble ivory jacket jade jasmine juniper kayak kernel kettle kindle koala lagoon lantern larch laser laurel lava lemon lens leopard lichen light lime linen lion lotus lunar magnet maple marble margin marsh matrix meadow melon mercury meteor mica mint mirror mist model monarch moon moss motor mountain mulberry nectar needle neon nest nettle nickel nightingale nimble north oak oasis obsidian ocean olive onyx opal orbit orchid ore otter owl oxide oyster palm panda paper parallel parcel park parrot paste path pearl pebble cedar pelican pepper perch petal pewter phoenix piano pine pioneer pixel planet plasma quartz quilt quiver rabbit radar radio radish raft rain raven redwood reef relay ribbon ridge ripple river robin rocket rosewood ruby rudder saffron sage salmon salt sand sapphire satin Saturn cedar scarab scarlet scepter school sconce scout scroll sea seal cedar seed sequoia shadow shale shell shield shimmer shore sierra signal silk silver slate sled slope prism snow solar sonic spark sparrow spear sphere spice spider spire spirit sponge spruce square squirrel stable staff stage starling statue steam steel stem step sterling stone stork storm strand stream stride studio summit sunbeam sundial sunrise sunset surf swallow swan swift sycamore symbol tablet talon tangent taper tapestry target cedar teal temple tempo tensor terrace thistle thorn thread thrift thrush thunder thyme tide tiger timber tin titan toast topaz torch tornado torrent totem tower trace track trail train tranquil treasure tree trek tremor trend triad tribe trident trigger trio tripod triumph trolley trophy trout trumpet trunk trust tulip tundra tunnel turbine turf turkey turquoise turtle tusk twilight twin twist umber umbrella unicorn union unit unity universe upland urchin urn valley valor valve vanilla vapor vault vector velvet veneer venture venus veranda verdict verge vertex vessel vestige veteran viaduct vibrant victor video view vigil vigor village vine vinegar violet violin viper virtue vision vista vital vivid vocal vodka voice void volcano volley volt volume vortex voyage waffle wagon waist walnut walrus wand wander ward warm warmth warn warp warren wash wasp watch water watt wave wax wayfarer wealth weapon wear weather weave web wedge weed week weigh weight weird welcome weld well welt west wet whale wharf wheat wheel whelp where whet whey whiff while whim whine whip whirl whisk whisper whistle white whittle whole wick wide widow width wield wife wig wild wile will willow wilt wily win winch wind window wine wing wink winner winter wipe wire wisdom wise wish wisp wistful wit witch with wither witness witticism wizard wobble woe woke wolf woman womb won wonder wont wood wool word work world worm worn worry worse worst worth worthy would wound woven wrack wrath wreak wreath wreck wren wrench wrest wrestle wretch wriggle wring wrinkle wrist write writhe wrong wrote wrought wrung wry".split(/\s+/);

  function randInt(max) {
    const arr = new Uint32Array(1);
    const limit = Math.floor(0x100000000 / max) * max;
    let v;
    do { crypto.getRandomValues(arr); v = arr[0]; } while (v >= limit);
    return v % max;
  }

  async function deriveAesKey(pass, salt) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 250000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }

  E.crypto = function runCrypto(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "password";
    const { el } = ctx;

    if (mode === "password") {
      const lenIn = el("input", { type: "range", min: "8", max: "64", value: "20" });
      const lenOut = el("output", { text: "20" });
      const cUp = el("input", { type: "checkbox", checked: true });
      const cLo = el("input", { type: "checkbox", checked: true });
      const cDi = el("input", { type: "checkbox", checked: true });
      const cSy = el("input", { type: "checkbox", checked: true });
      const out = el("pre", { class: "sx-out" });
      const meterFill = el("i");
      const meta = el("p", { class: "muted", style: { marginTop: "6px" } });

      function gen() {
        let pool = "";
        if (cUp.checked) pool += "ABCDEFGHJKLMNPQRSTUVWXYZ";
        if (cLo.checked) pool += "abcdefghijkmnopqrstuvwxyz";
        if (cDi.checked) pool += "23456789";
        if (cSy.checked) pool += "!@#$%^&*-_=+?";
        if (!pool) pool = "abcdefghijkmnopqrstuvwxyz";
        const len = Number(lenIn.value);
        lenOut.textContent = String(len);
        let pw = "";
        for (let i = 0; i < len; i++) pw += pool[randInt(pool.length)];
        const bits = Math.round(len * Math.log2(pool.length));
        out.textContent = pw;
        meterFill.style.width = `${Math.min(100, Math.round((bits / 128) * 100))}%`;
        meterFill.style.background = bits >= 90 ? "var(--success)" : bits >= 60 ? "var(--warning)" : "var(--danger)";
        meta.textContent = `${bits} bits of entropy · ${bits >= 90 ? "Very strong" : bits >= 60 ? "Strong" : "Moderate"} (CSPRNG)`;
      }
      [lenIn, cUp, cLo, cDi, cSy].forEach((n) => n.addEventListener("input", gen));
      mount.append(
        ctx.panel("Options",
          el("div", { class: "sx-row" },
            el("label", { class: "sx-field sx-field--grow" }, el("span", {}, "Length: ", lenOut), lenIn),
            el("label", { class: "sx-check" }, cUp, "A–Z"),
            el("label", { class: "sx-check" }, cLo, "a–z"),
            el("label", { class: "sx-check" }, cDi, "0–9"),
            el("label", { class: "sx-check" }, cSy, "Symbols"),
          ),
        ),
        ctx.panel("Generated password",
          out,
          el("div", { class: "sx-meter", style: { marginTop: "10px" } }, meterFill),
          meta,
          el("div", { class: "sx-btns", style: { marginTop: "12px" } },
            el("button", { type: "button", class: "btn btn--primary", text: "Copy password", onClick: () => ctx.copy(out.textContent) }),
            el("button", { type: "button", class: "btn btn--ghost", text: "Regenerate", onClick: () => { gen(); ctx.sound("click"); } }),
          ),
        ),
      );
      gen();
      return;
    }

    if (mode === "passphrase") {
      const countIn = el("input", { type: "range", min: "3", max: "10", value: "5" });
      const countOut = el("output", { text: "5 words" });
      const sepIn = el("input", { type: "text", class: "sx-w-num", value: "-" });
      const out = el("pre", { class: "sx-out" });
      const meta = el("p", { class: "muted", style: { marginTop: "6px" } });
      function gen() {
        const n = Number(countIn.value);
        countOut.textContent = `${n} words`;
        const w = Array.from({ length: n }, () => WORDS[randInt(WORDS.length)]);
        out.textContent = w.join(sepIn.value || "-");
        meta.textContent = `${Math.round(n * Math.log2(WORDS.length))} bits of entropy (${WORDS.length}-word list)`;
      }
      countIn.addEventListener("input", gen);
      sepIn.addEventListener("input", gen);
      mount.append(
        ctx.panel("Passphrase", el("div", { class: "sx-row" },
          el("label", { class: "sx-field sx-field--grow" }, el("span", {}, "Words: ", countOut), countIn),
          el("label", { class: "sx-field" }, el("span", { text: "Separator" }), sepIn),
        )),
        ctx.panel("Result", out, meta, el("div", { class: "sx-btns", style: { marginTop: "10px" } },
          el("button", { type: "button", class: "btn btn--primary", text: "Copy", onClick: () => ctx.copy(out.textContent) }),
          el("button", { type: "button", class: "btn btn--ghost", text: "Regenerate", onClick: gen }),
        )),
      );
      gen();
      return;
    }

    if (mode === "uuid" || mode === "key") {
      const countIn = el("input", { type: "number", class: "sx-w-num", min: "1", max: "50", value: "5" });
      const out = el("textarea", { readonly: true });
      function makeV7() {
        const b = new Uint8Array(16);
        crypto.getRandomValues(b);
        const ms = BigInt(Date.now());
        for (let i = 5; i >= 0; i--) b[5 - i] = Number((ms >> BigInt(i * 8)) & 0xffn);
        b[6] = (b[6] & 0x0f) | 0x70;
        b[8] = (b[8] & 0x3f) | 0x80;
        const h = Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
      }
      function gen() {
        const n = Math.min(50, Math.max(1, Number(countIn.value) || 5));
        if (mode === "uuid") {
          const v4 = Array.from({ length: n }, () => crypto.randomUUID());
          const v7 = Array.from({ length: n }, () => makeV7());
          out.value = `UUID v4 (random):\n${v4.join("\n")}\n\nUUID v7 (time-ordered):\n${v7.join("\n")}`;
        } else {
          const lines = [];
          for (let i = 0; i < n; i++) {
            const b = new Uint8Array(32); crypto.getRandomValues(b);
            const hex = Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
            const b64 = btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
            lines.push(`hex: ${hex}\nb64url: ${b64}`);
          }
          out.value = lines.join("\n\n");
        }
      }
      countIn.addEventListener("input", gen);
      mount.append(
        ctx.panel("Generate", el("div", { class: "sx-row" },
          el("label", { class: "sx-field" }, el("span", { text: "Count" }), countIn),
          el("button", { type: "button", class: "btn btn--ghost", text: "Regenerate", onClick: gen }),
          el("button", { type: "button", class: "btn btn--primary", text: "Copy all", onClick: () => ctx.copy(out.value) }),
        )),
        ctx.panel("Output", out),
      );
      gen();
      return;
    }

    if (mode === "hash") {
      const ta = el("textarea", { value: "Hello from Oxibench — 100% local." });
      const expIn = el("input", { type: "text", placeholder: "Optional expected hex digest to verify…" });
      const kv = el("dl", { class: "sx-kv sx-kv--wide" });
      const verMsg = el("div", { class: "sx-msg", hidden: true });
      let lastBuf = new TextEncoder().encode(ta.value).buffer;

      async function compute(buf) {
        lastBuf = buf;
        kv.textContent = "";
        const algos = ["SHA-256", "SHA-384", "SHA-512", "SHA-1"];
        const found = [];
        for (const a of algos) {
          const h = await crypto.subtle.digest(a, buf);
          const hex = Array.from(new Uint8Array(h)).map((x) => x.toString(16).padStart(2, "0")).join("");
          found.push(hex);
          kv.append(el("div", {}, el("dt", { text: a }), el("dd", { class: "is-small", text: hex })));
        }
        const expected = expIn.value.trim().toLowerCase();
        verMsg.hidden = !expected;
        if (expected) {
          const ok = found.includes(expected);
          verMsg.className = `sx-msg ${ok ? "sx-msg--ok" : "sx-msg--err"}`;
          verMsg.textContent = ok ? "Digest verified — exact match!" : "Mismatch — digest does not match.";
        }
      }
      ta.addEventListener("input", () => compute(new TextEncoder().encode(ta.value).buffer));
      expIn.addEventListener("input", () => compute(lastBuf));
      mount.append(
        ctx.panel("Hash text or drop a file",
          ctx.fileDrop({ label: "Drop any file to hash", onFiles: async (fs) => compute(await fs[0].arrayBuffer()) }),
          el("div", { style: { marginTop: "10px" } }, ta),
          el("div", { style: { marginTop: "10px" } }, expIn),
        ),
        verMsg,
        ctx.panel("Checksums", kv),
      );
      if (ctx.file) ctx.file.arrayBuffer().then(compute);
      else compute(lastBuf);
      return;
    }

    if (mode === "encrypt" || mode === "decrypt") {
      const passIn = el("input", { type: "password", placeholder: "Enter strong passphrase…" });
      const msg = el("div", { class: "sx-msg", hidden: true });
      let picked = ctx.file || null;
      const runBtn = el("button", { type: "button", class: "btn btn--primary", text: mode === "encrypt" ? "Encrypt & download .oxenc" : "Decrypt & download file", onClick: async () => {
        if (!picked) { ctx.toast("Drop a file first"); return; }
        if (!passIn.value) { ctx.toast("Enter a passphrase"); return; }
        try {
          const raw = new Uint8Array(await picked.arrayBuffer());
          if (mode === "encrypt") {
            const salt = crypto.getRandomValues(new Uint8Array(16));
            const iv = crypto.getRandomValues(new Uint8Array(12));
            const key = await deriveAesKey(passIn.value, salt);
            const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, raw));
            const out = new Uint8Array(4 + 16 + 12 + ct.length);
            out.set(new TextEncoder().encode("OXI1"), 0);
            out.set(salt, 4); out.set(iv, 20); out.set(ct, 32);
            ctx.download(out, `${picked.name}.oxenc`);
            msg.hidden = false; msg.className = "sx-msg sx-msg--ok"; msg.textContent = `Encrypted ${picked.name} with AES-256-GCM (PBKDF2-SHA256).`;
          } else {
            if (raw.length < 36 || new TextDecoder().decode(raw.subarray(0, 4)) !== "OXI1") throw new Error("Not a valid .oxenc file");
            const key = await deriveAesKey(passIn.value, raw.subarray(4, 20));
            const pt = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.subarray(20, 32) }, key, raw.subarray(32)));
            ctx.download(pt, picked.name.replace(/\.oxenc$/, "") || "decrypted.bin");
            msg.hidden = false; msg.className = "sx-msg sx-msg--ok"; msg.textContent = "Decrypted successfully!";
          }
        } catch (err) {
          msg.hidden = false; msg.className = "sx-msg sx-msg--err"; msg.textContent = `Failed: ${err.message || "Wrong password or corrupt file"}`;
          ctx.sound("error");
        }
      } });
      const fileInfo = el("p", { class: "muted", text: picked ? `Selected: ${picked.name} (${ctx.fmtBytes(picked.size)})` : "No file selected yet." });
      mount.append(
        ctx.panel(mode === "encrypt" ? "Encrypt file (AES-256-GCM)" : "Decrypt .oxenc file",
          ctx.fileDrop({ label: "Drop file here", onFiles: (fs) => { picked = fs[0]; fileInfo.textContent = `Selected: ${picked.name} (${ctx.fmtBytes(picked.size)})`; } }),
          fileInfo,
          el("div", { class: "sx-row", style: { marginTop: "10px" } },
            el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Passphrase" }), passIn),
            runBtn,
          ),
        ),
        msg,
      );
      return;
    }

    if (mode === "redact") {
      const ta = el("textarea", { value: "Contact jane.doe@example.com or +1 (555) 234-5678 from 192.168.1.42 with card 4111-2222-3333-4444." });
      const out = el("textarea", { readonly: true });
      const msg = el("div", { class: "sx-msg sx-msg--ok" });
      function run() {
        let count = 0;
        const rep = (rx, tag) => (s) => s.replace(rx, () => { count++; return `[REDACTED:${tag}]`; });
        let t = ta.value;
        t = rep(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "EMAIL")(t);
        t = rep(/\b(?:\d[ -]*?){13,16}\b/g, "CARD")(t);
        t = rep(/(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g, "PHONE")(t);
        t = rep(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "IP")(t);
        out.value = t;
        msg.textContent = `${count} sensitive item(s) redacted`;
      }
      ta.addEventListener("input", run);
      mount.append(el("div", { class: "sx-split" }, ctx.panel("Original text", ta), ctx.panel("Redacted", out, el("div", { class: "sx-btns", style: { marginTop: "8px" } }, el("button", { type: "button", class: "btn btn--primary", text: "Copy", onClick: () => ctx.copy(out.value) })))), msg);
      run();
      return;
    }

    // compare
    let fa = ctx.file || null, fb = null;
    const msg = el("div", { class: "sx-msg", text: "Drop two files to compare SHA-256 digests." });
    async function check() {
      if (!fa || !fb) return;
      const ha = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await fa.arrayBuffer()))).map((x) => x.toString(16).padStart(2, "0")).join("");
      const hb = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await fb.arrayBuffer()))).map((x) => x.toString(16).padStart(2, "0")).join("");
      const same = ha === hb && fa.size === fb.size;
      msg.className = `sx-msg ${same ? "sx-msg--ok" : "sx-msg--warn"}`;
      msg.textContent = same ? `Byte-for-byte identical (${ctx.fmtBytes(fa.size)}, SHA-256 ${ha.slice(0, 16)}…)` : `Files differ (${fa.name}: ${ctx.fmtBytes(fa.size)} vs ${fb.name}: ${ctx.fmtBytes(fb.size)})`;
    }
    mount.append(
      el("div", { class: "sx-split" },
        ctx.panel("File A", ctx.fileDrop({ label: fa ? fa.name : "Drop first file", onFiles: (fs) => { fa = fs[0]; check(); } })),
        ctx.panel("File B", ctx.fileDrop({ label: "Drop second file", onFiles: (fs) => { fb = fs[0]; check(); } })),
      ),
      msg,
    );
  };

  /* ------------------------------------------------ TEXT ENGINE */
  E.text = function runText(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "count";
    const { el } = ctx;
    const sample = "# Oxibench\n\nEvery file format, one **local** workbench.\n- Zero uploads\n- Zero ads\n- Pure Rust engine";
    const ta = el("textarea", { value: mode === "md" ? sample : mode.startsWith("html") ? "<h1>Oxibench</h1><p>One <strong>local</strong> workbench for every file.</p>" : "Oxibench converts PDFs, images, and documents locally.\nZero uploads. Zero ads.\nOxibench converts PDFs, images, and documents locally." });
    const ta2 = el("textarea", { value: "Oxibench converts PDFs, images, and documents locally.\nZero uploads. Zero ads. 30.1 MiB binary.\nRuns offline everywhere." });
    const out = el("textarea", { readonly: true });
    const extra = el("div", {});
    const findIn = el("input", { type: "text", value: "Oxibench" });
    const replIn = el("input", { type: "text", value: "OxiSuite" });

    function renderMdSafe(md, target) {
      target.textContent = "";
      for (const line of md.split(/\r?\n/)) {
        const t = line.trim();
        if (!t) continue;
        if (t.startsWith("### ")) target.append(el("h3", { text: t.slice(4) }));
        else if (t.startsWith("## ")) target.append(el("h2", { text: t.slice(3) }));
        else if (t.startsWith("# ")) target.append(el("h1", { text: t.slice(2) }));
        else if (t.startsWith("> ")) target.append(el("blockquote", { text: t.slice(2) }));
        else if (t.startsWith("- ") || t.startsWith("* ")) target.append(el("p", { text: `• ${t.slice(2)}` }));
        else target.append(el("p", { text: t.replace(/\*\*(.+?)\*\*/g, "$1") }));
      }
    }

    function run() {
      extra.textContent = "";
      const s = ta.value;
      if (mode === "count") {
        const words = (s.trim().match(/\S+/g) || []).length;
        const lines = s ? s.split(/\r?\n/).length : 0;
        const sents = (s.match(/[.!?]+/g) || []).length || (words ? 1 : 0);
        const bytes = new TextEncoder().encode(s).length;
        extra.append(ctx.panel("Statistics", el("dl", { class: "sx-kv" },
          el("div", {}, el("dt", { text: "Words" }), el("dd", { class: "is-big", text: String(words) })),
          el("div", {}, el("dt", { text: "Characters" }), el("dd", { class: "is-big", text: String(s.length) })),
          el("div", {}, el("dt", { text: "No spaces" }), el("dd", { text: String(s.replace(/\s/g, "").length) })),
          el("div", {}, el("dt", { text: "Lines" }), el("dd", { text: String(lines) })),
          el("div", {}, el("dt", { text: "Sentences" }), el("dd", { text: String(sents) })),
          el("div", {}, el("dt", { text: "Reading time" }), el("dd", { text: `${Math.max(1, Math.ceil(words / 220))} min` })),
          el("div", {}, el("dt", { text: "UTF-8 bytes" }), el("dd", { text: ctx.fmtBytes(bytes) })),
        )));
      } else if (mode === "md") {
        const box = el("div", { class: "sx-md" });
        renderMdSafe(s, box);
        extra.append(ctx.panel("Safe live preview", box));
        out.value = box.innerHTML;
      } else if (mode === "htmlmd" || mode === "htmltext") {
        const doc = new DOMParser().parseFromString(s, "text/html");
        out.value = (doc.body?.textContent || "").trim();
      } else if (mode === "case") {
        const words = s.trim().replace(/([a-z])([A-Z])/g, "$1 $2").split(/[\s_\-./]+/).filter(Boolean);
        const cases = [
          ["UPPERCASE", s.toUpperCase()],
          ["lowercase", s.toLowerCase()],
          ["Title Case", words.map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(" ")],
          ["camelCase", words.map((w, i) => i ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase()).join("")],
          ["PascalCase", words.map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join("")],
          ["snake_case", words.map((w) => w.toLowerCase()).join("_")],
          ["kebab-case", words.map((w) => w.toLowerCase()).join("-")],
          ["CONSTANT_CASE", words.map((w) => w.toUpperCase()).join("_")],
        ];
        extra.append(ctx.panel("All cases (click to copy)", el("dl", { class: "sx-kv" }, ...cases.map(([k, v]) =>
          el("div", { style: { cursor: "pointer" }, onClick: () => ctx.copy(v) }, el("dt", { text: k }), el("dd", { class: "is-small", text: v })),
        ))));
      } else if (mode === "slug") {
        out.value = s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
      } else if (mode === "lines") {
        const uniq = [...new Set(s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))].sort();
        out.value = uniq.join("\n");
      } else if (mode === "replace") {
        try { out.value = s.split(findIn.value).join(replIn.value); } catch { out.value = s; }
      } else if (mode === "diff") {
        const d = diffLines(ta.value, ta2.value);
        extra.append(ctx.panel("Line diff", el("div", { class: "sx-diff" }, ...d.map((x) => el("div", { class: x.t === "eq" ? null : x.t, text: x.v })))));
      } else if (mode === "extract") {
        const emails = s.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
        const urls = s.match(/https?:\/\/\S+/g) || [];
        const nums = s.match(/-?\d+(?:\.\d+)?/g) || [];
        out.value = `Emails (${emails.length}):\n${emails.join("\n")}\n\nURLs (${urls.length}):\n${urls.join("\n")}\n\nNumbers (${nums.length}):\n${nums.join(", ")}`;
      } else if (mode === "quotes") {
        out.value = s.replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'").replace(/\u2014/g, "--");
      } else if (mode === "numbers") {
        out.value = s.split(/\r?\n/).map((l, i) => `${String(i + 1).padStart(3, " ")} | ${l}`).join("\n");
      } else if (mode === "fancy") {
        const map = (baseU, baseL) => [...s].map((c) => {
          const code = c.codePointAt(0);
          if (code >= 65 && code <= 90) return String.fromCodePoint(baseU + code - 65);
          if (code >= 97 && code <= 122) return String.fromCodePoint(baseL + code - 97);
          return c;
        }).join("");
        out.value = `Bold:      ${map(0x1d400, 0x1d41a)}\nItalic:    ${map(0x1d434, 0x1d44e)}\nMonospace: ${map(0x1d670, 0x1d68a)}`;
      } else if (mode === "lorem") {
        out.value = "Oxibench processes every document, image, spreadsheet, and archive locally on your machine.\n\nNo servers, no queues, no daily caps — just one fast pure-Rust engine with predictable results.";
      } else {
        out.value = s.split(/\r?\n/).map((l) => l.trim().replace(/[ \t]+/g, " ")).join("\n").trim();
      }
    }

    ta.addEventListener("input", run);
    ta2.addEventListener("input", run);
    findIn.addEventListener("input", run);
    replIn.addEventListener("input", run);

    if (mode === "diff") {
      mount.append(el("div", { class: "sx-split" }, ctx.panel("Text A", ta), ctx.panel("Text B", ta2)), extra);
    } else if (mode === "count" || mode === "case") {
      mount.append(ctx.panel("Text", ta), extra);
    } else {
      mount.append(
        mode === "replace" ? ctx.panel("Find & Replace", el("div", { class: "sx-row" },
          el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Find" }), findIn),
          el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Replace with" }), replIn),
        )) : null,
        el("div", { class: "sx-split" },
          ctx.panel("Input", ta),
          ctx.panel("Output", out, el("div", { class: "sx-btns", style: { marginTop: "8px" } },
            el("button", { type: "button", class: "btn btn--primary", text: "Copy", onClick: () => ctx.copy(out.value) }),
          )),
        ),
        extra,
      );
    }
    if (ctx.file) ctx.file.text().then((t) => { ta.value = t; run(); });
    else run();
  };

  /* ------------------------------------------------ DEVELOPER ENGINE */
  const HTTP_CODES = [[200,"OK","Request succeeded"],[201,"Created","New resource created"],[204,"No Content","Succeeded with empty body"],[301,"Moved Permanently","Permanent redirect"],[304,"Not Modified","Use cached copy"],[400,"Bad Request","Malformed syntax or input"],[401,"Unauthorized","Authentication required"],[403,"Forbidden","Authenticated but denied"],[404,"Not Found","Resource does not exist"],[409,"Conflict","State conflict"],[418,"I'm a teapot","RFC 2324 classic"],[422,"Unprocessable Entity","Validation failed"],[429,"Too Many Requests","Rate limit exceeded"],[500,"Internal Server Error","Unhandled server failure"],[502,"Bad Gateway","Invalid upstream response"],[503,"Service Unavailable","Temporarily overloaded"],[504,"Gateway Timeout","Upstream timed out"]];

  E.dev = function runDev(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "base64";
    const { el } = ctx;

    if (mode === "chmod") {
      const bits = [4, 2, 1, 4, 2, 1, 4, 2, 1];
      const def = [true, true, true, true, false, true, true, false, true]; // 755
      const cbs = def.map((v) => el("input", { type: "checkbox", checked: v }));
      const out = el("dl", { class: "sx-kv" });
      function draw() {
        const oct = [0, 3, 6].map((o) => (cbs[o].checked ? 4 : 0) + (cbs[o + 1].checked ? 2 : 0) + (cbs[o + 2].checked ? 1 : 0)).join("");
        const sym = [0, 3, 6].map((o) => (cbs[o].checked ? "r" : "-") + (cbs[o + 1].checked ? "w" : "-") + (cbs[o + 2].checked ? "x" : "-")).join("");
        out.textContent = "";
        out.append(
          el("div", {}, el("dt", { text: "Octal" }), el("dd", { class: "is-big", text: oct })),
          el("div", {}, el("dt", { text: "Symbolic" }), el("dd", { class: "is-big", text: sym })),
          el("div", {}, el("dt", { text: "Command" }), el("dd", { class: "is-small", text: `chmod ${oct} file` })),
        );
      }
      cbs.forEach((c) => c.addEventListener("change", draw));
      const roles = ["Owner", "Group", "Public"];
      const perms = ["Read (4)", "Write (2)", "Execute (1)"];
      mount.append(
        ctx.panel("Permissions", el("div", { class: "sx-row" }, ...roles.map((r, ri) =>
          el("div", { class: "sx-field" }, el("span", { text: r }), ...perms.map((p, pi) => el("label", { class: "sx-check" }, cbs[ri * 3 + pi], p))),
        ))),
        ctx.panel("Result", out),
      );
      draw();
      return;
    }

    if (mode === "http") {
      const q = el("input", { type: "search", placeholder: "Filter status code or name (e.g. 404, timeout)…" });
      const tbody = el("tbody");
      function draw() {
        const s = q.value.trim().toLowerCase();
        tbody.textContent = "";
        for (const [code, name, desc] of HTTP_CODES) {
          if (s && !`${code} ${name} ${desc}`.toLowerCase().includes(s)) continue;
          tbody.append(el("tr", {}, el("td", { class: "num", text: String(code) }), el("td", { text: name }), el("td", { text: desc })));
        }
      }
      q.addEventListener("input", draw);
      mount.append(ctx.panel("Search", q), ctx.panel("Status codes", el("div", { class: "sx-table-wrap" }, el("table", { class: "sx-table" }, el("thead", {}, el("tr", {}, el("th", { class: "num", text: "Code" }), el("th", { text: "Name" }), el("th", { text: "Meaning" }))), tbody))));
      draw();
      return;
    }

    const defaults = {
      base64: "Oxibench runs 100% locally!",
      url: "https://oxibench.dev/tools?from=pdf&to=svg&strip=true",
      utm: "https://example.com/launch?utm_source=twitter&utm_medium=social&fbclid=abc123&id=42",
      entities: "<div class=\"hero\">Oxibench &amp; OxiSuite © 2026</div>",
      encodings: "Oxibench",
      jwt: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJveGliZW5jaCIsImxvY2FsIjp0cnVlLCJleHAiOjE5OTk5OTk5OTl9.signature",
      regex: "oxi pdf merge a.pdf b.pdf -o out.pdf\noxi image resize photo.jpg --width 1280",
      sql: "select id, name, size from files where local = true order by size desc limit 10;",
      minify: ".hero {\n  color: #f27842;\n  padding: 24px;\n}\n",
      cron: "*/15 * * * *",
      cidr: "192.168.1.42/24",
      base: "255",
    };

    const ta = el("textarea", { value: defaults[mode] || "" });
    const rxIn = el("input", { type: "text", value: "\\b[a-z]+\\.(?:pdf|jpg)\\b" });
    const out = el("textarea", { readonly: true });
    const hlBox = el("div", { class: "sx-out sx-out--hl" });
    const msg = el("div", { class: "sx-msg sx-msg--ok" });

    function run() {
      try {
        const s = ta.value;
        if (mode === "base64") {
          const enc = btoa(String.fromCharCode(...new TextEncoder().encode(s)));
          let dec = "";
          try { dec = new TextDecoder().decode(Uint8Array.from(atob(s.trim()), (c) => c.charCodeAt(0))); } catch {}
          out.value = `Encoded:\n${enc}${dec ? `\n\nDecoded:\n${dec}` : ""}`;
          msg.textContent = "UTF-8 safe Base64";
        } else if (mode === "url") {
          out.value = `Encoded: ${encodeURIComponent(s)}\nDecoded: ${decodeURIComponent(s)}`;
          msg.textContent = "Percent-encoding";
        } else if (mode === "utm") {
          const u = new URL(s.trim());
          let removed = 0;
          for (const k of [...u.searchParams.keys()]) {
            if (/^(utm_|fbclid|gclid|mc_cid|mc_eid|igshid|ref_src)/i.test(k)) { u.searchParams.delete(k); removed++; }
          }
          out.value = u.toString();
          msg.textContent = `Removed ${removed} tracking parameter(s)`;
        } else if (mode === "entities") {
          const esc = s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
          const unesc = new DOMParser().parseFromString(s, "text/html").documentElement.textContent || "";
          out.value = `Escaped:\n${esc}\n\nUnescaped:\n${unesc}`;
          msg.textContent = "HTML entities";
        } else if (mode === "encodings") {
          const bytes = new TextEncoder().encode(s);
          const hex = Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join(" ");
          const bin = Array.from(bytes).map((b) => b.toString(2).padStart(8, "0")).join(" ");
          out.value = `Hex:\n${hex}\n\nBinary:\n${bin}\n\nDecimal:\n${Array.from(bytes).join(" ")}`;
          msg.textContent = `${bytes.length} UTF-8 bytes`;
        } else if (mode === "jwt") {
          const parts = s.trim().split(".");
          if (parts.length < 2) throw new Error("Expected header.payload.signature");
          const b64u = (x) => JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(x.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))));
          out.value = JSON.stringify({ header: b64u(parts[0]), payload: b64u(parts[1]) }, null, 2);
          msg.textContent = "Decoded locally (signature not verified)";
        } else if (mode === "regex") {
          const rx = new RegExp(rxIn.value, "g");
          hlBox.textContent = "";
          let last = 0, count = 0, m;
          while ((m = rx.exec(s)) !== null) {
            if (m.index > last) hlBox.append(document.createTextNode(s.slice(last, m.index)));
            hlBox.append(el("mark", { text: m[0] }));
            last = m.index + m[0].length;
            count++;
            if (!m[0].length) rx.lastIndex++;
          }
          if (last < s.length) hlBox.append(document.createTextNode(s.slice(last)));
          msg.textContent = `${count} match(es)`;
        } else if (mode === "sql") {
          out.value = s.replace(/\s+/g, " ").replace(/\b(SELECT|FROM|WHERE|ORDER BY|GROUP BY|LIMIT|JOIN|LEFT JOIN|INNER JOIN|AND|OR)\b/gi, (k) => `\n${k.toUpperCase()}`).trim();
          msg.textContent = "Formatted SQL";
        } else if (mode === "minify") {
          out.value = s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ").replace(/\s*([{}:;,])\s*/g, "$1").trim();
          msg.textContent = `${s.length} → ${out.value.length} chars`;
        } else if (mode === "cron") {
          const [mi, hr, dom, mo, dow] = s.trim().split(/\s+/);
          out.value = `Minute: ${mi || "*"}\nHour: ${hr || "*"}\nDay of month: ${dom || "*"}\nMonth: ${mo || "*"}\nDay of week: ${dow || "*"}`;
          msg.textContent = "5-field cron breakdown";
        } else if (mode === "cidr") {
          const [ipStr, pStr] = s.trim().split("/");
          const p = Math.min(32, Math.max(0, Number(pStr ?? 24)));
          const octs = ipStr.split(".").map(Number);
          if (octs.length !== 4 || octs.some((n) => Number.isNaN(n) || n < 0 || n > 255)) throw new Error("Invalid IPv4/CIDR");
          const ip = (((octs[0] << 24) | (octs[1] << 16) | (octs[2] << 8) | octs[3]) >>> 0);
          const mask = p === 0 ? 0 : (0xffffffff << (32 - p)) >>> 0;
          const net = (ip & mask) >>> 0;
          const bcast = (net | (~mask >>> 0)) >>> 0;
          const fmt = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
          out.value = `Network:   ${fmt(net)}\nBroadcast: ${fmt(bcast)}\nNetmask:   ${fmt(mask)}\nHosts:     ${Math.max(0, 2 ** (32 - p) - 2)}`;
          msg.textContent = `/${p} subnet`;
        } else if (mode === "base") {
          const n = BigInt(s.trim() || "0");
          out.value = `Decimal: ${n.toString(10)}\nHex:     0x${n.toString(16).toUpperCase()}\nBinary:  0b${n.toString(2)}\nOctal:   0o${n.toString(8)}\nBase 36: ${n.toString(36).toUpperCase()}`;
          msg.textContent = "Arbitrary-precision BigInt conversion";
        }
        msg.className = "sx-msg sx-msg--ok";
      } catch (err) {
        msg.className = "sx-msg sx-msg--err";
        msg.textContent = err.message || String(err);
      }
    }

    ta.addEventListener("input", run);
    rxIn.addEventListener("input", run);
    mount.append(
      mode === "regex" ? ctx.panel("Pattern", rxIn) : null,
      el("div", { class: "sx-split" },
        ctx.panel("Input", ta),
        ctx.panel("Result", mode === "regex" ? hlBox : out, mode === "regex" ? null : el("div", { class: "sx-btns", style: { marginTop: "8px" } },
          el("button", { type: "button", class: "btn btn--primary", text: "Copy", onClick: () => ctx.copy(out.value) }),
        )),
      ),
      msg,
    );
    run();
  };

  /* ------------------------------------------------ DESIGN & COLOR ENGINE */
  function hexToRgb(hex) {
    const h = hex.replace("#", "");
    const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.padEnd(6, "0");
    return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
  }
  function relLum([r, g, b]) {
    const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }
  function rgbToHsl([r, g, b]) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
    let h = 0, s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      h = max === r ? ((g - b) / d + (g < b ? 6 : 0)) : max === g ? ((b - r) / d + 2) : ((r - g) / d + 4);
      h *= 60;
    }
    return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
  }

  E.design = function runDesign(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "color";
    const { el } = ctx;

    if (mode === "contrast") {
      const fgIn = el("input", { type: "color", value: "#f27842" });
      const bgIn = el("input", { type: "color", value: "#0b0c0f" });
      const demo = el("div", { class: "sx-demo", text: "Oxibench Graphite & Oxide Copper — Aa Bb Cc" });
      const kv = el("dl", { class: "sx-kv" });
      function run() {
        const l1 = relLum(hexToRgb(fgIn.value)), l2 = relLum(hexToRgb(bgIn.value));
        const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        demo.style.background = bgIn.value;
        demo.style.color = fgIn.value;
        demo.style.fontSize = "22px";
        demo.style.fontWeight = "600";
        kv.textContent = "";
        kv.append(
          el("div", {}, el("dt", { text: "Contrast ratio" }), el("dd", { class: "is-big", text: `${ratio.toFixed(2)}:1` })),
          el("div", {}, el("dt", { text: "WCAG AA (Normal)" }), el("dd", { text: ratio >= 4.5 ? "PASS (≥ 4.5)" : "FAIL" })),
          el("div", {}, el("dt", { text: "WCAG AA (Large)" }), el("dd", { text: ratio >= 3.0 ? "PASS (≥ 3.0)" : "FAIL" })),
          el("div", {}, el("dt", { text: "WCAG AAA" }), el("dd", { text: ratio >= 7.0 ? "PASS (≥ 7.0)" : "FAIL" })),
        );
      }
      fgIn.addEventListener("input", run);
      bgIn.addEventListener("input", run);
      mount.append(
        ctx.panel("Pick colors", el("div", { class: "sx-row" },
          el("label", { class: "sx-field" }, el("span", { text: "Text color" }), fgIn),
          el("label", { class: "sx-field" }, el("span", { text: "Background" }), bgIn),
        )),
        ctx.panel("Preview & WCAG 2.1 score", demo, el("div", { style: { marginTop: "12px" } }, kv)),
      );
      run();
      return;
    }

    if (mode === "gradient" || mode === "shadow" || mode === "glass") {
      const c1 = el("input", { type: "color", value: "#e8622b" });
      const c2 = el("input", { type: "color", value: "#17191d" });
      const ang = el("input", { type: "range", min: "0", max: "360", value: "135" });
      const demo = el("div", { class: "sx-demo" });
      const cssOut = el("pre", { class: "sx-out" });
      function run() {
        let css = "";
        if (mode === "gradient") {
          css = `background: linear-gradient(${ang.value}deg, ${c1.value}, ${c2.value});`;
          demo.style.cssText = css;
        } else if (mode === "shadow") {
          css = `box-shadow: 0 ${Math.round(Number(ang.value) / 10)}px ${Math.round(Number(ang.value) / 4)}px -6px rgba(0, 0, 0, 0.45);`;
          demo.style.background = "var(--bg-elevated)";
          demo.style.boxShadow = css.replace("box-shadow:", "").replace(";", "");
        } else {
          css = `background: rgba(255, 255, 255, 0.08);\nbackdrop-filter: blur(${Math.max(4, Math.round(Number(ang.value) / 15))}px);\nborder: 1px solid rgba(255, 255, 255, 0.16);`;
          demo.style.background = "linear-gradient(135deg, #e8622b44, #3b82f644)";
        }
        cssOut.textContent = css;
      }
      [c1, c2, ang].forEach((n) => n.addEventListener("input", run));
      mount.append(
        ctx.panel("Controls", el("div", { class: "sx-row" },
          el("label", { class: "sx-field" }, el("span", { text: "Color 1" }), c1),
          el("label", { class: "sx-field" }, el("span", { text: "Color 2" }), c2),
          el("label", { class: "sx-field sx-field--grow" }, el("span", { text: "Angle / Intensity" }), ang),
        )),
        ctx.panel("Preview & CSS", demo, el("div", { style: { marginTop: "12px" } }, cssOut), el("div", { class: "sx-btns", style: { marginTop: "8px" } },
          el("button", { type: "button", class: "btn btn--primary", text: "Copy CSS", onClick: () => ctx.copy(cssOut.textContent) }),
        )),
      );
      run();
      return;
    }

    if (mode === "pxrem" || mode === "clamp") {
      const pxIn = el("input", { type: "number", class: "sx-w-num", value: "24" });
      const rootIn = el("input", { type: "number", class: "sx-w-num", value: "16" });
      const out = el("pre", { class: "sx-out" });
      function run() {
        const px = Number(pxIn.value) || 16, r = Number(rootIn.value) || 16;
        out.textContent = mode === "pxrem"
          ? `${px}px = ${(px / r).toFixed(4).replace(/\.?0+$/, "")}rem (root ${r}px)`
          : `font-size: clamp(${(px * 0.75 / r).toFixed(2)}rem, ${(px / 10).toFixed(2)}vw, ${(px * 1.4 / r).toFixed(2)}rem);`;
      }
      [pxIn, rootIn].forEach((n) => n.addEventListener("input", run));
      mount.append(ctx.panel("Values", el("div", { class: "sx-row" },
        el("label", { class: "sx-field" }, el("span", { text: "Size (px)" }), pxIn),
        el("label", { class: "sx-field" }, el("span", { text: "Root font size (px)" }), rootIn),
      )), ctx.panel("CSS", out, el("div", { class: "sx-btns", style: { marginTop: "8px" } }, el("button", { type: "button", class: "btn btn--primary", text: "Copy", onClick: () => ctx.copy(out.textContent) }))));
      run();
      return;
    }

    if (mode === "svg") {
      const ta = el("textarea", { value: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="120" height="120">\n  <!-- Oxibench bevel mark -->\n  <path fill="#f27842" d="M3 13H13V15H3Z"/>\n  <path fill="#f2f3f5" fill-rule="evenodd" d="M5.5 1H10.5L13 3.5V8.5L10.5 11H5.5L3 8.5V3.5ZM6.33 3L5 4.33V7.67L6.33 9H9.67L11 7.67V4.33L9.67 3Z"/>\n</svg>` });
      const out = el("textarea", { readonly: true });
      const img = el("img", { alt: "Sandboxed SVG preview" });
      let blobUrl = null;
      const deferRevoke = (u) => { if (u) setTimeout(() => URL.revokeObjectURL(u), 500); };
      ctx.onCleanup(() => { img.removeAttribute("src"); deferRevoke(blobUrl); blobUrl = null; });
      function run() {
        const min = ta.value.replace(/<!--[\s\S]*?-->/g, "").replace(/>\s+</g, "><").replace(/\s{2,}/g, " ").trim();
        out.value = min;
        deferRevoke(blobUrl);
        blobUrl = URL.createObjectURL(new Blob([min], { type: "image/svg+xml" }));
        img.src = blobUrl;
      }
      ta.addEventListener("input", run);
      mount.append(
        el("div", { class: "sx-split" }, ctx.panel("SVG source", ta), ctx.panel("Optimized SVG", out, el("div", { class: "sx-btns", style: { marginTop: "8px" } }, el("button", { type: "button", class: "btn btn--primary", text: "Copy", onClick: () => ctx.copy(out.value) })))),
        ctx.panel("Sandboxed preview", el("div", { class: "sx-preview__box" }, img)),
      );
      run();
      return;
    }

    // color / harmony / shades
    const pick = el("input", { type: "color", value: "#e8622b" });
    const kv = el("dl", { class: "sx-kv" });
    const sw = el("div", { class: "sx-swatches" });
    function run() {
      const rgb = hexToRgb(pick.value);
      const [h, s, l] = rgbToHsl(rgb);
      kv.textContent = "";
      kv.append(
        el("div", {}, el("dt", { text: "HEX" }), el("dd", { text: pick.value.toUpperCase() })),
        el("div", {}, el("dt", { text: "RGB" }), el("dd", { text: `rgb(${rgb.join(", ")})` })),
        el("div", {}, el("dt", { text: "HSL" }), el("dd", { text: `hsl(${h} ${s}% ${l}%)` })),
      );
      sw.textContent = "";
      const shifts = mode === "shades" ? [92, 82, 70, 58, 48, 38, 28, 18] : [0, 30, 120, 180, 240, 330];
      for (const v of shifts) {
        const css = mode === "shades" ? `hsl(${h} ${s}% ${v}%)` : `hsl(${(h + v) % 360} ${s}% ${l}%)`;
        sw.append(el("button", { type: "button", class: "sx-swatch", onClick: () => ctx.copy(css) },
          el("i", { style: { background: css } }),
          el("span", { text: css }),
        ));
      }
    }
    pick.addEventListener("input", run);
    mount.append(
      ctx.panel("Pick base color", el("div", { class: "sx-row" }, el("label", { class: "sx-field" }, el("span", { text: "Color" }), pick))),
      ctx.panel("Values", kv),
      ctx.panel(mode === "shades" ? "Tints & shades (click to copy)" : "Harmonies (click to copy)", sw),
    );
    run();
  };

  /* ------------------------------------------------ CALCULATORS & UTILITIES */
  E.calc = function runCalc(mount, ctx) {
    const mode = ctx.tool.kind.split(":")[1] || "units";
    const { el } = ctx;

    if (mode === "timer") {
      let running = false, elapsed = 0, id = null, last = 0;
      const disp = el("div", { class: "sx-big", text: "00:00.0" });
      const fmt = (ms) => {
        const s = Math.floor(ms / 1000);
        return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}.${Math.floor((ms % 1000) / 100)}`;
      };
      ctx.onCleanup(() => { if (id) clearInterval(id); });
      mount.append(ctx.panel("Stopwatch / Focus timer",
        disp,
        el("div", { class: "sx-btns", style: { justifyContent: "center" } },
          el("button", { type: "button", class: "btn btn--primary", text: "Start / Pause", onClick: () => {
            if (running) { running = false; clearInterval(id); id = null; }
            else { running = true; last = performance.now(); id = setInterval(() => { elapsed += performance.now() - last; last = performance.now(); disp.textContent = fmt(elapsed); }, 100); }
          } }),
          el("button", { type: "button", class: "btn btn--ghost", text: "Reset", onClick: () => { running = false; clearInterval(id); id = null; elapsed = 0; disp.textContent = "00:00.0"; } }),
        ),
      ));
      return;
    }

    if (mode === "random") {
      const ta = el("textarea", { value: "Alice\nBob\nCharlie\nDana\nEli" });
      const out = el("div", { class: "sx-big", text: "Click to roll" });
      mount.append(
        ctx.panel("Choices (one per line)", ta),
        ctx.panel("Result", out, el("div", { class: "sx-btns", style: { justifyContent: "center" } },
          el("button", { type: "button", class: "btn btn--primary", text: "Pick random", onClick: () => { const items = ta.value.split(/\r?\n/).filter(Boolean); out.textContent = items.length ? items[randInt(items.length)] : "—"; ctx.sound("success"); } }),
          el("button", { type: "button", class: "btn btn--ghost", text: "Roll d20", onClick: () => { out.textContent = `d20 → ${randInt(20) + 1}`; ctx.sound("click"); } }),
          el("button", { type: "button", class: "btn btn--ghost", text: "Flip coin", onClick: () => { out.textContent = randInt(2) ? "Heads" : "Tails"; ctx.sound("click"); } }),
        )),
      );
      return;
    }

    const v1 = el("input", { type: "number", value: mode === "bytes" ? "30.1" : mode === "timestamp" ? String(Math.floor(Date.now() / 1000)) : mode === "aspect" ? "1920" : mode === "loan" ? "250000" : "100" });
    const v2 = el("input", { type: "number", value: mode === "aspect" ? "1080" : mode === "loan" ? "6.5" : "20" });
    const kv = el("dl", { class: "sx-kv" });

    function run() {
      const a = Number(v1.value) || 0, b = Number(v2.value) || 0;
      kv.textContent = "";
      const add = (k, v) => kv.append(el("div", {}, el("dt", { text: k }), el("dd", { text: String(v) })));
      if (mode === "bytes") {
        const bytes = a * 1024 * 1024;
        add("Bytes", Math.round(bytes).toLocaleString());
        add("KB (decimal)", (bytes / 1e3).toFixed(1));
        add("MB (decimal)", (bytes / 1e6).toFixed(2));
        add("MiB (binary)", a.toFixed(2));
        add("GiB (binary)", (a / 1024).toFixed(4));
      } else if (mode === "timestamp") {
        const d = new Date(a * 1000);
        add("ISO 8601 (UTC)", Number.isNaN(d.getTime()) ? "Invalid" : d.toISOString());
        add("Local", Number.isNaN(d.getTime()) ? "Invalid" : d.toLocaleString());
        add("Milliseconds", String(a * 1000));
      } else if (mode === "aspect") {
        const gcd = (x, y) => (y ? gcd(y, x % y) : x);
        const g = gcd(Math.abs(Math.round(a)) || 1, Math.abs(Math.round(b)) || 1);
        add("Ratio", `${Math.round(a / g)}:${Math.round(b / g)}`);
        add("Megapixels", `${((a * b) / 1e6).toFixed(2)} MP`);
        add("Print @ 300 DPI", `${(a / 300).toFixed(2)} × ${(b / 300).toFixed(2)} in`);
      } else if (mode === "loan") {
        const r = b / 100 / 12, n = 360;
        const pmt = r > 0 ? (a * r) / (1 - (1 + r) ** -n) : a / n;
        add("Monthly (30 yr)", `$${pmt.toFixed(2)}`);
        add("Total paid", `$${(pmt * n).toFixed(0)}`);
        add("Total interest", `$${(pmt * n - a).toFixed(0)}`);
      } else if (mode === "percent") {
        add(`${b}% of ${a}`, ((a * b) / 100).toFixed(2));
        add(`After ${b}% discount`, (a * (1 - b / 100)).toFixed(2));
        add(`With ${b}% tip`, (a * (1 + b / 100)).toFixed(2));
      } else if (mode === "datediff") {
        add("Days", String(Math.round(a)));
        add("Weeks", (a / 7).toFixed(1));
        add("Hours", String(Math.round(a * 24)));
      } else {
        add(`${a} km → mi`, (a * 0.621371).toFixed(3));
        add(`${a} kg → lb`, (a * 2.20462).toFixed(3));
        add(`${a} °C → °F`, (a * 1.8 + 32).toFixed(1));
        add(`${a} cm → in`, (a / 2.54).toFixed(2));
      }
    }
    v1.addEventListener("input", run);
    v2.addEventListener("input", run);
    mount.append(
      ctx.panel("Inputs", el("div", { class: "sx-row" },
        el("label", { class: "sx-field sx-field--grow" }, el("span", { text: mode === "bytes" ? "Value (MiB)" : mode === "timestamp" ? "Unix seconds" : mode === "aspect" ? "Width (px)" : mode === "loan" ? "Principal ($)" : "Value A" }), v1),
        ["aspect", "loan", "percent"].includes(mode) ? el("label", { class: "sx-field sx-field--grow" }, el("span", { text: mode === "aspect" ? "Height (px)" : mode === "loan" ? "Annual rate (%)" : "Percent (%)" }), v2) : null,
      )),
      ctx.panel("Calculated", kv),
    );
    run();
  };
})();
