// Cross-cutting checks on every one of the 68 tools: opens, no console errors, no legacy panels, no overflow at 390 px,
// touch targets, samples work, every button is wired, errors are one plain sentence plus a code.
import { ALL_IDS, openTool, legacyPanels, status, q } from './tools-text-lib.mjs';

const SKIP_CLICK = new Set(['Open file', 'Paste', 'Download', 'Download all (.zip)', 'Pick from screen']);

export async function all(T) {
  /* 1440 light: structure, sample, buttons, errors */
  const pd = await T.b.page({ width: 1440, height: 900, theme: 'light' });
  for (const id of ALL_IDS) {
    const e0 = pd.errors.length;
    await openTool(pd, T.base, id);
    const info = await pd.ev(`({ h1: document.querySelector('.sx-th__title, .sx-tool__title, h1')?.innerText || '', sections: document.querySelectorAll('.sx-sec').length, hasInput: Boolean(document.querySelector('.sx-sec')), options: Boolean(document.querySelector('details.sx-sec, .sx-opts')), ta: document.querySelectorAll('textarea').length })`);
    T.ok(`${id}: opens with an input section and options in the rail`, info.sections >= 2, JSON.stringify(info));
    T.ok(`${id}: no legacy panels`, (await legacyPanels(pd)) === 0);
    T.ok(`${id}: no console errors on open`, pd.errors.length === e0, pd.errors.slice(e0).join(' | ').slice(0, 200));
    const emptyStatus = await status(pd);
    T.ok(`${id}: the empty state is calm (no error before the user does anything)`, !/E-[A-Z]/.test(emptyStatus) || /E-CRYPTO-NO/.test(emptyStatus), emptyStatus);

    // try a sample, if the tool has one
    const sampled = await pd.ev(`(() => { const b = [...document.querySelectorAll('main button, .sx-wb button')].find((x) => x.textContent.trim() === 'Try a sample'); if (!b) return false; b.click(); return true; })()`);
    if (sampled) {
      await pd.sleep(900);
      const st = await status(pd);
      T.ok(`${id}: Try a sample works without an error`, !/E-[A-Z]/.test(st) && pd.errors.length === e0, `${st} ${pd.errors.slice(e0).join(' | ').slice(0, 160)}`);
    }

    // every enabled button does something and nothing throws
    const labels = await pd.ev(`[...document.querySelectorAll('.sx-sec button, .sx-wb button')].filter((b) => !b.disabled && !b.hidden && b.offsetParent && !b.closest('.sx-nav, .sx-top')).map((b) => (b.getAttribute('aria-label') || b.textContent).trim()).filter(Boolean)`);
    let clicked = 0;
    for (const lab of [...new Set(labels)]) {
      if (SKIP_CLICK.has(lab) || /^Copy/.test(lab) === false && /sample/i.test(lab) === false && /Download/.test(lab)) continue;
      const ok = await pd.ev(`(() => { const b = [...document.querySelectorAll('.sx-sec button, .sx-wb button')].find((x) => !x.disabled && (x.getAttribute('aria-label') || x.textContent).trim() === ${JSON.stringify(lab)}); if (!b) return false; b.click(); return true; })()`);
      if (ok) clicked++;
      await pd.sleep(40);
    }
    T.ok(`${id}: ${clicked} buttons clicked, none threw`, pd.errors.length === e0, pd.errors.slice(e0).join(' | ').slice(0, 200));

    // garbage input never gives a stack trace: one plain sentence + code
    if (await pd.ev(`Boolean(document.querySelector('[data-tx="a"]'))`)) {
      for (const bad of ['\u0000{[(<<<"\'\\', '€€€ 💥 \ud800 ###', '9'.repeat(400)]) {
        await pd.ev(`(() => { const e = document.querySelector('[data-tx="a"]'); e.value = ${JSON.stringify(bad)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        await pd.sleep(2500 > 0 && id === 'find-replace' ? 400 : 330);
        const s = await pd.ev(`(() => { const s = document.querySelector('.sx-status--err'); return s && !s.hidden ? s.innerText : ''; })()`);
        if (s) T.ok(`${id}: an error is one short sentence plus a code, no stack trace`, /E-[A-Z0-9]+(-[A-Z0-9]+)+/.test(s) && s.split('\n').length <= 3 && !/\bat \w+.*:\d+|TypeError|ReferenceError|undefined|NaN|\[object/.test(s), JSON.stringify(s).slice(0, 220));
      }
      T.ok(`${id}: garbage input threw nothing`, pd.errors.length === e0, pd.errors.slice(e0).join(' | ').slice(0, 200));
    }
  }

  /* 390 px: overflow, touch targets; light and dark */
  for (const theme of ['light', 'dark']) {
    const pm = await T.b.page({ width: 390, height: 844, mobile: true, theme });
    for (const id of ALL_IDS) {
      const e0 = pm.errors.length;
      await openTool(pm, T.base, id);
      // give every tool some content so the output views exist too
      await pm.ev(`(() => { const b = [...document.querySelectorAll('main button, .sx-wb button')].find((x) => x.textContent.trim() === 'Try a sample'); if (b) b.click(); })()`);
      await pm.sleep(700);
      const o = await pm.overflow();
      T.ok(`${id} @390 ${theme}: no horizontal overflow`, o.sw <= o.vw + 1 && o.bad.length === 0, JSON.stringify(o).slice(0, 240));
      T.ok(`${id} @390 ${theme}: no console errors`, pm.errors.length === e0, pm.errors.slice(e0).join(' | ').slice(0, 200));
      if (theme === 'light') {
        const small = await pm.ev(`[...document.querySelectorAll('.sx-sec button, .sx-sec select, .sx-sec input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=file]), .sx-sec textarea, .sx-wb .sx-act, .sx-sec .sx-seg button, .sx-sec .tx-chip')].filter((e) => e.offsetParent && !e.closest('[hidden]')).map((e) => ({ t: e.tagName + '.' + (e.className || '').toString().split(' ')[0], l: (e.getAttribute('aria-label') || e.textContent || e.name || '').trim().slice(0, 24), h: Math.round(e.getBoundingClientRect().height), w: Math.round(e.getBoundingClientRect().width) })).filter((x) => x.h < 40 && !/range/.test(x.t))`);
        T.ok(`${id} @390: touch targets are at least 40 px tall`, small.length === 0, JSON.stringify(small.slice(0, 5)));
      }
    }
  }
}
