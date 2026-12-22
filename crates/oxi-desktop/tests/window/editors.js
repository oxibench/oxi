// Opens all six editors in the real window and collects page errors.
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const out = {};
const names = { pdf: "pdf", image: "image", video: "video", audio: "audio", doc: "doc", sheet: "sheet" };
for (const name of Object.keys(names)) {
  const before = __errors.length;
  const t = performance.now();
  location.hash = `#/t/${name}-editor`;
  let el = null;
  for (let i = 0; i < 100 && !el; i++) { await wait(100); el = document.querySelector(`.sx-editor-mount .ed-${name}-back, .sx-editor-mount .ed-${name} [class*="back"]`); }
  const ms = Math.round(performance.now() - t);
  await wait(1200);
  const box = document.querySelector(`.ed-${name}`)?.getBoundingClientRect();
  out[name] = { open: !!el, ms, size: box && [box.width, box.height], errors: __errors.slice(before) };
  location.hash = "#/";
  await wait(400);
  document.querySelector(".ed-fr-dlg [data-id=go]")?.click();
  await wait(300);
}
out.home = __errors.slice(0, 5);
if (Object.keys(names).some((n) => !out[n].open || out[n].errors.length)) throw new Error(JSON.stringify(out));
return out;
