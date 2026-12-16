// Design tools: colours (parsing, conversion, contrast, harmony, shades), CSS generators, clamp, px/rem, SVG optimiser.
import { openTool, feed, out, note, q, val, count, has, seg, opt, status, click, clickText, setValue, legacyPanels, rowsMap, cells, downloaded, wait } from './tools-text-lib.mjs';

/* independent WCAG maths for the checks */
const lin = (v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const hex = (h) => { h = h.replace('#', ''); if (h.length === 3) h = [...h].map((c) => c + c).join(''); return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); };
const near = (a, b, tol = 2) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
const hueOf = ([r, g, b]) => { r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; if (!d) return 0; const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return (h * 60 + 360) % 360; };

export async function design(T) {
  const p = await T.b.page({ width: 1440, height: 900, theme: 'light' });
  const setColor = async (key, v) => { await setValue(p, `[data-opt="${key}"]`, v); await p.sleep(250); };

  /* color-picker */
  await openTool(p, T.base, 'color-picker');
  await setColor('color', '#1a73e8');
  let r = await rowsMap(p);
  T.ok('color-picker: #1a73e8 → rgb(26, 115, 232), hsl(214, 82%, 51%)', r.HEX === '#1a73e8' && r.RGB === 'rgb(26, 115, 232)' && r.HSL === 'hsl(214, 82%, 51%)', JSON.stringify(r));
  T.ok('color-picker: CMYK and OKLCH are shown', /^cmyk\(/.test(r.CMYK) && /^oklch\(0\.\d+ 0\.\d+ \d+/.test(r.OKLCH) && /^oklab\(/.test(r.OKLab) && /^hwb\(/.test(r.HWB), JSON.stringify(r));
  await setColor('color', 'rgb(255 0 0)'); r = await rowsMap(p);
  T.ok('color-picker: rgb(255 0 0) → #ff0000, hsl(0, 100%, 50%), cmyk(0%, 100%, 100%, 0%)', r.HEX === '#ff0000' && r.HSL === 'hsl(0, 100%, 50%)' && r.CMYK === 'cmyk(0%, 100%, 100%, 0%)', JSON.stringify(r));
  T.ok('color-picker: red in OKLCH is about oklch(0.628 0.258 29.2)', /^oklch\(0\.628 0\.258 29\.[0-9]\)$/.test(r.OKLCH), r.OKLCH);
  for (const [input, want] of [['hsl(120 100% 50%)', '#00ff00'], ['hsl(240, 100%, 50%)', '#0000ff'], ['hwb(0 0% 0%)', '#ff0000'], ['hwb(0 100% 0%)', '#ffffff'], ['rebeccapurple', '#663399'], ['#0f0', '#00ff00'], ['RGB(0, 128, 255)', '#0080ff'], ['rgb(100% 0% 0%)', '#ff0000'], ['hsl(0.5turn 100% 50%)', '#00ffff'], ['oklch(1 0 0)', '#ffffff'], ['oklab(0 0 0)', '#000000'], ['oklch(62.8% 0.2577 29.23)', '#ff0000'], ['transparent', '#00000000'], ['  #ABCDEF  ', '#abcdef']]) {
    await setColor('color', input); r = await rowsMap(p);
    const got = r.HEX || '';
    const ok = got === want || (want.length === 7 && got.length === 7 && near(hex(got), hex(want), 2));
    T.ok(`color-picker: ${input} → ${want}`, ok, `${got} ${await status(p)}`);
  }
  await setColor('color', '#f008'); r = await rowsMap(p);
  T.ok('color-picker: 4-digit hex has alpha: #ff0000 at 53%', r.HEX === '#ff000088' && /rgba\(255, 0, 0, 0\.533\)/.test(r.RGB), JSON.stringify(r));
  await setColor('color', 'rgb(10 20 30 / 50%)'); r = await rowsMap(p);
  T.ok('color-picker: slash alpha', /0\.5/.test(r.RGB) && r.HEX === '#0a141e80', JSON.stringify(r));
  await setColor('color', 'banana'); 
  T.ok('color-picker: not a colour → E-COLOR-PARSE with examples', /E-COLOR-PARSE/.test(await status(p)) && /oklch/.test(await status(p)), await status(p));
  // every format the tool prints can be read back by the tool
  const probe = ['#1a73e8', '#c0ffee', '#808080', '#fedcba'];
  let rt = true, why = '';
  for (const c of probe) {
    await setColor('color', c); const base = await rowsMap(p);
    for (const k of ['RGB', 'HSL', 'HWB', 'OKLCH', 'OKLab']) {
      await setColor('color', base[k]); const back = (await rowsMap(p)).HEX;
      if (!near(hex(back), hex(base.HEX), 2)) { rt = false; why += `${c} via ${k} (${base[k]}) → ${back}; `; }
    }
  }
  T.ok('color-picker: HEX → RGB/HSL/HWB/OKLCH/OKLab → HEX round trips within ±2', rt, why);
  T.ok('color-picker: big swatch matches', (await p.ev(`getComputedStyle(document.querySelector('[data-tx="big-swatch"]')).backgroundColor`)) === 'rgb(254, 220, 186)');

  /* contrast-check */
  await openTool(p, T.base, 'contrast-check');
  await setColor('fg', '#000000'); await setColor('bg', '#ffffff');
  T.ok('contrast-check: black on white is 21:1', (await q(p, '[data-tx="ratio"]')) === '21.00:1', await q(p, '[data-tx="ratio"]'));
  T.ok('contrast-check: all five checks pass', (await count(p, '[data-ok="true"]')) === 5 && (await count(p, '[data-ok="false"]')) === 0);
  await setColor('fg', '#767676');
  T.ok('contrast-check: #767676 on white is 4.54:1 and passes AA but not AAA', (await q(p, '[data-tx="ratio"]')) === '4.54:1' && (await p.ev(`[...document.querySelectorAll('[data-ok]')].map((e) => e.dataset.ok).join()`)) === 'true,false,true,true,true', await p.ev(`[...document.querySelectorAll('[data-ok]')].map((e) => e.dataset.ok).join()`));
  await setColor('fg', '#777777');
  T.ok('contrast-check: #777 on white is 4.48:1 and fails AA', (await q(p, '[data-tx="ratio"]')) === '4.48:1' && (await p.ev(`document.querySelector('[data-ok]').dataset.ok`)) === 'false', await q(p, '[data-tx="ratio"]'));
  const sug = /#[0-9a-f]{6}/.exec(await q(p, '[data-tx="suggest"]'))?.[0];
  T.ok('contrast-check: suggests an accessible colour that really passes 4.5:1', sug && ratio(hex(sug), [255, 255, 255]) >= 4.5 && ratio(hex(sug), [255, 255, 255]) < 5.2, sug);
  await clickText(p, 'Use it', '[data-tx="suggest"]'); await p.sleep(300);
  T.ok('contrast-check: "Use it" applies the suggestion and the warning goes away', (await val(p, '[data-opt="fg"]')) === sug && !(await has(p, '[data-tx="suggest"]')) && (await p.ev(`document.querySelector('[data-ok]').dataset.ok`)) === 'true');
  await setColor('fg', '#ffffff'); await setColor('bg', '#000000');
  T.ok('contrast-check: white on black is 21:1', (await q(p, '[data-tx="ratio"]')) === '21.00:1');
  await clickText(p, 'Swap colours', 'body'); await p.sleep(300);
  T.ok('contrast-check: Swap exchanges the two colours', (await val(p, '[data-opt="fg"]')) === '#000000' && (await val(p, '[data-opt="bg"]')) === '#ffffff');
  for (const [f, b] of [['#ff0000', '#00ff00'], ['#336699', '#ffcc00'], ['#e3e3e3', '#ffffff'], ['rgb(20 30 40)', 'hsl(200 50% 90%)']]) {
    await setColor('fg', f); await setColor('bg', b);
    const want = ratio(near(hex('#000000'), [0, 0, 0]) && f.startsWith('#') ? hex(f) : [20, 30, 40], b.startsWith('#') ? hex(b) : [217, 234, 242]);
    const got = parseFloat(await q(p, '[data-tx="ratio"]'));
    T.ok(`contrast-check: ${f} on ${b} = ${want.toFixed(2)}`, Math.abs(got - Math.floor(want * 100) / 100) <= 0.011, `${got} vs ${want}`);
  }
  await setColor('fg', 'rgb(0 0 0 / 50%)'); await setColor('bg', '#ffffff');
  T.ok('contrast-check: translucent text is blended over the background (50% black on white = 3.98)', Math.abs(parseFloat(await q(p, '[data-tx="ratio"]')) - ratio([127.5, 127.5, 127.5], [255, 255, 255])) < 0.03, await q(p, '[data-tx="ratio"]'));
  await setColor('fg', 'nope');
  T.ok('contrast-check: unreadable colour names which one', /E-COLOR-PARSE/.test(await status(p)) && /text/.test(await status(p)), await status(p));

  /* color-harmony */
  await openTool(p, T.base, 'color-harmony');
  await setColor('base', '#1a73e8');
  const swatches = async () => p.ev(`[...document.querySelectorAll('.tx-swb__v')].map((e) => e.textContent)`);
  let sw = await swatches();
  const hues = sw.map((h) => hueOf(hex(h)));
  const d = (a, b) => ((b - a + 540) % 360) - 180;
  T.ok('color-harmony: triadic = base, +120°, +240°', sw.length === 3 && sw[0] === '#1a73e8' && Math.abs(Math.abs(d(hues[0], hues[1])) - 120) < 3 && Math.abs(Math.abs(d(hues[0], hues[2])) - 120) < 3, JSON.stringify([sw, hues]));
  await opt(p, 'scheme', 'complementary'); await p.sleep(250); sw = await swatches();
  T.ok('color-harmony: complementary = base and its opposite (180°)', sw.length === 2 && Math.abs(Math.abs(d(hueOf(hex(sw[0])), hueOf(hex(sw[1])))) - 180) < 3, JSON.stringify(sw));
  await opt(p, 'scheme', 'square'); await p.sleep(250);
  T.ok('color-harmony: square has 4 colours', (await swatches()).length === 4);
  await opt(p, 'scheme', 'mono'); await p.sleep(250); sw = await swatches();
  T.ok('color-harmony: monochrome keeps one hue and runs dark → light', sw.length === 5 && sw.every((h) => Math.abs(d(hueOf(hex(h)), hueOf(hex('#1a73e8')))) < 6) && lum(hex(sw[0])) < lum(hex(sw[4])), JSON.stringify(sw));
  await opt(p, 'kind', 'css'); await p.sleep(250);
  T.ok('color-harmony: CSS variables export', /^:root \{\n  --brand-1: #[0-9a-f]{6};/.test(await out(p)), await out(p));
  await opt(p, 'kind', 'json'); await opt(p, 'name', 'Ocean Blue'); await p.sleep(250);
  T.ok('color-harmony: JSON export parses and the name is slugged', Object.keys(JSON.parse(await out(p)))[0] === 'ocean-blue' && Object.keys(JSON.parse(await out(p))['ocean-blue']).length === 5, await out(p));
  await opt(p, 'kind', 'tailwind'); await opt(p, 'fmt', 'hsl'); await p.sleep(250);
  T.ok('color-harmony: Tailwind export in HSL', /oceanBlue: \{\n  "?1"?: 'hsl\(/.test(await out(p)) || /oceanBlue: \{\n  1: 'hsl\(/.test(await out(p)), await out(p));
  await opt(p, 'kind', 'scss'); await opt(p, 'fmt', 'oklch'); await p.sleep(250);
  T.ok('color-harmony: SCSS export in OKLCH', /^\$ocean-blue-1: oklch\(/.test(await out(p)), await out(p));

  /* color-shades */
  await openTool(p, T.base, 'color-shades');
  await setColor('base', '#1a73e8');
  sw = await swatches();
  T.ok('color-shades: 11 steps 50…950', sw.length === 11 && (await p.ev(`[...document.querySelectorAll('.tx-swb__n')].map((e) => e.textContent).join()`)) === '50,100,200,300,400,500,600,700,800,900,950', JSON.stringify(sw));
  T.ok('color-shades: your exact colour is one of the steps', sw.includes('#1a73e8'), JSON.stringify(sw));
  T.ok('color-shades: lightness only goes down from 50 to 950', sw.every((h, i) => i === 0 || lum(hex(h)) < lum(hex(sw[i - 1]))), JSON.stringify(sw));
  T.ok('color-shades: every step keeps the blue hue (±12°)', sw.every((h) => Math.abs(d(hueOf(hex(h)), hueOf(hex('#1a73e8')))) < 12), JSON.stringify(sw.map((h) => Math.round(hueOf(hex(h))))));
  await opt(p, 'kind', 'json'); await p.sleep(250);
  T.ok('color-shades: JSON export has 11 keys', Object.keys(JSON.parse(await out(p)).brand).length === 11);
  await setColor('base', '#000000'); sw = await swatches();
  T.ok('color-shades: black does not crash and stays grey', sw.length === 11 && sw.every((h) => /^#([0-9a-f]{2})\1\1$/.test(h) || near(hex(h), hex(h).map(() => hex(h)[0]), 6)), JSON.stringify(sw));
  await setColor('base', 'x');
  T.ok('color-shades: bad colour → error', /E-COLOR-PARSE/.test(await status(p)));

  /* css-gradient */
  await openTool(p, T.base, 'css-gradient');
  T.ok('css-gradient: default CSS has a fallback colour and a linear-gradient', (await out(p)) === 'background: #ff5f6d;\nbackground: linear-gradient(135deg, #ff5f6d 0.0%, #ffc371 100.0%);\n'.replace(/\.0%/g, '%') || /^background: #ff5f6d;\nbackground: linear-gradient\(135deg, #ff5f6d 0%, #ffc371 100%\);/.test(await out(p)), await out(p));
  T.ok('css-gradient: preview uses it', /linear-gradient/.test(await p.ev(`getComputedStyle(document.querySelector('[data-tx="preview"]')).backgroundImage`)));
  await seg(p, 'Type', 'radial'); await p.sleep(250);
  T.ok('css-gradient: radial', /radial-gradient\(circle at center, #ff5f6d 0%, #ffc371 100%\)/.test(await out(p)), await out(p));
  await seg(p, 'Type', 'conic'); await opt(p, 'angle', 90); await p.sleep(250);
  T.ok('css-gradient: conic starts at the angle', /conic-gradient\(from 90deg at center,/.test(await out(p)), await out(p));
  await seg(p, 'Type', 'linear'); await opt(p, 'angle', 45); await p.sleep(250);
  T.ok('css-gradient: linear angle 45', /linear-gradient\(45deg,/.test(await out(p)));
  await clickText(p, 'Add colour stop', 'body'); await p.sleep(250);
  T.ok('css-gradient: a third stop is added at 50%', (await count(p, '.tx-stop2')) === 3 && /#ff5f6d 0%, #6a11cb 50%, #ffc371 100%/.test(await out(p)), await out(p));
  await p.ev(`(() => { const rows = document.querySelectorAll('.tx-stop2'); const pos = rows[2].querySelector('input[type=number]'); pos.value = '25'; pos.dispatchEvent(new Event('input', { bubbles: true })); })()`); await p.sleep(250);
  T.ok('css-gradient: stops are sorted by position in the CSS', /#ff5f6d 0%, #6a11cb 25%, #ffc371 100%/.test(await out(p)), await out(p));
  await p.ev(`(() => { const rows = document.querySelectorAll('.tx-stop2'); const pos = rows[2].querySelector('input[type=number]'); pos.value = '150'; pos.dispatchEvent(new Event('input', { bubbles: true })); })()`); await p.sleep(250);
  T.ok('css-gradient: a position over 100 → error', /E-GRADIENT/.test(await status(p)), await status(p));
  await p.ev(`document.querySelectorAll('.tx-stop2')[2].querySelector('button').click()`); await p.sleep(250);
  T.ok('css-gradient: Remove drops the stop and clears the error', (await count(p, '.tx-stop2')) === 2 && !(await status(p)), await status(p));
  T.ok('css-gradient: cannot go below two stops (Remove is disabled)', await p.ev(`document.querySelector('.tx-stop2 button').disabled`));
  await clickText(p, 'Ocean', 'body'); await p.sleep(250);
  T.ok('css-gradient: preset Ocean', /#2193b0 0%, #6dd5ed 100%/.test(await out(p)), await out(p));

  /* box-shadow */
  await openTool(p, T.base, 'box-shadow');
  T.ok('box-shadow: default 0 8px 24px rgba(0,0,0,.2)', (await out(p)) === 'box-shadow: 0px 8px 24px 0px rgba(0, 0, 0, 0.2);\n', await out(p));
  await opt(p, 'x', 10); await opt(p, 'y', -4); await opt(p, 'blur', 0); await opt(p, 'spread', 5); await opt(p, 'opacity', 50); await opt(p, 'inset', true); await p.sleep(300);
  T.ok('box-shadow: offsets, spread, opacity and inset', (await out(p)) === 'box-shadow: inset 10px -4px 0px 5px rgba(0, 0, 0, 0.5);\n', await out(p));
  T.ok('box-shadow: the preview box really has that shadow', /inset/.test(await p.ev(`getComputedStyle(document.querySelector('[data-tx="box"]')).boxShadow`)) && /10px -4px 0px 5px/.test(await p.ev(`getComputedStyle(document.querySelector('[data-tx="box"]')).boxShadow`)));
  await opt(p, 'inset', false); await opt(p, 'smooth', true); await setColor('color', '#ff0000'); await p.sleep(300);
  T.ok('box-shadow: smooth mode writes 5 layers', (await out(p)).split('\n').filter((l) => /rgba\(255, 0, 0/.test(l)).length === 5, await out(p));
  await setColor('color', 'zzz');
  T.ok('box-shadow: bad colour → error', /E-COLOR-PARSE/.test(await status(p)));

  /* glassmorphism */
  await openTool(p, T.base, 'glassmorphism');
  let g = await out(p);
  T.ok('glassmorphism: default CSS with backdrop-filter and the -webkit- line', /background: rgba\(255, 255, 255, 0\.25\);/.test(g) && /backdrop-filter: blur\(12px\) saturate\(180%\);/.test(g) && /-webkit-backdrop-filter: blur\(12px\) saturate\(180%\);/.test(g) && /border: 1px solid rgba\(255, 255, 255, 0\.3\);/.test(g) && /border-radius: 16px;/.test(g), g);
  await opt(p, 'blur', 30); await opt(p, 'alpha', 10); await opt(p, 'shadow', false); await setColor('tint', '#00aaff'); await p.sleep(300); g = await out(p);
  T.ok('glassmorphism: blur 30, 10% tint of #00aaff, no shadow', /blur\(30px\)/.test(g) && /rgba\(0, 170, 255, 0\.1\)/.test(g) && !/box-shadow/.test(g), g);
  T.ok('glassmorphism: preview applies backdrop-filter', /blur\(30px\)/.test(await p.ev(`getComputedStyle(document.querySelector('[data-tx="glass"]')).backdropFilter`)));

  /* css-clamp */
  await openTool(p, T.base, 'css-clamp');
  T.ok('css-clamp: 18→32px over 375→1440 is clamp(1.125rem, 0.8169rem + 1.3146vw, 2rem)', (await out(p)) === 'font-size: clamp(1.125rem, 0.8169rem + 1.3146vw, 2rem);\n', await out(p));
  // verify the formula against the definition at both ends and the middle
  const slope = (32 - 18) / (1440 - 375), inter = 18 - slope * 375;
  T.ok('css-clamp: the numbers reproduce 18px at 375 and 32px at 1440 (independent maths)', Math.abs((0.8169 * 16 + 1.3146 * 3.75) - 18) < 0.01 && Math.abs((0.8169 * 16 + 1.3146 * 14.4) - 32) < 0.01 && Math.abs(inter / 16 - 0.8169) < 0.0001);
  await opt(p, 'vw', 375); await p.sleep(250);
  T.ok('css-clamp: preview at 375px is 18px', /At 375px wide: 18px/.test(await q(p, '[data-tx="at"]')) && (await p.ev(`document.querySelector('.tx-clampbox__t').style.fontSize`)) === '18px', await q(p, '[data-tx="at"]'));
  await opt(p, 'vw', 1920); await p.sleep(250);
  T.ok('css-clamp: preview past the maximum width stays 32px', /32px/.test(await q(p, '[data-tx="at"]')), await q(p, '[data-tx="at"]'));
  await seg(p, 'Unit', 'rem'); await opt(p, 'min', 1); await opt(p, 'max', 2.5); await opt(p, 'vmin', 320); await opt(p, 'vmax', 1280); await p.sleep(300);
  T.ok('css-clamp: sizes typed in rem (1→2.5 over 320→1280)', (await out(p)) === 'font-size: clamp(1rem, 0.5rem + 2.5vw, 2.5rem);\n', await out(p));
  await seg(p, 'Unit', 'px'); await opt(p, 'min', 32); await opt(p, 'max', 18); await opt(p, 'vmin', 375); await opt(p, 'vmax', 1440); await p.sleep(300);
  T.ok('css-clamp: shrinking sizes use a minus sign and the smaller value first', /^font-size: clamp\(1\.125rem, 2\.3081rem - 1\.3146vw, 2rem\);/.test(await out(p)), await out(p));
  await opt(p, 'vmax', 300); await p.sleep(250);
  T.ok('css-clamp: max width below min width → error', /E-CLAMP/.test(await status(p)), await status(p));
  await opt(p, 'vmax', 1440); await opt(p, 'root', 20); await opt(p, 'min', 20); await opt(p, 'max', 40); await p.sleep(250);
  T.ok('css-clamp: root font size changes the rem values (20px root)', /^font-size: clamp\(1rem, /.test(await out(p)) && /, 2rem\);/.test(await out(p)), await out(p));

  /* px-rem */
  await openTool(p, T.base, 'px-rem');
  r = await rowsMap(p);
  T.ok('px-rem: 24px = 1.5rem = 18pt', r.px === '24px' && r.rem === '1.5rem' && r.pt === '18pt', JSON.stringify(r));
  await seg(p, 'From', 'rem'); await opt(p, 'value', 2); await p.sleep(250); r = await rowsMap(p);
  T.ok('px-rem: 2rem = 32px', r.px === '32px', JSON.stringify(r));
  await opt(p, 'root', 20); await p.sleep(250); r = await rowsMap(p);
  T.ok('px-rem: 2rem at a 20px root = 40px', r.px === '40px', JSON.stringify(r));
  await seg(p, 'From', 'pt'); await opt(p, 'value', 12); await opt(p, 'root', 16); await p.sleep(250); r = await rowsMap(p);
  T.ok('px-rem: 12pt = 16px = 1rem', r.px === '16px' && r.rem === '1rem', JSON.stringify(r));
  const tb = await cells(p);
  T.ok('px-rem: reference table has 16px = 1rem = 12pt', tb.some((row) => row[0] === '16px' && row[1] === '1rem' && row[2] === '12pt'), JSON.stringify(tb.slice(0, 5)));
  await opt(p, 'value', ''); await p.sleep(250);
  T.ok('px-rem: an empty value is an error with a code', /E-PXREM/.test(await status(p)), await status(p));

  /* svg-optimize */
  await openTool(p, T.base, 'svg-optimize');
  const svg = '<?xml version="1.0" encoding="UTF-8"?>\n<!-- Created with an editor -->\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" width="48.000000" height="48.000000" viewBox="0 0 48.000000 48.000000">\n  <metadata>editor data</metadata>\n  <title>Dot</title>\n  <defs><linearGradient id="g1"><stop offset="0" stop-color="#f00"/><stop offset="1" stop-color="#00f"/></linearGradient></defs>\n  <g id="layer1" inkscape:label="Layer 1">\n    <circle id="dot" cx="24.0000001" cy="24.123456" r="20.000" fill="url(#g1)"/>\n    <path id="unused" d="M 14.000000 24.500000 L 22.000000 32.250000 L 34.0000 16.000" fill="none" stroke="#fff" stroke-width="4.000"/>\n  </g>\n  <g></g>\n</svg>';
  await feed(p, svg);
  let o = await out(p);
  T.ok('svg-optimize: smaller, comments / metadata / editor attributes gone', o.length < svg.length * 0.7 && !/<!--|metadata|inkscape|<\?xml|layer1|Layer 1/.test(o), o);
  T.ok('svg-optimize: numbers rounded to 2 places', /cx="24"/.test(o) && /cy="24\.12"/.test(o) && /d="M 14\.?0* 24\.5|d="M14 24\.5/.test(o) || /24\.5/.test(o) && !/24\.500000/.test(o), o);
  T.ok('svg-optimize: ids that are used stay, unused ids are removed', /id="g1"/.test(o) && /url\(#g1\)/.test(o) && !/id="dot"/.test(o) && !/id="unused"/.test(o), o);
  T.ok('svg-optimize: still valid SVG that renders', await p.ev(`(() => { const d = new DOMParser().parseFromString(document.querySelector('[data-tx="out"]').value, 'image/svg+xml'); return !d.querySelector('parsererror') && d.documentElement.localName === 'svg' && d.querySelectorAll('circle, path').length === 2; })()`));
  await wait(p, `[...document.querySelectorAll('[data-tx="svg-after"]')].every((i) => i.complete && i.naturalWidth > 0)`, 3000);
  T.ok('svg-optimize: both previews load and are the same size', await p.ev(`(() => { const a = document.querySelector('[data-tx="svg-before"]'), b = document.querySelector('[data-tx="svg-after"]'); return a && b && a.naturalWidth === 48 && b.naturalWidth === 48; })()`));
  T.ok('svg-optimize: the size summary shows a saving', /−\d+%/.test(await note(p)), await note(p));
  await opt(p, 'prec', 0); await p.sleep(300);
  T.ok('svg-optimize: 0 decimal places', /cy="24"/.test(await out(p)), await out(p));
  await opt(p, 'prec', 2); await opt(p, 'title', true); await p.sleep(300);
  T.ok('svg-optimize: remove <title> option', !/<title>/.test(await out(p)));
  await feed(p, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="window.__s=1"><script>window.__s2=1</script><foreignObject><div>x</div></foreignObject><a href="javascript:alert(1)"><rect width="5" height="5" onclick="alert(1)"/></a></svg>');
  o = await out(p);
  T.ok('svg-optimize: scripts, handlers, javascript: links and foreignObject are stripped', !/script|onload|onclick|javascript:|foreignObject/i.test(o) && /<rect/.test(o), o);
  T.ok('svg-optimize: a warning says what was removed, and nothing ran', /unsafe/.test(await status(p)) && !(await p.ev('window.__s || window.__s2 || 0')), await status(p));
  await feed(p, '<svg><path d="M0 0 L10 10"');
  T.ok('svg-optimize: broken XML → E-SVG-PARSE', /E-SVG-PARSE/.test(await status(p)), await status(p));
  await feed(p, '<html><body>not svg</body></html>');
  T.ok('svg-optimize: well-formed but not SVG → E-SVG-PARSE', /E-SVG-PARSE/.test(await status(p)), await status(p));
  await feed(p, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z"/></svg>');
  T.ok('svg-optimize: arc paths (compressed flags) are not mangled', /d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z"/.test(await out(p)), await out(p));

  for (const id of ['color-picker', 'contrast-check', 'color-harmony', 'color-shades', 'css-gradient', 'box-shadow', 'glassmorphism', 'css-clamp', 'px-rem', 'svg-optimize']) { await openTool(p, T.base, id); T.ok(`${id}: no legacy panels`, (await legacyPanels(p)) === 0); }
}
