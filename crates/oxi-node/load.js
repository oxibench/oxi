'use strict';

const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { PLATFORMS, platformId, binaryFile } = require('./platforms');

const PACKAGE = '@oxibench/oxi';

function load() {
  const id = platformId();
  const info = PLATFORMS[id];
  if (!info) {
    throw new Error(`${PACKAGE} has no prebuilt binary for ${process.platform} ${process.arch}`);
  }
  const file = binaryFile(info);
  const candidates = [join(__dirname, file), join(__dirname, 'npm', info.triple, file)];
  for (const path of candidates) {
    if (existsSync(path)) return require(path);
  }
  try {
    return require(`${PACKAGE}-${info.pkg}`);
  } catch (err) {
    const error = new Error(
      `${PACKAGE} could not load the native addon for ${info.triple}. ` +
        `Build it with \`npm run build\` or install the optional dependency ${PACKAGE}-${info.pkg}.`,
    );
    error.cause = err;
    throw error;
  }
}

module.exports = load();
