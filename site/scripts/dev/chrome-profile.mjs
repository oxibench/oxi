// A test Chrome's downloads must never land in the user's ~/Downloads. Headless Chrome saves
// there by default, and the suites press Download buttons, so each profile is seeded with a
// download folder inside itself; it goes away with the temp profile.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Throwaway profiles (oxi-* in the temp folder) are removed when the test process exits;
// several launchers never removed theirs, and each run left ~100 MB behind.
const temp = new Set();
process.once('exit', () => { for (const d of temp) try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* still in use */ } });

/** Point `dir`'s downloads at `dir/downloads` (unless the caller passes its own folder). Returns `dir`. */
export function seedProfile(dir, downloads = path.join(dir, 'downloads')) {
  fs.mkdirSync(path.join(dir, 'Default'), { recursive: true });
  fs.mkdirSync(downloads, { recursive: true });
  const prefs = path.join(dir, 'Default', 'Preferences');
  let cur = {};
  try { cur = JSON.parse(fs.readFileSync(prefs, 'utf8')); } catch { /* new profile */ }
  cur.download = { ...(cur.download || {}), default_directory: downloads, prompt_for_download: false, directory_upgrade: true };
  cur.savefile = { ...(cur.savefile || {}), default_directory: downloads };
  fs.writeFileSync(prefs, JSON.stringify(cur));
  if (path.dirname(path.resolve(dir)) === path.resolve(os.tmpdir()) && path.basename(dir).startsWith('oxi-')) temp.add(dir);
  return dir;
}

/** Say yes to "Leave site?" when a test reloads or leaves an editor with unexported changes. */
export function acceptDialogs(ws) {
  let id = 1e9; // far from the ids the test's own calls use
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.method === 'Page.javascriptDialogOpening' && m.params.type === 'beforeunload') ws.send(JSON.stringify({ id: ++id, method: 'Page.handleJavaScriptDialog', params: { accept: true }, sessionId: m.sessionId }));
  });
}
