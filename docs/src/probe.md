# Identify a file with oxi probe

`oxi probe` reports what a file is from its bytes. The extension is only a tie-break. A mismatch is the flag `ext-mismatch` and the warning `W-EXT-MISMATCH`.

```sh
oxi probe scan.pdf notes.json
oxi probe --json scan.pdf
oxi probe -
```

`--json` prints one JSON document per file. The report type is `oxi_core::ProbeReport`. Common fields:

| Field | Meaning |
| --- | --- |
| `schema_version` | `1` |
| `format` | Format id, such as `pdf` or `png` |
| `mime` | MIME type from the format table |
| `confidence` | Detection confidence from 0.0 to 1.0 |
| `size` | Size in bytes |
| `blake3` | Hex BLAKE3, when the crypto family is linked |
| `flags` | Sorted security flags |

Family-specific fields are a nested object keyed by family name (`pdf`, `image`, …). The shape is the one in [Engine API](engine-api.md).

## Flags

The stable names live in `oxi_core::probe::flags`:

| Flag | Meaning |
| --- | --- |
| `macros` | Office macros present |
| `javascript` | JavaScript present (PDF) |
| `external-refs` | Links or external references that were not fetched |
| `zip-bomb-ratio` | Compression ratio over the limit |
| `path-traversal` | Archive entry path escapes the destination |
| `gps-location` | GPS data in image metadata |
| `ext-mismatch` | Extension disagrees with the bytes |
| `encrypted` | Password required |
| `embedded-files` | Embedded files or attachments |

Probe does not run JavaScript or macros, and it does not fetch those external references.

## From a binding

```python
import oxi
info = oxi.probe("notes.json")
```

```js
import { probe } from "@oxibench/oxi";
const info = await probe("notes.json");
```

The Python and Node packages in this checkout can probe any format the detector knows. Running a PDF tool still needs a build that linked the pdf family. The CLI default build has.
