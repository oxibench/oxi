// Quick look: mount the audio editor, open fixtures, take screenshots.
//   PORT=8105 node site/scripts/dev/audio-editor-smoke.mjs <fixtureDir> <outDir> [width] [theme]
import { launch, sleep } from './audio-editor-lib.mjs';
import path from 'node:path';
import fs from 'node:fs';
const [, , fix, out, W = '1440', theme = 'dark'] = process.argv;
fs.mkdirSync(out, { recursive: true });
const w = Number(W);
const b = await launch({ width: w, height: w < 600 ? 844 : 900, mobile: w < 600, scheme: theme });
try {
  await b.goto(`http://localhost:${process.env.PORT || 8105}/?mode=simple`, 1500);
  await b.setTheme(theme);
  await b.mountEditor();
  await b.shot(path.join(out, `empty-${theme}-${w}.png`));
  await b.setFiles([path.join(fix, 'a.wav'), path.join(fix, 'b.mp3')]);
  await b.waitFor('window.__edMount.oxiAudio.state.tracks.length === 2', 20000, 'two tracks');
  await sleep(600);
  console.log(JSON.stringify(await b.state(), null, 1).slice(0, 1500));
  await b.shot(path.join(out, `two-${theme}-${w}.png`));
  console.log('errors', b.errors);
} finally { await b.close(); }
process.exit(0);
