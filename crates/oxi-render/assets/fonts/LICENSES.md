# Bundled fonts

These fonts are compiled into `oxi-render`: `build.rs` packs them into a single
Brotli-compressed bundle (`fonts.pack.br`) in `OUT_DIR` and `src/fonts.rs`
inflates them lazily on first use. The WebAssembly modules are built without
them (`external-fonts`); there the same pack ships as a separate file,
`dist/fonts/fonts-<hash>.pack`, next to this file and the licence texts. They are
metric-compatible stand-ins for common proprietary fonts (see "Fonts decide
fidelity" in `docs/architecture.md`). The files are unmodified copies of the
upstream TTFs. Total size: 7,426,636 bytes (about 7.1 MiB) for 20 faces.

| Files | Stands in for | Source | Licence |
| --- | --- | --- | --- |
| `LiberationSans-{Regular,Bold,Italic,BoldItalic}.ttf` | Arial, Helvetica | Liberation Fonts 2.1.5, <https://github.com/liberationfonts/liberation-fonts/files/7261482/liberation-fonts-ttf-2.1.5.tar.gz> (linked from <https://github.com/liberationfonts/liberation-fonts/releases/tag/2.1.5>) | SIL Open Font License 1.1, text in `Liberation-LICENSE.txt` |
| `LiberationSerif-{Regular,Bold,Italic,BoldItalic}.ttf` | Times New Roman | same archive | SIL OFL 1.1, `Liberation-LICENSE.txt` |
| `LiberationMono-{Regular,Bold,Italic,BoldItalic}.ttf` | Courier New | same archive | SIL OFL 1.1, `Liberation-LICENSE.txt` |
| `Carlito-{Regular,Bold,Italic,BoldItalic}.ttf` | Calibri | <https://github.com/google/fonts/tree/main/ofl/carlito> (raw files from `https://raw.githubusercontent.com/google/fonts/main/ofl/carlito/`) | SIL OFL 1.1, text in `Carlito-OFL.txt` |
| `Caladea-{Regular,Bold,Italic,BoldItalic}.ttf` | Cambria | <https://github.com/google/fonts/tree/main/ofl/caladea> (raw files from `https://raw.githubusercontent.com/google/fonts/main/ofl/caladea/`) | SIL OFL 1.1, text in `Caladea-OFL.txt` |

Note on Caladea: the architecture table lists it as Apache-2.0, which was the
licence of the original Caladea release. The copy in the Google Fonts
repository, which is the one bundled here, is distributed under the SIL Open
Font License 1.1 (see `Caladea-OFL.txt`).

The OFL allows bundling and redistribution with software, provided the fonts
are not sold on their own and the copyright and licence notices travel with
them. Subsetted copies embedded in PDF output are covered by the same terms.
