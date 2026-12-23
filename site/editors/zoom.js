/* Oxibench · smooth zoom (window.OXI_ZOOM), for the PDF editor and the desktop app's Studio.
 * One driver for every way to zoom: trackpad pinch (a wheel with Ctrl in Chromium and Firefox, gesture events in WebKit),
 * Ctrl or ⌘ with the wheel, two fingers on a touch screen, buttons and keys. It calls back at most once per frame, so the
 * owner can scale what is already drawn and leave the expensive work (layout, sharper pictures) to settle(). */
"use strict";

(function () {
  const REST = 140; // ms without a change before the zoom counts as finished
  const TAU = 45; // ms: how fast a step (button, key, wheel notch) glides to its end
  const calm = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : { matches: false };

  /**
   * el: the scrolling element that listens. o:
   *   get()          the current scale            min(), max()   its limits
   *   on()           false: leave the event alone
   *   begin(x, y)    a zoom starts               apply(k, x, y) show scale k, keeping the point under (x, y) where it is
   *   settle()       it has ended: lay out for real, sharpen
   * x and y are client coordinates; without them the middle of el is kept.
   */
  window.OXI_ZOOM = (el, o) => {
    let live = false, cur = 1, goal = 1, x = 0, y = 0, raf = 0, rest = 0, last = 0, glide = false, after = null, dead = false;
    const clamp = (k) => Math.min(o.max(), Math.max(o.min(), k));
    function frame(t) {
      raf = 0;
      if (dead) return;
      const dt = Math.min(50, last ? t - last : 16);
      last = t;
      if (glide) {
        const left = Math.log(goal / cur);
        cur = Math.abs(left) < 0.003 ? goal : cur * Math.exp(left * (1 - Math.exp(-dt / TAU)));
      } else cur = goal;
      o.apply(cur, x, y);
      if (cur !== goal) raf = requestAnimationFrame(frame);
    }
    function done() {
      rest = 0;
      if (!live) return;
      if (raf || cur !== goal) { rest = setTimeout(done, REST); return; }
      live = false;
      last = 0;
      const f = after;
      after = null;
      if (f) f();
      o.settle();
    }
    /** Zoom to k. smooth: glide there. then: runs just before settle(), unless another zoom takes over. */
    function to(k, px, py, smooth, then) {
      if (px == null) { const r = el.getBoundingClientRect(); px = r.left + el.clientLeft + el.clientWidth / 2; py = r.top + el.clientTop + el.clientHeight / 2; }
      x = px; y = py;
      if (!live) { live = true; cur = o.get(); if (o.begin) o.begin(x, y); }
      goal = clamp(k);
      glide = Boolean(smooth) && !calm.matches;
      after = then || null;
      if (!raf) raf = requestAnimationFrame(frame);
      clearTimeout(rest);
      rest = setTimeout(done, REST);
    }
    const target = () => (live ? goal : o.get());
    const by = (f, px, py, smooth) => to(target() * f, px, py, smooth);

    function onWheel(e) {
      if (!(e.ctrlKey || e.metaKey) || !o.on()) return;
      e.preventDefault();
      // A pinch reports 100 × the change in size, in small steps: follow it exactly. A mouse wheel clicks in big steps: glide.
      const d = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 100 : e.deltaY;
      const notch = e.deltaMode !== 0 || Math.abs(d) >= 50;
      by(Math.exp(-Math.max(-22, Math.min(22, d)) / 100), e.clientX, e.clientY, notch || (live && glide && cur !== goal));
    }
    // WebKit's pinch on a trackpad
    let from = 1, fingers = null;
    const onStart = (e) => { if (!o.on()) return; e.preventDefault(); from = target(); };
    const onChange = (e) => { if (!o.on()) return; e.preventDefault(); if (!fingers) to(from * e.scale, e.clientX, e.clientY); };
    const onEnd = (e) => { if (o.on()) e.preventDefault(); };
    // two fingers on a touch screen
    const two = (e) => { const [a, b] = e.touches; return { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 }; };
    const onTouch = (e) => {
      if (e.touches.length !== 2 || !o.on()) { fingers = null; return; }
      const t = two(e);
      fingers = { d: Math.max(20, t.d), k: target() };
      if (o.pinch) o.pinch();
    };
    const onMove = (e) => {
      if (!fingers || e.touches.length !== 2) return;
      if (e.cancelable) e.preventDefault();
      const t = two(e);
      to(fingers.k * (t.d / fingers.d), t.x, t.y);
    };
    const all = [["wheel", onWheel], ["gesturestart", onStart], ["gesturechange", onChange], ["gestureend", onEnd], ["touchstart", onTouch], ["touchmove", onMove], ["touchend", onTouch], ["touchcancel", onTouch]];
    for (const [n, f] of all) el.addEventListener(n, f, { passive: false });
    return {
      to, by, target,
      get live() { return live; },
      /** End a zoom now: the last size is shown and laid out at once. */
      finish() { if (!live) return; if (raf) cancelAnimationFrame(raf); raf = 0; clearTimeout(rest); if (cur !== goal) { cur = goal; o.apply(cur, x, y); } done(); },
      /** Drop a zoom where it is, without settle(). */
      stop() { live = false; last = 0; after = null; goal = cur; if (raf) cancelAnimationFrame(raf); raf = 0; clearTimeout(rest); },
      destroy() { dead = true; live = false; if (raf) cancelAnimationFrame(raf); clearTimeout(rest); for (const [n, f] of all) el.removeEventListener(n, f, { passive: false }); },
    };
  };
})();
