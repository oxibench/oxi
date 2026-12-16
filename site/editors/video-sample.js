/* Oxibench video editor · "Try a sample": two short clips, a photo and a music loop,
 * generated in this tab (canvas + WebCodecs + our muxer; WAV written by hand), so the site
 * ships no media and the sample costs nothing until someone asks for it. */
"use strict";

(function () {
  const NS = (window.OXI_VIDEO = window.OXI_VIDEO || {});

  function drawCity(g, W, H, t) {
    const sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, `hsl(${215 + Math.sin(t) * 8},70%,${28 + t * 3}%)`);
    sky.addColorStop(1, `hsl(${25 + t * 4},85%,62%)`);
    g.fillStyle = sky; g.fillRect(0, 0, W, H);
    g.fillStyle = "rgba(255,236,170,0.95)";
    g.beginPath(); g.arc(W * 0.72, H * (0.62 - t * 0.04), H * 0.11, 0, Math.PI * 2); g.fill();
    const layers = [[0.55, "#1e2a44", 0.18, 3], [0.66, "#141c30", 0.3, 7], [0.78, "#0b1020", 0.55, 13]];
    for (const [base, col, speed, seed] of layers) {
      g.fillStyle = col;
      let x = -((t * W * speed) % (W * 0.1));
      let i = seed;
      while (x < W) {
        const bw = W * (0.05 + ((i * 37) % 7) / 100), bh = H * (0.12 + ((i * 53) % 11) / 40);
        g.fillRect(x, H * base - bh + H * 0.22, bw - 3, bh + H);
        if (col === "#0b1020") {
          g.fillStyle = "rgba(255,210,120,0.8)";
          for (let wy = H * base - bh + H * 0.25; wy < H; wy += H * 0.05) for (let wx = x + 6; wx < x + bw - 10; wx += W * 0.018) if (((wx * 7 + wy * 3 + i) | 0) % 5 === 0) g.fillRect(wx, wy, W * 0.008, H * 0.018);
          g.fillStyle = col;
        }
        x += bw; i++;
      }
    }
  }
  function drawWaves(g, W, H, t) {
    const sky = g.createLinearGradient(0, 0, 0, H * 0.5);
    sky.addColorStop(0, "#7cc4ff"); sky.addColorStop(1, "#e9f6ff");
    g.fillStyle = sky; g.fillRect(0, 0, W, H);
    for (let k = 0; k < 6; k++) {
      const y0 = H * (0.45 + k * 0.1);
      g.fillStyle = `hsl(${198 + k * 4},${70 - k * 4}%,${52 - k * 6}%)`;
      g.beginPath(); g.moveTo(0, H);
      for (let x = 0; x <= W; x += 8) g.lineTo(x, y0 + Math.sin(x / (W * 0.09) + t * (1.4 + k * 0.35) + k) * H * (0.018 + k * 0.004));
      g.lineTo(W, H); g.closePath(); g.fill();
    }
    g.fillStyle = "#fff";
    g.beginPath(); g.moveTo(W * (0.2 + t * 0.05), H * 0.43); g.lineTo(W * (0.26 + t * 0.05), H * 0.43); g.lineTo(W * (0.23 + t * 0.05), H * 0.25); g.closePath(); g.fill();
  }
  function drawSunset(g, W, H) {
    const sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, "#2b1055"); sky.addColorStop(0.55, "#d53369"); sky.addColorStop(1, "#ffb347");
    g.fillStyle = sky; g.fillRect(0, 0, W, H);
    g.fillStyle = "#ffd27f"; g.beginPath(); g.arc(W * 0.5, H * 0.62, H * 0.16, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#3a1a4a"; g.beginPath(); g.moveTo(0, H);
    for (let x = 0; x <= W; x += 10) g.lineTo(x, H * 0.7 - Math.abs(Math.sin(x / 140)) * H * 0.2 - Math.sin(x / 41) * 10);
    g.lineTo(W, H); g.fill();
    g.fillStyle = "#200d2e"; g.beginPath(); g.moveTo(0, H);
    for (let x = 0; x <= W; x += 10) g.lineTo(x, H * 0.82 - Math.abs(Math.sin(x / 90 + 2)) * H * 0.12);
    g.lineTo(W, H); g.fill();
  }

  async function tone(seconds, kind) {
    const sr = 48000;
    const oac = new OfflineAudioContext(2, Math.ceil(seconds * sr), sr);
    const out = oac.createGain(); out.gain.value = 0.25; out.connect(oac.destination);
    if (kind === "pad") {
      for (const f of [220, 277.18, 329.63]) {
        const o = oac.createOscillator(); o.type = "triangle"; o.frequency.value = f;
        const gn = oac.createGain(); gn.gain.setValueAtTime(0, 0); gn.gain.linearRampToValueAtTime(0.5, 0.4); gn.gain.setValueAtTime(0.5, seconds - 0.4); gn.gain.linearRampToValueAtTime(0, seconds);
        o.connect(gn).connect(out); o.start(); o.stop(seconds);
      }
    } else {
      const n = oac.createBuffer(1, oac.length, sr), d = n.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      const src = oac.createBufferSource(); src.buffer = n;
      const f = oac.createBiquadFilter(); f.type = "lowpass"; f.frequency.value = 700;
      const gn = oac.createGain();
      for (let t = 0; t < seconds; t += 2) { gn.gain.setValueAtTime(0.15, t); gn.gain.linearRampToValueAtTime(0.9, t + 0.9); gn.gain.linearRampToValueAtTime(0.15, t + 2); }
      src.connect(f).connect(gn).connect(out); src.start();
    }
    return oac.startRendering();
  }

  async function makeClip(name, draw, seconds, sound) {
    const W = 1280, H = 720, fps = 30;
    const fmt = (await NS.pickCodecs("mp4", W, H, fps, 4e6, 128000)) ? "mp4" : (await NS.pickCodecs("webm", W, H, fps, 4e6, 128000)) ? "webm" : null;
    if (!fmt) return null;
    const picked = await NS.pickCodecs(fmt, W, H, fps, 4e6, 128000);
    const mux = fmt === "mp4" ? new NS.Mp4Muxer({ video: { codec: picked.video.codec, width: W, height: H }, audio: picked.audio ? { codec: picked.audio.codec, sampleRate: 48000, channels: 2, duration: seconds, priming: picked.audio.codec.startsWith("mp4a") ? await NS.measureDelay(picked.audio) : 0 } : null })
      : new NS.WebmMuxer({ video: { codec: picked.video.codec, width: W, height: H }, audio: picked.audio ? { codec: picked.audio.codec, sampleRate: 48000, channels: 2 } : null });
    let err = null;
    if (picked.audio) {
      const buf = await tone(seconds, sound);
      const ae = new AudioEncoder({ output: (c, m) => mux.addAudio(c, m), error: (e) => { err = e; } });
      ae.configure(picked.audio);
      const L = buf.getChannelData(0), R = buf.getChannelData(1);
      for (let i = 0; i < buf.length; i += 960) {
        const n = Math.min(960, buf.length - i);
        const data = new Float32Array(n * 2); data.set(L.subarray(i, i + n)); data.set(R.subarray(i, i + n), n);
        const ad = new AudioData({ format: "f32-planar", sampleRate: 48000, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((i / 48000) * 1e6), data });
        ae.encode(ad); ad.close();
      }
      await ae.flush(); ae.close();
    }
    const ve = new VideoEncoder({ output: (c, m) => mux.addVideo(c, m), error: (e) => { err = e; } });
    ve.configure(picked.video);
    const cv = new OffscreenCanvas(W, H), g = cv.getContext("2d", { alpha: false });
    const n = Math.round(seconds * fps);
    for (let i = 0; i < n; i++) {
      draw(g, W, H, i / fps);
      const vf = new VideoFrame(cv, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
      ve.encode(vf, { keyFrame: i % 30 === 0 });
      vf.close();
      if (ve.encodeQueueSize > 4) await new Promise((r) => setTimeout(r, 0));
    }
    await ve.flush(); ve.close();
    if (err) throw err;
    return new File([mux.finish()], `${name}.${fmt}`, { type: fmt === "mp4" ? "video/mp4" : "video/webm" });
  }

  function wav(buf) {
    const ch = buf.numberOfChannels, n = buf.length, sr = buf.sampleRate;
    const out = new DataView(new ArrayBuffer(44 + n * ch * 2));
    const w = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
    w(0, "RIFF"); out.setUint32(4, 36 + n * ch * 2, true); w(8, "WAVE"); w(12, "fmt ");
    out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true); out.setUint32(24, sr, true);
    out.setUint32(28, sr * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true); w(36, "data"); out.setUint32(40, n * ch * 2, true);
    const chans = []; for (let k = 0; k < ch; k++) chans.push(buf.getChannelData(k));
    let o = 44;
    for (let i = 0; i < n; i++) for (let k = 0; k < ch; k++) { const v = Math.max(-1, Math.min(1, chans[k][i])); out.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true); o += 2; }
    return new Blob([out.buffer], { type: "audio/wav" });
  }
  async function music(seconds) {
    const sr = 44100;
    const oac = new OfflineAudioContext(2, Math.ceil(seconds * sr), sr);
    const master = oac.createGain(); master.gain.value = 0.5; master.connect(oac.destination);
    const bpm = 100, beat = 60 / bpm;
    const chords = [[220, 261.63, 329.63], [174.61, 220, 261.63], [196, 246.94, 293.66], [164.81, 207.65, 246.94]];
    for (let b = 0, t = 0; t < seconds; b++, t = b * beat) {
      const ch = chords[Math.floor(b / 4) % chords.length];
      const f = ch[b % 3] * 2;
      const o = oac.createOscillator(); o.type = "triangle"; o.frequency.value = f;
      const g = oac.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.35, t + 0.01); g.gain.exponentialRampToValueAtTime(0.001, t + beat * 0.95);
      o.connect(g).connect(master); o.start(t); o.stop(t + beat);
      if (b % 4 === 0) for (const fq of ch) {
        const p = oac.createOscillator(); p.type = "sine"; p.frequency.value = fq;
        const pg = oac.createGain(); pg.gain.setValueAtTime(0, t); pg.gain.linearRampToValueAtTime(0.16, t + 0.2); pg.gain.linearRampToValueAtTime(0, t + beat * 4);
        p.connect(pg).connect(master); p.start(t); p.stop(t + beat * 4);
      }
      const k = oac.createOscillator(); k.frequency.setValueAtTime(120, t); k.frequency.exponentialRampToValueAtTime(40, t + 0.15);
      const kg = oac.createGain(); kg.gain.setValueAtTime(0.6, t); kg.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
      k.connect(kg).connect(master); k.start(t); k.stop(t + 0.22);
    }
    return wav(await oac.startRendering());
  }

  NS.makeSamples = async function makeSamples() {
    const files = [];
    const city = await makeClip("sample-city", drawCity, 4, "pad");
    const waves = await makeClip("sample-waves", drawWaves, 4, "waves");
    if (city) files.push(city);
    const cv = new OffscreenCanvas(1280, 720);
    drawSunset(cv.getContext("2d"), 1280, 720);
    files.push(new File([await cv.convertToBlob({ type: "image/png" })], "sample-sunset.png", { type: "image/png" }));
    if (waves) files.push(waves);
    files.push(new File([await music(14)], "sample-music.wav", { type: "audio/wav" }));
    return files;
  };
})();
