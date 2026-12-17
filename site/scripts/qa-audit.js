/* In-page audit for the QA sweep (site/scripts/qa-sweep.mjs). Evaluated in the page as
 *   (AUDIT_SOURCE)({ coarse, editor })
 * and returns { frame: [...], visibility: [...], a11y: [...], info: {...} }: each entry one
 * human-readable problem. Pure DOM reads; it changes nothing on the page except the scroll
 * position (restored at the end). */
(function audit(opts) {
  const o = opts || {};
  const doc = document.documentElement;
  const vw = doc.clientWidth;
  const out = { frame: [], visibility: [], a11y: [], info: {} };
  const desc = (e) => {
    if (!e || !e.tagName) return String(e);
    const cls = typeof e.className === 'string' && e.className.trim() ? '.' + e.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
    const t = (e.getAttribute('aria-label') || e.textContent || e.getAttribute('placeholder') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}${cls}${t ? ` "${t}"` : ''}`;
  };
  const shown = (e) => {
    if (!e || !e.isConnected) return false;
    if (e.closest('[hidden], [inert], dialog:not([open]), template')) return false;
    const cs = getComputedStyle(e);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || Number(cs.opacity) === 0) return false;
    const b = e.getBoundingClientRect();
    if (b.width < 1 || b.height < 1) return false;
    if (b.right <= 0 || b.left >= vw) return false; // drawer off-canvas
    // visually-hidden helpers
    if (b.width <= 1 && b.height <= 1) return false;
    if (cs.clip && cs.clip !== 'auto' && /rect\(0/.test(cs.clip)) return false;
    let a = e;
    while (a && a !== document.body) {
      const s = getComputedStyle(a);
      if (Number(s.opacity) === 0 || s.display === 'none' || s.visibility === 'hidden') return false;
      if (s.clipPath && /inset\(50%|circle\(0/.test(s.clipPath)) return false;
      a = a.parentElement;
    }
    return true;
  };
  const tool = document.querySelector('#sx-tool:not([hidden])');
  if (!tool) { out.frame.push('no tool view on screen'); return out; }

  /* ---------------- frame ---------------- */
  out.frame.push(...[...document.querySelectorAll('.sx-panel:not(.sx-sec)')].filter((e) => tool.contains(e)).map((e) => `legacy .sx-panel: ${desc(e)}`));
  // html has overflow-x: clip, so overflow never scrolls; it is cut off. Look for boxes past the edge.
  {
    const bad = [...document.querySelectorAll('body *')].filter((e) => {
      const b = e.getBoundingClientRect();
      if (!b.width || !b.height || (b.right <= vw + 1 && b.left >= -1)) return false;
      if (!shown(e) && !(b.left < 0 || b.right > vw)) return false;
      const cs = getComputedStyle(e);
      if (cs.position === 'fixed' || cs.visibility === 'hidden' || cs.display === 'none') return false;
      if (e.closest('[hidden], dialog:not([open]), .sx-side, .sx-toasts, [aria-hidden=true]')) return false;
      let a = e.parentElement;
      while (a) {
        const s = getComputedStyle(a);
        if (a !== document.body && a !== doc && /(auto|scroll|hidden|clip)/.test(s.overflowX)) return false;
        if (s.position === 'fixed') return false;
        a = a.parentElement;
      }
      return true;
    }).filter((e, _, arr) => !arr.some((x) => x !== e && x.contains(e))).slice(0, 3).map((e) => `${desc(e)} ${Math.round(e.getBoundingClientRect().left)}..${Math.round(e.getBoundingClientRect().right)}`);
    if (bad.length || doc.scrollWidth > vw + 1) out.frame.push(`horizontal overflow (viewport ${vw}, scrollWidth ${doc.scrollWidth}): ${bad.join('; ')}`);
  }
  const h1 = tool.querySelector('h1');
  if (o.editor) {
    const m = tool.querySelector('.sx-editor-mount');
    if (!m) out.frame.push('editor: no .sx-editor-mount');
    else {
      const b = m.getBoundingClientRect();
      if (!m.children.length) out.frame.push('editor: mount is empty');
      if (Math.abs(b.bottom - innerHeight) > 2 && doc.scrollHeight > innerHeight + 2) out.frame.push(`editor: mount does not fill the window (bottom ${Math.round(b.bottom)} of ${innerHeight}, page ${doc.scrollHeight})`);
    }
  } else {
    const th = tool.querySelector('.sx-th');
    if (!th || !shown(th)) out.frame.push('no tool header (.sx-th)');
    const crumbs = tool.querySelector('.sx-crumbs');
    const backB = tool.querySelector('.sx-th__back');
    if (!(shown(crumbs) || shown(backB))) out.frame.push('neither breadcrumb nor back button visible');
    if (!h1 || !shown(h1) || !h1.textContent.trim()) out.frame.push('no visible h1');
    const wb = tool.querySelector('.sx-wb');
    if (!wb) out.frame.push('no workbench (.sx-wb)');
    else {
      const rail = wb.querySelector('.sx-wb__rail');
      const isRail = wb.classList.contains('is-rail');
      out.info.rail = isRail;
      out.info.wbWidth = wb.clientWidth;
      if (wb.clientWidth >= 860 && !isRail) out.frame.push(`workbench ${wb.clientWidth}px wide but no rail`);
      if (wb.clientWidth < 860 && isRail) out.frame.push(`rail on a ${wb.clientWidth}px workbench`);
      if (!rail || (isRail && !shown(rail))) out.frame.push('rail column missing');
      const about = wb.querySelector('.sx-about');
      if (!about || !shown(about)) out.frame.push('About this tool missing');
      const ins = [...wb.querySelectorAll('.sx-wb__in > .sx-sec')].filter(shown);
      const opts = [...wb.querySelectorAll('.sx-sec--opts')].filter(shown);
      const outs = [...wb.querySelectorAll('.sx-wb__out > .sx-sec, .sx-wb__res > *, .sx-wb__out > .sx-status')].filter(shown);
      const legacy = wb.querySelector('.sx-ws__body');
      out.info.legacyKids = legacy ? legacy.children.length : 0;
      if (legacy && [...legacy.children].some(shown)) out.frame.push(`content in the legacy main mount (.sx-ws__body): ${desc([...legacy.children].find(shown))}`);
      if (!ins.length) out.info.noInput = true;
      const top = (e) => e.getBoundingClientRect().top + scrollY;
      const lastIn = ins.length ? Math.max(...ins.map(top)) : -1;
      for (const x of outs) if (top(x) < lastIn) out.frame.push(`output ${desc(x)} sits above the input`);
      if (isRail) {
        const main = wb.querySelector('.sx-wb__main').getBoundingClientRect();
        const r = rail.getBoundingClientRect();
        if (r.left < main.right - 1) out.frame.push('rail is not to the right of the main column');
        for (const x of opts) if (!rail.contains(x)) out.frame.push(`options outside the rail: ${desc(x)}`);
      } else {
        // Live tools (output that follows the input as you type, .is-live) put the output before the options on phones.
        const live = wb.classList.contains('is-live');
        out.info.live = live;
        const order = (live ? [['input', ins[0]], ['output', outs[0]], ['options', opts[0]], ['about', about]] : [['input', ins[0]], ['options', opts[0]], ['output', outs[0]], ['about', about]]).filter(([, e]) => e && shown(e));
        for (let i = 1; i < order.length; i++) {
          if (top(order[i][1]) < top(order[i - 1][1]) - 1) out.frame.push(`stacked order: ${order[i][0]} above ${order[i - 1][0]}`);
        }
      }
      // at most one visible primary action (the rail button and its bottom-bar mirror never both)
      const prim = [...tool.querySelectorAll('.btn--primary')].filter((b) => shown(b) && !b.closest('.sx-wb__res, .sx-res, .sx-menu, dialog, .sx-toasts'));
      out.info.primaries = prim.length;
      if (prim.length > 1) out.frame.push(`${prim.length} primary actions visible: ${prim.slice(0, 3).map(desc).join(', ')}`);
      // the fixed bottom bar must not cover the end of the page
      const bar = tool.querySelector('.sx-actionbar');
      if (bar && shown(bar) && getComputedStyle(bar).position === 'fixed') {
        const y0 = scrollY;
        window.scrollTo({ top: doc.scrollHeight, behavior: 'instant' });
        const bt = bar.getBoundingClientRect().top;
        const last = [...document.querySelectorAll('main a, main h3, main code, main p, footer a, footer p, footer span')].filter((e) => shown(e) && !bar.contains(e) && getComputedStyle(e).position !== 'fixed')
          .sort((a, b) => a.getBoundingClientRect().bottom - b.getBoundingClientRect().bottom).pop();
        if (last && last.getBoundingClientRect().bottom > bt + 1) out.visibility.push(`bottom action bar covers ${desc(last)} at the end of the page`);
        window.scrollTo({ top: y0, behavior: 'instant' });
      }
    }
  }

  /* ---------------- visibility: clipping and overlap ---------------- */
  const scope = tool;
  const textEls = [...scope.querySelectorAll('*')].filter((e) => {
    if (['SCRIPT', 'STYLE', 'svg', 'SVG', 'CANVAS', 'VIDEO', 'IMG', 'OPTION', 'TEXTAREA', 'PRE', 'CODE'].includes(e.tagName)) return false;
    if (e.closest('svg, pre, code, textarea, .sx-res__name, [data-qa-skip]')) return false;
    return [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && shown(e);
  });
  const clipped = [];
  for (const e of textEls) {
    const cs = getComputedStyle(e);
    const inBtn = e.closest('button, .btn, [role=button], [role=tab]');
    const ox = cs.overflowX, oy = cs.overflowY;
    const hideX = /(hidden|clip)/.test(ox), hideY = /(hidden|clip)/.test(oy);
    const clampOk = cs.webkitLineClamp && cs.webkitLineClamp !== 'none';
    if ((hideX && e.scrollWidth > e.clientWidth + 1) || (hideY && e.scrollHeight > e.clientHeight + 2 && !clampOk)) {
      if (inBtn || cs.textOverflow !== 'ellipsis') clipped.push(`${inBtn ? 'button text cut' : 'text clipped'}: ${desc(e)} (${e.scrollWidth}x${e.scrollHeight} in ${e.clientWidth}x${e.clientHeight})`);
    } else if (inBtn && inBtn !== e && cs.textOverflow === 'ellipsis' && e.scrollWidth > e.clientWidth + 1) {
      clipped.push(`button text cut: ${desc(e)}`);
    }
    // clipped by a non-scrolling ancestor
    let a = e.parentElement;
    const b = e.getBoundingClientRect();
    while (a && a !== document.body) {
      const s = getComputedStyle(a);
      if (/(auto|scroll)/.test(s.overflowX + s.overflowY)) break;
      if (/(hidden|clip)/.test(s.overflowX + s.overflowY)) {
        const r = a.getBoundingClientRect();
        if (b.right > r.right + 2 || b.left < r.left - 2 || b.bottom > r.bottom + 2 || b.top < r.top - 2) {
          // Ignore when the ancestor is itself an ellipsis/clamp container (expected truncation).
          const as = getComputedStyle(a);
          if (!(as.textOverflow === 'ellipsis' || (as.webkitLineClamp && as.webkitLineClamp !== 'none'))) clipped.push(`text cut by ${desc(a)}: ${desc(e)}`);
        }
        break;
      }
      a = a.parentElement;
    }
  }
  out.visibility.push(...[...new Set(clipped)].slice(0, 8));

  // Overlap between text-bearing or interactive siblings (neither contains the other).
  // Like the fixed bottom bar, the action of a rail taller than the window sticks to the bottom edge on
  // purpose (.is-tallrail .sx-wb__act) and options scroll past it; it is not counted as an overlap.
  const boxes = [...scope.querySelectorAll('button, a, input:not([type=hidden]), select, textarea, label, h1, h2, h3, p, summary, .fmt, .sx-kv dt, .sx-kv dd')]
    .filter((e) => shown(e) && !e.closest('.sx-editor-mount, .sx-toasts, .sx-actionbar, .sx-wb.is-tallrail .sx-wb__act, [data-qa-skip]') && getComputedStyle(e).position !== 'fixed')
    .filter((e) => !(e.tagName === 'INPUT' && ['checkbox', 'radio', 'range', 'file', 'color'].includes(e.type)))
    .slice(0, 400);
  const rects = boxes.map((e) => e.getBoundingClientRect());
  const overl = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const A = boxes[i], B = boxes[j];
      if (A.contains(B) || B.contains(A)) continue;
      if (A.tagName === 'LABEL' && (A.control === B || A.htmlFor && A.htmlFor === B.id)) continue;
      if (B.tagName === 'LABEL' && (B.control === A || B.htmlFor && B.htmlFor === A.id)) continue;
      const a = rects[i], b = rects[j];
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 3 && h > 3) overl.push(`${desc(A)} overlaps ${desc(B)} (${Math.round(w)}x${Math.round(h)})`);
    }
  }
  out.visibility.push(...overl.slice(0, 6));

  /* ---------------- accessibility: contrast and touch targets ---------------- */
  // Any CSS colour (oklch, color-mix results, rgb…) → [r, g, b, a] via a 1×1 canvas.
  const cv = document.createElement('canvas'); cv.width = cv.height = 1;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  const cache = new Map();
  const parse = (c) => {
    if (!c) return null;
    if (cache.has(c)) return cache.get(c);
    let v = null;
    if (c === 'transparent' || /^rgba\(0, 0, 0, 0\)$/.test(c)) v = [0, 0, 0, 0];
    else {
      cx.clearRect(0, 0, 1, 1);
      cx.fillStyle = '#000'; cx.fillStyle = c;
      cx.fillRect(0, 0, 1, 1);
      const d = cx.getImageData(0, 0, 1, 1).data;
      v = [d[0], d[1], d[2], d[3] / 255];
    }
    cache.set(c, v);
    return v;
  };
  const lum = ([r, g, b]) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const over = (top, bot) => { const a = top[3]; return [top[0] * a + bot[0] * (1 - a), top[1] * a + bot[1] * (1 - a), top[2] * a + bot[2] * (1 - a), 1]; };
  const bgOf = (e) => {
    const layers = [];
    let a = e;
    while (a) {
      const s = getComputedStyle(a);
      if (s.backgroundImage && s.backgroundImage !== 'none') return null; // gradient or image: unknown
      if (s.backdropFilter && s.backdropFilter !== 'none' && parse(s.backgroundColor)?.[3] < 0.9) return null;
      const c = parse(s.backgroundColor);
      if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
      a = a.parentElement;
    }
    let base = [255, 255, 255, 1];
    if (!a) { const c = parse(getComputedStyle(doc).backgroundColor); if (c && c[3] > 0) base = c; }
    for (let i = layers.length - 1; i >= 0; i--) base = over(layers[i], base);
    return base;
  };
  const lowC = [];
  for (const e of textEls) {
    if (e.closest('[disabled], [aria-disabled=true], .is-disabled, canvas')) continue;
    if (e.closest('.sx-editor-mount') && !o.editor) continue;
    const cs = getComputedStyle(e);
    let fg = parse(cs.color);
    if (!fg) continue;
    let op = 1;
    for (let a = e; a; a = a.parentElement) op *= Number(getComputedStyle(a).opacity);
    fg = [fg[0], fg[1], fg[2], fg[3] * op];
    const bg = bgOf(e);
    if (!bg) continue;
    const f = over(fg, bg);
    const L1 = lum(f), L2 = lum(bg);
    const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const px = parseFloat(cs.fontSize);
    const large = px >= 24 || (px >= 18.66 && Number(cs.fontWeight) >= 700);
    const need = large ? 3 : 4.5;
    if (ratio < need - 0.05) lowC.push(`contrast ${ratio.toFixed(2)} < ${need}: ${desc(e)} (${cs.color} on rgb(${bg.slice(0, 3).map(Math.round).join(',')}))`);
  }
  out.a11y.push(...[...new Set(lowC)].slice(0, 8));

  if (o.coarse) {
    const small = [];
    const targets = [...tool.querySelectorAll('button, a, select, input, textarea, summary, [role=button], [role=tab], [tabindex="0"]')].filter((e) => shown(e) || (e.tagName === 'INPUT' && ['checkbox', 'radio'].includes(e.type)));
    for (const e of targets) {
      if (e.closest('[data-qa-skip]')) continue;
      if (e.tagName === 'INPUT' && e.type === 'hidden') continue;
      if (e.tagName === 'INPUT' && e.type === 'file') continue;
      let box = e;
      if (e.tagName === 'INPUT' && ['checkbox', 'radio'].includes(e.type)) { box = e.closest('label') || (e.id && document.querySelector(`label[for="${e.id}"]`)); if (!box || !shown(box)) { if (!shown(e)) continue; box = e; } }
      if (e.tagName === 'A' && getComputedStyle(e).display === 'inline' && e.closest('p, li, dd, small, span')) {
        const parentText = (e.closest('p, li, dd, small, span').textContent || '').trim();
        if (parentText.length > (e.textContent || '').trim().length + 3) continue; // inline link in a sentence
      }
      const r = box.getBoundingClientRect();
      const h = r.height, w = r.width;
      if (h < 39.5 || w < 39.5) small.push(`${Math.round(w)}x${Math.round(h)} target: ${desc(e)}`);
    }
    out.a11y.push(...[...new Set(small)].slice(0, 10));
  }
  return out;
})
