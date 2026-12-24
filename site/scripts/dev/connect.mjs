// connect.js: the feedback form, the anonymous counts, the download buttons and the privacy page, with real clicks and keys.
// The server's answers are pretended in the page (server/test.mjs tests the server itself).
//   node site/scripts/dev/connect.mjs   (server on BASE, default http://localhost:8101/; SHOTS=<dir> saves images)
import { launch } from './shell-cdp.mjs';

const base = process.env.BASE || 'http://localhost:8101/';
const shots = process.env.SHOTS;
setTimeout(() => { console.log('FAIL timed out'); process.exit(1); }, 150000).unref();
const b = await launch();
let fails = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond || extra === undefined ? '' : ` ${JSON.stringify(extra)}`}`); if (!cond) fails++; };
const fake = `window.__sent = []; window.__answer = { status: 201, body: {} };
  const real = window.fetch;
  window.fetch = (u, o) => { const p = String(u && u.url || u); if (!/^api\\//.test(p)) return real(u, o);
    if (p === 'api/release') return Promise.resolve(new Response(JSON.stringify(window.__release || { version: null, files: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    window.__sent.push({ path: p, body: o && o.body ? JSON.parse(o.body) : null });
    if (window.__answer === 'offline') return Promise.reject(new TypeError('Failed to fetch'));
    return Promise.resolve(new Response(p === 'api/event' ? null : JSON.stringify(window.__answer.body), { status: p === 'api/event' ? 204 : window.__answer.status })); };`;
const open = async (o, url, before = '') => {
  const p = await b.page(o);
  await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `${before}\n${fake}` }, p.sessionId);
  await b.send('Page.bringToFront', {}, p.sessionId);
  await p.go(base + url, 1500);
  p.wait = async (e) => { for (let i = 0; i < 60; i++) { if (await p.ev(`Boolean(${e})`)) return true; await p.sleep(100); } return false; };
  p.click = async (find) => {
    const r = await p.ev(`(() => { const e = ${find}; if (!e) return null; e.scrollIntoView({ block: 'center', behavior: 'instant' }); const q = e.getBoundingClientRect(); const x = q.left + q.width / 2, y = q.top + q.height / 2; const t = document.elementFromPoint(x, y); return { x, y, hit: e === t || e.contains(t) }; })()`);
    if (!r || !r.hit) return false;
    for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 }, p.sessionId);
    await p.sleep(250);
    return true;
  };
  p.pic = async (name) => { if (shots) await p.shot(`${shots}/${name}.png`, false); };
  return p;
};
const q = (s) => `document.querySelector(${JSON.stringify(s)})`;
const text = (s) => `[...document.querySelectorAll('.sx-saydlg button')].find((x) => x.textContent === ${JSON.stringify(s)})`;
const TEST = 'localStorage.setItem("oxi-count", "test");';

/* ---------- feedback */
let p = await open({ width: 1440, height: 900, theme: 'light' }, '?mode=simple#/t/pdf-merge');
ok('localhost is not counted', (await p.ev('__sent.length')) === 0);
await p.pic('side');
ok('the sidebar button opens the form', (await p.click(q('.sx-side__say'))) && (await p.ev('document.querySelector(".sx-saydlg").open')));
ok('the message box has the focus', await p.ev('document.activeElement.matches(".sx-saydlg textarea")'));
ok('the form shows what it adds', /^Tool: pdf-merge · Chrome \d+ on macOS/.test(await p.ev(`${q('.sx-saydlg code')}.textContent`)), await p.ev(`${q('.sx-saydlg code')}.textContent`));
await p.click(text('Send'));
ok('an empty message is not sent', (await p.ev('__sent.length')) === 0 && (await p.ev(`!${q('.sx-saydlg .sx-msg--err')}.hidden`)));
await p.click(q('.sx-saydlg textarea'));
await p.type('It put the pages in the wrong order.');
await p.click(q('.sx-saydlg input[type=email]'));
await p.type('not an email');
await p.click(text('Send'));
ok('a wrong email is not sent', (await p.ev('__sent.length')) === 0);
await p.pic('form-error');
await p.ev(`${q('.sx-saydlg input[type=email]')}.value = ''`);
await p.ev('__answer = "offline"; 0');
await p.click(text('Send'));
ok('without a connection it says so and keeps the text', /no connection/.test(await p.ev(`${q('.sx-saydlg .sx-msg--err')}.textContent`)) && /wrong order/.test(await p.ev(`${q('.sx-saydlg textarea')}.value`)));
await p.ev('__answer = { status: 429, body: { error: "Wait a little." } }; 0');
await p.click(text('Send'));
ok('the server\'s reason is shown', (await p.ev(`${q('.sx-saydlg .sx-msg--err')}.textContent`)) === 'Wait a little.');
await p.ev('__sent = []; __answer = { status: 201, body: { ok: true } }; 0');
await p.click(text('Idea'));
ok('GitHub gets the right form', /template=feature_request/.test(await p.ev(`${q('.sx-saydlg a')}.href`)));
await p.pic('form');
await p.click(text('Problem'));
await p.click(text('Send'));
const sent = await p.ev('__sent');
ok('it is sent once, with only what was shown', sent.length === 1 && sent[0].path === 'api/feedback' && Object.keys(sent[0].body).sort().join() === 'about,email,kind,message' && sent[0].body.kind === 'problem', sent);
ok('and it says so', await p.ev(`!${q('.sx-saydlg .sx-msg--ok')}.closest('[hidden]') && ${q('.sx-saydlg form')}.hidden`));
await p.pic('sent');
await p.key('Escape', { code: 27 });
ok('Escape closes it', !(await p.ev(`${q('.sx-saydlg')}.open`)));
await p.ev(`OXI_CONNECT.open('problem'); ${q('.sx-saydlg input[type=checkbox]')}.checked = false; ${q('.sx-saydlg textarea')}.value = 'x'; __sent = []; 0`);
await p.click(text('Send'));
ok('details can be left out', (await p.ev('__sent[0].body.about')) === '');
await p.key('Escape', { code: 27 });
await p.key('k', { meta: true, code: 75 });
await p.type('feature request');
await p.sleep(200);
await p.key('Enter', { code: 13 });
await p.sleep(300);
ok('the command palette opens it too', await p.ev(`${q('.sx-saydlg')}.open && ${q('.sx-saydlg [data-kind=idea]')}.getAttribute('aria-pressed') === 'true'`));
ok('no errors on the page', p.errors.length === 0, p.errors);

p = await open({ width: 390, height: 844, mobile: true, theme: 'dark' }, '?mode=simple&feedback=problem&tool=pdf-merge&code=E-PDF-PASSWORD&app=0.1.0%20macos#/');
await p.wait(`${q('.sx-saydlg')} && ${q('.sx-saydlg')}.open`);
ok('a report from the desktop app arrives filled in', (await p.ev(`${q('.sx-saydlg code')}.textContent`)) === 'Tool: pdf-merge · Error: E-PDF-PASSWORD · Desktop app 0.1.0 macos', await p.ev(`${q('.sx-saydlg code')}.textContent`));
ok('it fits a phone', await p.ev(`(() => { const r = ${q('.sx-saydlg')}.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth; })()`));
await p.pic('form-phone');
ok('the address is cleaned', !/feedback/.test(await p.ev('location.href')));
p = await open({}, '?mode=simple&feedback=idea&tool=%3Cb%3Ehi&code=nope&app=%3Cscript%3E#/');
await p.wait(q('.sx-saydlg'));
ok('odd values in a link are dropped', /^Chrome/.test(await p.ev(`${q('.sx-saydlg code')}.textContent`)));

/* ---------- counts */
p = await open({}, '?mode=simple&utm_source=News.Example.com#/', TEST);
let ev = await p.ev('__sent');
ok('the first view counts a visit and where it came from', ev.length === 1 && ev[0].body.first === true && ev[0].body.tool === 'home' && ev[0].body.from === 'news.example.com', ev);
await p.ev('OXI_SHELL.go("#/search/my%20secret%20search"); 0'); await p.sleep(300);
await p.ev('OXI_SHELL.openTool("base64"); 0'); await p.sleep(900);
ev = await p.ev('__sent');
ok('a search is counted without its words', ev.some((e) => e.body.tool === 'search') && !JSON.stringify(ev).includes('secret'), ev);
await p.ev(`(() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['x'])); a.download = 'My taxes.txt'; a.addEventListener('click', (e) => e.preventDefault()); document.body.append(a); a.click(); a.remove(); })()`);
await p.ev('OXI_SHELL.toast("My taxes.pdf is locked (E-PDF-PASSWORD)", "err"); 0');
ev = await p.ev('__sent');
ok('a save and an error code are counted', ev.some((e) => e.body.name === 'save') && ev.some((e) => e.body.name === 'problem' && e.body.code === 'E-PDF-PASSWORD'), ev);
ok('never a file name', !/taxes/i.test(JSON.stringify(ev)));
ok('one visit number, one first', new Set(ev.map((e) => e.body.visit)).size === 1 && ev.filter((e) => e.body.first).length === 1);
ok('nothing is stored about the visit', !(await p.ev('document.cookie + JSON.stringify({ ...localStorage, ...sessionStorage })')).includes(ev[0].body.visit));
ok('no errors on the page', p.errors.length === 0, p.errors);
p = await open({}, '?mode=simple#/t/base64', `${TEST} Object.defineProperty(navigator, 'globalPrivacyControl', { value: true });`);
ok('a browser that asks for privacy is not counted', (await p.ev('__sent.length')) === 0);

/* ---------- an error offers the form */
p = await open({ width: 1200, height: 900 }, '?mode=simple#/t/pdf-merge');
await p.ev('localStorage.removeItem("oxi-count"); 0');
await p.ev(`(() => { const n = OXI_CONNECT.reportButton('E-PDF-PASSWORD'); document.querySelector('.sx-status').append('Broken. ', n); document.querySelector('.sx-status').className = 'sx-status sx-status--err'; document.querySelector('.sx-status').hidden = false; })()`);
await p.pic('error');
ok('"Report this" opens the form with the code', (await p.click(q('.sx-report'))) && /Error: E-PDF-PASSWORD/.test(await p.ev(`${q('.sx-saydlg code')}.textContent`)));

/* ---------- privacy page */
p = await open({ width: 1200, height: 900, theme: 'light' }, 'privacy.html');
await p.pic('privacy');
await p.click(q('#count'));
ok('counting can be switched off', (await p.ev('localStorage.getItem("oxi-count")')) === 'off' && /^Off/.test(await p.ev(`${q('#count-note')}.textContent`)));
await p.click(q('#count'));
ok('and on again', (await p.ev('localStorage.getItem("oxi-count")')) === null);
ok('no errors on the page', p.errors.length === 0, p.errors);
p = await open({ width: 1200, height: 900, theme: 'light' }, '?mode=advanced#app');
await p.sleep(500);
await p.pic('app-none');
ok('no download is offered without a release', await p.ev(`${q('#app-get')}.hidden`));
const fakeRelease = `window.__release = { version: "0.1.0", files: ["mac", "mac-dmg", "mac-intel", "windows", "windows-zip", "windows-arm64", "linux", "linux-deb", "linux-tar"] };`;
const dlCheck = async (label, ua, plat, wantKey, wantLabel) => {
  const dp = await open({ width: 1280, height: 900, theme: 'light' }, '?mode=simple#/', `${TEST}\n${fakeRelease}\nObject.defineProperty(navigator, 'userAgentData', { value: undefined, configurable: true }); Object.defineProperty(navigator, 'userAgent', { value: ${JSON.stringify(ua)}, configurable: true }); Object.defineProperty(navigator, 'platform', { value: ${JSON.stringify(plat)}, configurable: true });`);
  await dp.wait(`!${q('#sx-app-dl')}.hidden && !${q('#sx-side-app')}.hidden && !${q('#app-get')}.hidden`);
  const got = await dp.ev(`({
    homePri: ${q('#sx-app-card .app-dl__pri')}?.getAttribute('data-download'),
    homeTxt: ${q('#sx-app-card .app-dl__pri')}?.textContent || '',
    advPri: ${q('#app-get .app-dl__pri')}?.getAttribute('data-download'),
    sideHref: ${q('#sx-side-app')}?.getAttribute('href'),
    sideTxt: ${q('#sx-side-app')}?.textContent || '',
    allCount: document.querySelectorAll('#sx-app-card .app-dl__grp a').length,
    err: 0
  })`);
  ok(`${label}: primary button, sidebar, and all-platforms list`, got.homePri === wantKey && got.advPri === wantKey && got.homeTxt.includes(wantLabel) && got.sideHref === `./download/${wantKey}` && got.sideTxt.includes(wantLabel) && got.allCount === 9 && dp.errors.length === 0, got);
};
await dlCheck('macOS', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15', 'MacIntel', 'mac', 'Download for Mac');
await dlCheck('Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0', 'Win32', 'windows', 'Download for Windows');
await dlCheck('Linux', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0', 'Linux x86_64', 'linux', 'Download for Linux');

b.close();
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
