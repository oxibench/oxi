/* Oxibench video editor · per-clip pixel effects: chroma key (green screen), temperature, tint and
 * looks. One WebGL fragment shader does all of them on the GPU, for the live preview and for the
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
  const FS = `precision mediump float;
varying vec2 uv;
uniform sampler2D img;
uniform mat3 m; uniform vec3 o; uniform float lift;
uniform float keyOn; uniform vec2 keyC; uniform float sim; uniform float soft; uniform float spill;
vec2 chroma(vec3 c){ return vec2(-0.168736*c.r - 0.331264*c.g + 0.5*c.b, 0.5*c.r - 0.418688*c.g - 0.081312*c.b); }
void main(){
  vec4 s = texture2D(img, uv);
  vec3 c = s.rgb; float a = s.a;
  if (keyOn > 0.5) {
    float d = distance(chroma(c), keyC) * 2.0;
    float k = smoothstep(sim, sim + max(0.001, soft), d);
    float sp = spill * (1.0 - smoothstep(sim, sim + max(0.001, soft) + 0.3, d));
    float l = dot(c, vec3(0.299, 0.587, 0.114));
    c = mix(c, vec3(l), sp);
    a *= k;
  }
  c = m * c + o;
  c = c * (1.0 - lift) + lift;
  c = clamp(c, 0.0, 1.0);
  gl_FragColor = vec4(c * a, a);
}`;

  let gl = null, glCanvas = null, prog = null, tex = null, loc = null, glFailed = false;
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
      for (const n of ["img", "m", "o", "lift", "keyOn", "keyC", "sim", "soft", "spill"]) loc[n] = gl.getUniformLocation(prog, n);
      gl.uniform1i(loc.img, 0);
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
  function params(c) {
    const gr = NS.gradeOf(c);
    const k = c.key && c.key.on ? c.key : null;
    const kc = k ? chroma(...hexRgb(k.color)) : [0, 0];
    return { gr, key: Boolean(k), kc, sim: k ? Number(k.sim ?? 0.4) : 0, smooth: k ? Number(k.smooth ?? 0.08) : 0, spill: k ? Number(k.spill ?? 0.5) : 0 };
  }
  const outSize = (w, h, cap) => {
    const s = Math.min(1, cap / Math.max(w, h));
    return [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))];
  };

  function viaGl(c, src) {
    const g = initGl();
    if (!g) return null;
    const [w, h] = outSize(src.w, src.h, MAX_SIDE);
    if (glCanvas.width !== w || glCanvas.height !== h) { glCanvas.width = w; glCanvas.height = h; }
    g.viewport(0, 0, w, h);
    g.bindTexture(g.TEXTURE_2D, tex);
    g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    try { g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, src.img); }
    catch { return null; }
    const P = params(c);
    const m = P.gr.m; // row-major; WebGL wants column-major
    g.uniformMatrix3fv(loc.m, false, [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]);
    g.uniform3fv(loc.o, P.gr.o);
    g.uniform1f(loc.lift, P.gr.lift);
    g.uniform1f(loc.keyOn, P.key ? 1 : 0);
    g.uniform2fv(loc.keyC, P.kc);
    g.uniform1f(loc.sim, P.sim);
    g.uniform1f(loc.soft, P.smooth);
    g.uniform1f(loc.spill, P.spill);
    g.clearColor(0, 0, 0, 0);
    g.clear(g.COLOR_BUFFER_BIT);
    g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
    return { img: glCanvas, w, h };
  }

  /* CPU fallback: the same maths per pixel, at most 960 px on the long side. */
  let cpu = null;
  const smoothstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  function viaCpu(c, src) {
    const [w, h] = outSize(src.w, src.h, 960);
    if (!cpu) cpu = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : document.createElement("canvas");
    if (cpu.width !== w || cpu.height !== h) { cpu.width = w; cpu.height = h; }
    const g = cpu.getContext("2d", { willReadFrequently: true });
    g.clearRect(0, 0, w, h);
    g.drawImage(src.img, 0, 0, w, h);
    const im = g.getImageData(0, 0, w, h), d = im.data;
    const P = params(c), m = P.gr.m, o = P.gr.o, lift = P.gr.lift;
    const sm = Math.max(0.001, P.smooth);
    for (let i = 0; i < d.length; i += 4) {
      let r = d[i] / 255, gg = d[i + 1] / 255, b = d[i + 2] / 255, a = d[i + 3] / 255;
      if (P.key) {
        const [cb, cr] = chroma(r, gg, b);
        const dist = Math.hypot(cb - P.kc[0], cr - P.kc[1]) * 2;
        const k = smoothstep(P.sim, P.sim + sm, dist);
        const sp = P.spill * (1 - smoothstep(P.sim, P.sim + sm + 0.3, dist));
        const l = 0.299 * r + 0.587 * gg + 0.114 * b;
        r += (l - r) * sp; gg += (l - gg) * sp; b += (l - b) * sp;
        a *= k;
      }
      const R = m[0] * r + m[1] * gg + m[2] * b + o[0], G = m[3] * r + m[4] * gg + m[5] * b + o[1], B = m[6] * r + m[7] * gg + m[8] * b + o[2];
      d[i] = Math.max(0, Math.min(255, (R * (1 - lift) + lift) * 255));
      d[i + 1] = Math.max(0, Math.min(255, (G * (1 - lift) + lift) * 255));
      d[i + 2] = Math.max(0, Math.min(255, (B * (1 - lift) + lift) * 255));
      d[i + 3] = a * 255;
    }
    g.putImageData(im, 0, 0);
    return { img: cpu, w, h };
  }

  function applyFx(c, src) {
    if (!src || !src.img || !(src.w > 0) || !(src.h > 0)) return src;
    return viaGl(c, src) || viaCpu(c, src);
  }
  /** Which path runs here ("webgl" or "cpu"): for the tests and the inspector note. */
  const fxPath = () => (initGl() ? "webgl" : "cpu");

  Object.assign(NS, { applyFx, fxPath });
})();
