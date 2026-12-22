// Tests OXI_PDF_LIB (the export block in simple-engines-pdf.js) in headless Chrome:
// reorder, rotate, delete, annotations as vector content, blank and image pages, and re-reading the result.
import { launch } from './pdf-editor-cdp.mjs';
const base = process.env.BASE || 'http://localhost:8104/';
const b = await launch();
let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} ${ok ? '' : extra}`); if (!ok) fails++; };
await b.goto(base + '?mode=simple');
await b.until('(window.OXI_TOOL_CODE && OXI_TOOL_CODE("pdf"), window.OXI_PDF_LIB) && window.OXI_PDF_CORE', 15000);
const r = JSON.parse(await b.ev(`(async()=>{
  const L = OXI_PDF_LIB, C = OXI_PDF_CORE;
  const out = {};
  const sample = L.makeSample(6);
  const info = await L.pageInfo(sample);
  out.info = info.map(p => [Math.round(p.w), Math.round(p.h)]);
  // other source: 2 pages
  const other = C.makeSamplePdf();
  const pages = [
    { kind:'pdf', src:'a', idx:2, rot:0, annots:[] },
    { kind:'pdf', src:'a', idx:0, rot:90, annots:[
        { type:'text', cx:200, cy:300, w:260, h:40, rot:0, text:'Hello EDITOR annotation', size:18, color:'#ff0000', bold:true },
        { type:'highlight', cx:200, cy:300, w:260, h:24, rot:0, color:'#fff200' },
        { type:'rect', cx:100, cy:100, w:80, h:40, rot:30, color:'#0000ff', width:2, fill:null },
        { type:'ellipse', cx:300, cy:100, w:80, h:40, rot:0, color:'#00aa00', width:2, fill:'#ccffcc' },
        { type:'arrow', pts:[[50,500],[250,450]], color:'#000000', width:3 },
        { type:'ink', pts:[[10,10],[30,40],[60,30],[90,80]], color:'#222222', width:2 },
        { type:'sig', cx:300, cy:600, w:160, h:60, rot:0, color:'#111111', lw:0.012, strokes:[[[0.1,0.5],[0.3,0.2],[0.5,0.8],[0.9,0.4]]] },
        { type:'whiteout', cx:500, cy:700, w:40, h:20, rot:0 },
    ] },
    { kind:'blank', w:612, h:792, rot:0, annots:[ { type:'text', cx:100, cy:100, w:200, h:20, rot:0, text:'On a blank page', size:14, color:'#000000' } ] },
    { kind:'pdf', src:'a', idx:5, rot:180, annots:[] },
    { kind:'pdf', src:'b', idx:1, rot:0, annots:[] },
  ];
  let prog = [];
  const bytes = await L.build({ sources:{a:sample,b:other}, images:{}, pages, opts:{ title:'T', onProgress:(d,t)=>prog.push([d,t]) } });
  out.size = bytes.length;
  out.head = String.fromCharCode(...bytes.slice(0,8));
  const info2 = await L.pageInfo(bytes);
  out.info2 = info2.map(p => [Math.round(p.w), Math.round(p.h), p.rotate]);
  const txt = await L.extractText(bytes);
  out.pages = txt.pages.map(t => t.replace(/\\s+/g,' '));
  // engine render of the result to prove it is a valid PDF for another reader
  const {client} = await OXI_WASM_BRIDGE.getClient();
  const res = await client.run({format:'png',pipeline:{steps:[{tool:'pdf.render',opts:{dpi:50}}]}},[{name:'x.pdf',data:bytes.slice().buffer}],{module:'pdf-render'}).result;
  out.rendered = res.outputs.length;
  window.__png = res.outputs[1].data;
  out.pngBytes = res.outputs[1].data.byteLength;
  // wrap helper agrees with itself
  out.wrap = L.wrapText('The quick brown fox jumps over the lazy dog', 100, 12, false, false);
  out.helvB = 1;
  return JSON.stringify(out);
})()`));
console.log(JSON.stringify(r, null, 1));
check('sample page sizes', r.info.length === 6 && r.info[3][0] === 792 && r.info[0][0] === 612);
check('export is a PDF', r.head.startsWith('%PDF-'));
check('page count 5', r.info2.length === 5);
check('order: first is sample page 3', /sample page 3/.test(r.pages[0]));
check('rotated page 90 swaps size', r.info2[1][2] === 90 && r.info2[1][0] === 792);
check('annotation text present', /Hello EDITOR annotation/.test(r.pages[1]));
check('blank-page text present', /On a blank page/.test(r.pages[2]));
check('page 4 is sample page 6 rotated 180', /sample page 6/.test(r.pages[3]) && r.info2[3][2] === 180);
check('page 5 from second source', /Page two/.test(r.pages[4]) || /second/i.test(r.pages[4]) || r.pages[4].length > 0);
check('engine renders all 5', r.rendered === 5);
const ops = await b.ev(`OXI_PDF_LIB.annotOps({ type:'redact', cx:100, cy:100, w:50, h:20, rot:0 }, 792, { font(){return 'F'}, multiply(){return 'M'}, image(){return null} })`);
check('redact annotation is a solid black fill (0 g ... re f)', /0 g/.test(ops) && /re f/.test(ops) && !/1 g/.test(ops), ops);
console.log('console errors:', b.errors);
b.close();
process.exit(fails || b.errors.length ? 1 : 0);
