// A test Chrome's downloads must never land in the user's ~/Downloads. Headless Chrome saves
// there by default, and the suites press Download buttons, so each profile is seeded with a
// download folder inside itself; it goes away with the temp profile.
import fs from 'node:fs';
import path from 'node:path';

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
  return dir;
}
