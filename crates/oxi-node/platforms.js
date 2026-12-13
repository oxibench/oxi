'use strict';

// Host key -> Rust triple and the npm optional-dependency suffix.
const PLATFORMS = {
  'darwin-x64': { triple: 'x86_64-apple-darwin', pkg: 'darwin-x64' },
  'darwin-arm64': { triple: 'aarch64-apple-darwin', pkg: 'darwin-arm64' },
  'linux-x64-gnu': { triple: 'x86_64-unknown-linux-gnu', pkg: 'linux-x64-gnu' },
  'linux-x64-musl': { triple: 'x86_64-unknown-linux-musl', pkg: 'linux-x64-musl' },
  'linux-arm64-gnu': { triple: 'aarch64-unknown-linux-gnu', pkg: 'linux-arm64-gnu' },
  'linux-arm64-musl': { triple: 'aarch64-unknown-linux-musl', pkg: 'linux-arm64-musl' },
  'win32-x64-msvc': { triple: 'x86_64-pc-windows-msvc', pkg: 'win32-x64-msvc' },
  'win32-arm64-msvc': { triple: 'aarch64-pc-windows-msvc', pkg: 'win32-arm64-msvc' },
};

function linuxLibc() {
  try {
    const report = process.report.getReport();
    if (report && report.header && report.header.glibcVersionRuntime) return 'gnu';
  } catch {
    // process.report is missing on some hosts; treat that Linux as musl.
  }
  return 'musl';
}

function platformId() {
  const { platform, arch } = process;
  if (platform === 'linux') return `linux-${arch}-${linuxLibc()}`;
  if (platform === 'win32') return `win32-${arch}-msvc`;
  return `${platform}-${arch}`;
}

function binaryFile(info) {
  return `oxi.${info.pkg}.node`;
}

module.exports = { PLATFORMS, platformId, binaryFile };
