/* Oxibench video editor · per-clip pixel effects: chroma key (green screen), temperature, tint,
 * looks, curves and 3D LUTs. One WebGL fragment shader does all of them on the GPU, for the live preview and for the
 * export alike (video-core.js renderFrame calls OXI_VIDEO.applyFx). Without WebGL the same maths
 * runs on the CPU at a reduced size, so the result looks the same, only slower.
 *
 *   applyFx(clip, { img, w, h }) -> { img, w, h }   the processed picture (valid until the next call)
 */
"use strict";

(function () {
  const NS = (window.OXI_VIDEO = window.OXI_VIDEO || {});
  const MAX_SIDE = 4096;

  const VS = `attribute vec2 p; varying vec2 uv; void main(){ uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5); gl_Position = vec4(p, 0.0, 1.0); }`;
  // highp where the GPU has it: LUT slices sit side by side in a texture over 1000 texels wide.
  const FS = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 uv;
uniform sampler2D img; uniform sampler2D crv; uniform sampler2D lut;
uniform mat3 m; uniform vec3 o; uniform float lift;
uniform float keyOn; uniform vec2 keyC; uniform float sim; uniform float soft; uniform float spill; uniform vec3 keyW;
uniform float crvOn; uniform float lutOn; uniform float lutN; uniform float lutMix; uniform vec3 adj;
vec3 curve(vec3 c){ vec3 x = clamp(c, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0;
  return vec3(texture2D(crv, vec2(x.r, 0.5)).r, texture2D(crv, vec2(x.g, 0.5)).g, texture2D(crv, vec2(x.b, 0.5)).b); }
vec3 lut3(vec3 c){ float n = lutN; vec3 s = clamp(c, 0.0, 1.0) * (n - 1.0);
  float b0 = floor(s.b); float b1 = min(b0 + 1.0, n - 1.0); float fb = s.b - b0;
  vec2 a0 = vec2((b0 * n + s.r + 0.5) / (n * n), (s.g + 0.5) / n);
  vec2 a1 = vec2((b1 * n + s.r + 0.5) / (n * n), (s.g + 0.5) / n);
  return mix(texture2D(lut, a0).rgb, texture2D(lut, a1).rgb, fb); }
vec2 chroma(vec3 c){ return vec2(-0.168736*c.r - 0.331264*c.g + 0.5*c.b, 0.5*c.r - 0.418688*c.g - 0.081312*c.b); }
void main(){
  vec4 s = texture2D(img, uv);
  vec3 c = s.rgb; float a = s.a;
  if (keyOn > 0.5) {
    float d = distance(chroma(c), keyC) * 2.0;
    float k = smoothstep(sim, sim + max(0.001, soft), d);
    // Spill suppression: the key's own channel may not rise above the larger of the other two; the
    // brightness taken away comes back on all three, so edges keep their colour and do not darken.
    vec3 nw = vec3(1.0) - keyW;
    float lim = max(max(c.r * nw.r, c.g * nw.g), c.b * nw.b);
    float ex = spill * max(0.0, dot(c, keyW) - lim);
    c = c - keyW * ex + ex * dot(keyW, vec3(0.2126, 0.7152, 0.0722));
    a *= k;
  }
  c = m * c + o;
  c = c * (1.0 - lift) + lift;
  c = clamp(c, 0.0, 1.0);
  if (crvOn > 0.5) c = curve(c);
  if (lutOn > 0.5) c = mix(c, lut3(c), lutMix);
  // brightness, contrast, saturation as the CSS filters define them (1, 1, 1 where the canvas does them itself)
  c = clamp(c * adj.x, 0.0, 1.0);
  c = clamp((c - 0.5) * adj.y + 0.5, 0.0, 1.0);
  c = clamp(mix(vec3(dot(c, vec3(0.213, 0.715, 0.072))), c, adj.z), 0.0, 1.0);
  gl_FragColor = vec4(c * a, a);
}`;

  let gl = null, glCanvas = null, prog = null, tex = null, loc = null, glFailed = false;
  let crvTex = null, crvKey = null, lutTex = null, lutKey = null;
  function initGl() {
    if (gl || glFailed) return gl;
    try {
      glCanvas = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(16, 16) : document.createElement("canvas");
      gl = glCanvas.getContext("webgl", { premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: false, alpha: true });
      if (!gl) throw new Error("no webgl");
      const sh = (type, src) => {
        const x = gl.createShader(type);
        gl.shaderSource(x, src); gl.compileShader(x);
        if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x) || "shader");
        return x;
      };
      prog = gl.createProgram();
      gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
      gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("link");
      gl.useProgram(prog);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const pl = gl.getAttribLocation(prog, "p");
      gl.enableVertexAttribArray(pl);
      gl.vertexAttribPointer(pl, 2, gl.FLOAT, false, 0, 0);
      tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      loc = {};
      for (const n of ["img", "crv", "lut", "m", "o", "lift", "keyOn", "keyC", "keyW", "sim", "soft", "spill", "crvOn", "lutOn", "lutN", "lutMix", "adj"]) loc[n] = gl.getUniformLocation(prog, n);
      gl.uniform1i(loc.img, 0); gl.uniform1i(loc.crv, 1); gl.uniform1i(loc.lut, 2);
      const mkTex = () => {
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        return t;
      };
      crvTex = mkTex(); lutTex = mkTex(); crvKey = lutKey = null;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      if (glCanvas.addEventListener) glCanvas.addEventListener("webglcontextlost", () => { gl = null; glFailed = false; });
    } catch {
      gl = null; glFailed = true;
    }
    return gl;
  }

  const hexRgb = (hex) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
    const n = m ? parseInt(m[1], 16) : 0x00ff00;
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  };
  const chroma = (r, g, b) => [-0.168736 * r - 0.331264 * g + 0.5 * b, 0.5 * r - 0.418688 * g - 0.081312 * b];
  function params(c, project) {
    const gr = NS.gradeOf(c);
    const k = c.key && c.key.on ? c.key : null;
    const krgb = k ? hexRgb(k.color) : [0, 1, 0];
    const kc = chroma(...krgb);
    // The key's main channel (green for a green screen): the one spill suppression holds down.
    const dom = krgb[1] >= krgb[0] && krgb[1] >= krgb[2] ? 1 : krgb[2] >= krgb[0] ? 2 : 0;
    const kw = [0, 0, 0]; kw[dom] = 1;
    const crv = NS.hasCurves && NS.hasCurves(c.curves) ? NS.curvesTables(c.curves) : null;
    const lut = c.lut && c.lut.id && NS.lutOf ? NS.lutOf(project, c.lut.id) : null;
    const lutMix = lut ? Math.max(0, Math.min(1, Number(c.lut.mix ?? 1))) : 0;
    return { gr, key: Boolean(k), kc, kw, dom, sim: k ? Number(k.sim ?? 0.4) : 0, smooth: k ? Number(k.smooth ?? 0.08) : 0, spill: k ? Number(k.spill ?? 0.5) : 0,
      adj: NS.canvasFilters() ? null : [Number(c.brightness ?? 1), Number(c.contrast ?? 1), Number(c.saturation ?? 1)],
      crv, crvKey: crv ? JSON.stringify(c.curves) : null, lut: lutMix > 0 ? lut : null, lutMix };
  }
  const outSize = (w, h, cap) => {
    const s = Math.min(1, cap / Math.max(w, h));
    return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))];
  };

  function viaGl(c, src, project) {
    const g = initGl();
    if (!g) return null;
    const P = params(c, project);
    if (P.crv && crvKey !== P.crvKey) {
      g.activeTexture(g.TEXTURE1); g.bindTexture(g.TEXTURE_2D, crvTex);
      g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, 256, 1, 0, g.RGBA, g.UNSIGNED_BYTE, P.crv);
      crvKey = P.crvKey;
    }
    if (P.lut && lutKey !== P.lut.key) {
      const N = P.lut.size, rgba = new Uint8Array(N * N * N * 4);
      // Slices of blue side by side: texel (b·N + r, g).
      for (let b = 0; b < N; b++) for (let gg = 0; gg < N; gg++) for (let r = 0; r < N; r++) {
        const si = ((b * N + gg) * N + r) * 3, di = (gg * N * N + b * N + r) * 4;
        rgba[di] = P.lut.data[si]; rgba[di + 1] = P.lut.data[si + 1]; rgba[di + 2] = P.lut.data[si + 2]; rgba[di + 3] = 255;
      }
      g.activeTexture(g.TEXTURE2); g.bindTexture(g.TEXTURE_2D, lutTex);
      g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, N * N, N, 0, g.RGBA, g.UNSIGNED_BYTE, rgba);
      lutKey = P.lut.key;
    }
    g.activeTexture(g.TEXTURE1); g.bindTexture(g.TEXTURE_2D, crvTex);
    g.activeTexture(g.TEXTURE2); g.bindTexture(g.TEXTURE_2D, lutTex);
    g.activeTexture(g.TEXTURE0);
    const [w, h] = outSize(src.w, src.h, MAX_SIDE);
    if (glCanvas.width !== w || glCanvas.height !== h) { glCanvas.width = w; glCanvas.height = h; }
    g.viewport(0, 0, w, h);
    g.bindTexture(g.TEXTURE_2D, tex);
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    try { g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, src.img); }
    catch { return null; }
    const m = P.gr.m; // row-major; WebGL wants column-major
    g.uniformMatrix3fv(loc.m, false, [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
    g.uniform3fv(loc.o, P.gr.o);
    g.uniform1f(loc.lift, P.gr.lift);
    g.uniform1f(loc.keyOn, P.key ? 1 : 0);
    g.uniform2fv(loc.keyC, P.kc);
    g.uniform3fv(loc.keyW, P.kw);
    g.uniform1f(loc.sim, P.sim);
    g.uniform1f(loc.soft, P.smooth);
    g.uniform1f(loc.spill, P.spill);
    g.uniform1f(loc.crvOn, P.crv ? 1 : 0);
    g.uniform1f(loc.lutOn, P.lut ? 1 : 0);
    g.uniform1f(loc.lutN, P.lut ? P.lut.size : 2);
    g.uniform1f(loc.lutMix, P.lutMix);
    g.uniform3fv(loc.adj, P.adj || [1, 1, 1]);
    g.clearColor(0, 0, 0, 0);
    g.clear(g.COLOR_BUFFER_BIT);
    g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
    return { img: glCanvas, w, h };
  }

  /* CPU fallback: the same maths per pixel, at most 960 px on the long side. */
  let cpu = null;
  const smoothstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  function viaCpu(c, src, project) {
    const [w, h] = outSize(src.w, src.h, 960);
    if (!cpu) cpu = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : document.createElement("canvas");
    if (cpu.width !== w || cpu.height !== h) { cpu.width = w; cpu.height = h; }
    const g = cpu.getContext("2d", { willReadFrequently: true });
    g.clearRect(0, 0, w, h);
    g.drawImage(src.img, 0, 0, w, h);
    const im = g.getImageData(0, 0, w, h), d = im.data;
    const P = params(c, project), m = P.gr.m, o = P.gr.o, lift = P.gr.lift;
    const sm = Math.max(0.001, P.smooth);
    for (let i = 0; i < d.length; i += 4) {
      let r = d[i] / 255, gg = d[i + 1] / 255, b = d[i + 2] / 255, a = d[i + 3] / 255;
      if (P.key) {
        const [cb, cr] = chroma(r, gg, b);
        const dist = Math.hypot(cb - P.kc[0], cr - P.kc[1]) * 2;
        const k = smoothstep(P.sim, P.sim + sm, dist);
        const ch = [r, gg, b], hi = ch[P.dom];
        const lim = Math.max(P.dom === 0 ? 0 : r, P.dom === 1 ? 0 : gg, P.dom === 2 ? 0 : b);
        const ex = P.spill * Math.max(0, hi - lim);
        if (ex > 0) {
          const back = ex * [0.2126, 0.7152, 0.0722][P.dom];
          r += back; gg += back; b += back;
          if (P.dom === 0) r -= ex; else if (P.dom === 1) gg -= ex; else b -= ex;
        }
        a *= k;
      }
      const R = m[0] * r + m[1] * gg + m[2] * b + o[0], G = m[3] * r + m[4] * gg + m[5] * b + o[1], B = m[6] * r + m[7] * gg + m[8] * b + o[2];
      let cr = Math.max(0, Math.min(1, R * (1 - lift) + lift)), cg = Math.max(0, Math.min(1, G * (1 - lift) + lift)), cb = Math.max(0, Math.min(1, B * (1 - lift) + lift));
      if (P.crv) {
        const ci = (v, ch) => { const u = v * 255, j = Math.floor(u), f = u - j; return (P.crv[j * 4 + ch] * (1 - f) + P.crv[Math.min(255, j + 1) * 4 + ch] * f) / 255; };
        cr = ci(cr, 0); cg = ci(cg, 1); cb = ci(cb, 2);
      }
      if (P.lut) {
        const q = NS.lutSample(P.lut, cr, cg, cb);
        cr += (q[0] - cr) * P.lutMix; cg += (q[1] - cg) * P.lutMix; cb += (q[2] - cb) * P.lutMix;
      }
      if (P.adj) {
        const c01 = (v) => Math.max(0, Math.min(1, v)), [bri, con, sat] = P.adj;
        const f = (v) => c01((c01(v * bri) - 0.5) * con + 0.5);
        cr = f(cr); cg = f(cg); cb = f(cb);
        const y = 0.213 * cr + 0.715 * cg + 0.072 * cb;
        cr = c01(y + (cr - y) * sat); cg = c01(y + (cg - y) * sat); cb = c01(y + (cb - y) * sat);
      }
      d[i] = cr * 255; d[i + 1] = cg * 255; d[i + 2] = cb * 255;
      d[i + 3] = a * 255;
    }
    g.putImageData(im, 0, 0);
    return { img: cpu, w, h };
  }

  /** Force the CPU path (tests compare the two). */
  let forceCpu = false;
  function applyFx(c, src, project) {
    if (!src || !src.img || !(src.w > 0) || !(src.h > 0)) return src;
    return (!forceCpu && viaGl(c, src, project)) || viaCpu(c, src, project);
  }
  /** Which path runs here ("webgl" or "cpu"): for the tests and the inspector note. */
  const fxPath = () => (initGl() ? "webgl" : "cpu");

  Object.assign(NS, { applyFx, fxPath, fxForceCpu: (v) => { forceCpu = Boolean(v); } });
})();
