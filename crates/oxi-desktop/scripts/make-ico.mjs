#!/usr/bin/env node
// Build a multi-size Windows .ico (PNG-compressed frames) from site/icons/icon-*.png.
// Usage: node crates/oxi-desktop/scripts/make-ico.mjs <out.ico>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const out = process.argv[2];
if (!out) {
  console.error('usage: make-ico.mjs <out.ico>');
  process.exit(2);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const iconsDir = path.resolve(here, '../../../site/icons');
const sizes = [32, 48, 128, 256];
const frames = sizes.map((size) => ({
  size,
  data: fs.readFileSync(path.join(iconsDir, `icon-${size}.png`)),
}));

const headerSize = 6 + 16 * frames.length;
let offset = headerSize;
const header = Buffer.alloc(headerSize);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(frames.length, 4);

frames.forEach(({ size, data }, i) => {
  const pos = 6 + i * 16;
  header.writeUInt8(size === 256 ? 0 : size, pos); // 0 encodes 256 px
  header.writeUInt8(size === 256 ? 0 : size, pos + 1);
  header.writeUInt8(0, pos + 2); // palette count
  header.writeUInt8(0, pos + 3); // reserved
  header.writeUInt16LE(1, pos + 4); // color planes
  header.writeUInt16LE(32, pos + 6); // bits per pixel
  header.writeUInt32LE(data.length, pos + 8);
  header.writeUInt32LE(offset, pos + 12);
  offset += data.length;
});

fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
fs.writeFileSync(out, Buffer.concat([header, ...frames.map((f) => f.data)]));
console.log(`wrote ${out} (${frames.length} icons: ${sizes.join(', ')} px)`);
