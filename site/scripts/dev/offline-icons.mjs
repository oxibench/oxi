#!/usr/bin/env node
// Writes the app icons (site/icons/*.png) from the brand mark with headless Chrome, so every size is the same drawing:
//   node site/scripts/dev/offline-icons.mjs
// any (48..512), maskable (192, 512: the mark sits inside the 80% safe circle), monochrome (512, for themed icons),
// apple-touch-icon (180) and a 32 px favicon fallback. The existing icon-192.png / icon-512.png stay as they are.
import fs from 'node:fs';
import path from 'node:path';
import { launchChrome, siteDir } from './perf-lib.mjs';

const out = path.join(siteDir, 'icons');
fs.mkdirSync(out, { recursive: true });

// The mark from favicon.svg (16 x 16 units), drawn at 60% of the icon, centred. Same look as icon-512.png.
const O = 'M5.5 1H10.5L13 3.5V8.5L10.5 11H5.5L3 8.5V3.5ZM6.33 3L5 4.33V7.67L6.33 9H9.67L11 7.67V4.33L9.67 3Z';
const BAR = 'M3 13H13V15H3Z';
const page = (size, { bg, ring, bar, scale = 0.6 }) => {
  const span = 16 / scale;
  const off = -(span - 16) / 2;
  return `<!doctype html><meta charset=utf-8><style>html,body{margin:0;background:${bg || 'transparent'}}svg{display:block}</style>
<svg width="${size}" height="${size}" viewBox="${off} ${off} ${span} ${span}" xmlns="http://www.w3.org/2000/svg">
<path fill-rule="evenodd" fill="${ring}" d="${O}"/><path fill="${bar}" d="${BAR}"/></svg>`;
};

const DARK = '#0b0c0f';
const jobs = [];
for (const s of [48, 72, 96, 128, 144, 152, 167, 192, 256, 384, 512]) jobs.push({ file: `icon-${s}.png`, size: s, html: page(s, { bg: DARK, ring: '#f2f3f5', bar: '#f27842' }) });
for (const s of [192, 512]) jobs.push({ file: `maskable-${s}.png`, size: s, html: page(s, { bg: DARK, ring: '#f2f3f5', bar: '#f27842', scale: 0.5 }) });
jobs.push({ file: 'monochrome-512.png', size: 512, transparent: true, html: page(512, { ring: '#000', bar: '#000', scale: 0.62 }) });
jobs.push({ file: 'apple-touch-icon.png', size: 180, html: page(180, { bg: DARK, ring: '#f2f3f5', bar: '#f27842' }) });
jobs.push({ file: 'icon-32.png', size: 32, html: page(32, { bg: DARK, ring: '#f2f3f5', bar: '#f27842', scale: 0.8 }) });

const b = await launchChrome();
try {
  for (const j of jobs) {
    const p = await b.newPage({ width: j.size, height: j.size, metrics: false });
    if (j.transparent) await b.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } }, p.sessionId);
    await b.send('Page.navigate', { url: `data:text/html;charset=utf-8,${encodeURIComponent(j.html)}` }, p.sessionId);
    await p.sleep(250);
    const shot = await b.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: j.size, height: j.size, scale: 1 } }, p.sessionId);
    fs.writeFileSync(path.join(out, j.file), Buffer.from(shot.data, 'base64'));
    await p.close();
  }
} finally {
  await b.close();
}
console.log(`wrote ${jobs.length} icons to ${path.relative(process.cwd(), out)}`);
