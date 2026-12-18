// Quick look: mount the audio editor, open fixtures, take screenshots.
//   PORT=8105 node site/scripts/dev/audio-editor-smoke.mjs [fixtureDir|-] [outDir|-] [width] [theme]
// '-' or nothing: make the fixtures / the screenshot folder in the OS temp folder (removed at exit).
// Exit code 1 if the editor does not open both files, or logs an error.
import { launch, sleep } from './audio-editor-lib.mjs';
import { fixtureDir, workDir } from './editors-fixtures.mjs';
import path from 'node:path';
const [, , fixArg, outArg, W = '1440', theme = 'dark'] = process.argv;
const fix = fixtureDir(fixArg === '-' ? null : fixArg, 'audio-smoke', ['a.wav', 'b.mp3']);
const out = workDir(outArg === '-' ? null : outArg, 'audio-smoke');
const w = Number(W);
let fails = 0;
const check = (ok, what, extra = '') => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${extra ? '  ' + extra : ''}`); };
const b = await launch({ width: w, height: w < 600 ? 844 : 900, mobile: w < 600, scheme: theme });
try {
  await b.goto(`http://localhost:${process.env.PORT || 8105}/?mode=simple`, 1500);
  await b.setTheme(theme);
  await b.mountEditor();
  await b.shot(path.join(out, `empty-${theme}-${w}.png`));
  check(await b.ev('!!document.querySelector(".ed-audio-empty") && !document.querySelector(".ed-audio-empty").hidden'), 'the empty editor shows its drop zone');
  await b.setFiles([path.join(fix, 'a.wav'), path.join(fix, 'b.mp3')]);
  await b.waitFor('window.__edMount.oxiAudio.state.tracks.length === 2', 20000, 'two tracks');
  await sleep(600);
  const st = await b.state();
  check(st.tracks.length === 2 && st.tracks.every((t) => t.clips.length === 1), 'a.wav and b.mp3 open on two tracks');
  await b.shot(path.join(out, `two-${theme}-${w}.png`));
  check(b.errors.length === 0, 'no console errors', b.errors.join(' | '));
} catch (e) {
  fails++;
  console.log('FAIL  script error:', e.stack || e);
} finally { await b.close(); }
console.log(`\n${fails ? 'FAILED' : 'passed'}`);
process.exit(fails ? 1 : 0);
