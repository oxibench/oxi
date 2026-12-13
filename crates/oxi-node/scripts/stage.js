'use strict';

const { copyFileSync, existsSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { PLATFORMS, platformId, binaryFile } = require('../platforms');

const root = join(__dirname, '..');
const info = PLATFORMS[platformId()];
if (!info) {
  console.error(`no platform package for ${process.platform} ${process.arch}`);
  process.exit(1);
}
const file = binaryFile(info);
const src = join(root, file);
if (!existsSync(src)) {
  console.error(`missing ${src}; run napi build --platform first`);
  process.exit(1);
}
const destDir = join(root, 'npm', info.triple);
mkdirSync(destDir, { recursive: true });
copyFileSync(src, join(destDir, file));
console.log(`staged ${file} -> npm/${info.triple}/`);
