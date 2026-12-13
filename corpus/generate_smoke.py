#!/usr/bin/env python3
"""Write the small smoke corpus under corpus/smoke/.

Every byte is produced by this script. Nothing is downloaded. Re-run from the
repository root or from this directory:

    python3 corpus/generate_smoke.py
"""

from __future__ import annotations

import base64
import gzip
import io
import struct
import tarfile
import zipfile
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SMOKE = ROOT / "smoke"
VALID = SMOKE / "valid"
HOSTILE = SMOKE / "hostile"
MAX_BYTES = 200_000

# 8x8 checkerboard JPEG. Produced in-repo from the PNG this script builds
# (sips on macOS), then embedded so later runs do not need sips. CC0.
JPEG_B64 = (
    "/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6AB"
    "AAMAAAABAAEAAKACAAQAAAABAAAACKADAAQAAAABAAAACAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklN"
    "BAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgACAAIAwEiAAIRAQMRAf/EAB8A"
    "AAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFB"
    "BhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldY"
    "WVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfI"
    "ycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYH"
    "CAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy"
    "0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWG"
    "h4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz"
    "9PX29/j5+v/bAEMABAQEBAQEBgQEBgkGBgYJDAkJCQkMDwwMDAwMDxIPDw8PDw8SEhISEhISEhUVFRUV"
    "FRkZGRkZHBwcHBwcHBwcHP/bAEMBBAUFBwcHDAcHDB0UEBQdHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0d"
    "HR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHf/dAAQAAf/aAAwDAQACEQMRAD8A8k/z/n/P/wBc2/7P6f8A"
    "2NC/w/h/7LVuvUPtj//Z"
)

# 1x1 red GIF89a. Classic minimal image, written here as bytes. CC0.
GIF = bytes.fromhex(
    "47494638396101000100800000ff000000000021f90401000000002c"
    "00000000010001000002024401003b"
)


def png(width: int, height: int, rgb) -> bytes:
    """RGB PNG, filter None, zlib-compressed scanlines."""

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    raw = bytearray()
    for y in range(height):
        raw.append(0)
        for x in range(width):
            raw.extend(rgb(x, y))
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )


def checker_png(size: int = 8) -> bytes:
    def rgb(x: int, y: int) -> tuple[int, int, int]:
        if (x + y) % 2 == 0:
            return (200, 40, 40)
        return (40, 80, 160)

    return png(size, size, rgb)


def jpeg() -> bytes:
    return base64.b64decode(JPEG_B64)


def svg() -> bytes:
    return (
        b'<?xml version="1.0" encoding="UTF-8"?>\n'
        b'<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8">'
        b'<rect width="8" height="8" fill="#c04040"/></svg>\n'
    )


def pdf(pages: list[list[str]]) -> bytes:
    """A small PDF 1.4 with a correct xref, one Type1 Helvetica page each."""
    streams = []
    for lines in pages:
        parts = ["BT /F1 12 Tf"]
        y = 720
        for line in lines:
            esc = (
                line.replace("\\", "\\\\")
                .replace("(", "\\(")
                .replace(")", "\\)")
                .encode("ascii", "replace")
                .decode("ascii")
            )
            parts.append(f"1 0 0 1 72 {y} Tm ({esc}) Tj")
            y -= 16
        parts.append("ET")
        streams.append("\n".join(parts).encode("ascii"))

    by_id: dict[int, bytes] = {}
    kids = []
    for i, stream in enumerate(streams):
        page_id = 4 + i * 2
        content_id = 5 + i * 2
        kids.append(page_id)
        by_id[page_id] = (
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Contents {content_id} 0 R /Resources << /Font << /F1 3 0 R >> >> >>"
        ).encode("ascii")
        by_id[content_id] = (
            f"<< /Length {len(stream)} >>\nstream\n".encode("ascii")
            + stream
            + b"\nendstream"
        )
    kid_refs = " ".join(f"{k} 0 R" for k in kids)
    by_id[1] = b"<< /Type /Catalog /Pages 2 0 R >>"
    by_id[2] = f"<< /Type /Pages /Kids [{kid_refs}] /Count {len(kids)} >>".encode("ascii")
    by_id[3] = b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"

    data = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for i in range(1, max(by_id) + 1):
        offsets.append(len(data))
        data += f"{i} 0 obj\n".encode("ascii") + by_id[i] + b"\nendobj\n"
    xref_at = len(data)
    size = max(by_id) + 1
    xref = [f"xref\n0 {size}\n", "0000000000 65535 f \n"]
    for i in range(1, size):
        xref.append(f"{offsets[i]:010d} 00000 n \n")
    data += "".join(xref).encode("ascii")
    data += (
        f"trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{xref_at}\n%%EOF\n".encode(
            "ascii"
        )
    )
    return bytes(data)


def csv_text(rows: int = 2) -> bytes:
    lines = ["name,score"]
    names = ["alice", "bob", "cara", "diego", "erin"]
    for i in range(rows):
        lines.append(f"{names[i % len(names)]},{i + 1}")
    return ("\n".join(lines) + "\n").encode("utf-8")


def wav(samples: bytes | None = None) -> bytes:
    if samples is None:
        samples = bytes([128, 160, 200, 160, 128, 96, 64, 96])
    fmt = struct.pack("<HHIIHH", 1, 1, 8000, 8000, 1, 8)
    riff_size = 4 + (8 + 16) + (8 + len(samples))
    return (
        b"RIFF"
        + struct.pack("<I", riff_size)
        + b"WAVE"
        + b"fmt "
        + struct.pack("<I", 16)
        + fmt
        + b"data"
        + struct.pack("<I", len(samples))
        + samples
    )


def zip_bytes(entries: list[tuple[str, bytes]], level: int = 9) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for name, payload in entries:
            info = zipfile.ZipInfo(filename=name, date_time=(2020, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 0
            zf.writestr(info, payload, compresslevel=level)
    return buf.getvalue()


def tar_gz() -> bytes:
    raw = io.BytesIO()
    payload = b"hello from oxibench\n"
    with tarfile.open(fileobj=raw, mode="w", format=tarfile.USTAR_FORMAT) as tar:
        info = tarfile.TarInfo("hello.txt")
        info.size = len(payload)
        info.mtime = 0
        info.uid = 0
        info.gid = 0
        tar.addfile(info, io.BytesIO(payload))
    out = io.BytesIO()
    with gzip.GzipFile(fileobj=out, mode="wb", mtime=0, filename="") as gz:
        gz.write(raw.getvalue())
    return out.getvalue()


def docx(text: str = "Hello from oxibench") -> bytes:
    content_types = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"""
    rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"""
    document = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>{text}</w:t></w:r></w:p>
</w:body></w:document>"""
    return zip_bytes(
        [
            ("[Content_Types].xml", content_types.encode()),
            ("_rels/.rels", rels.encode()),
            ("word/document.xml", document.encode()),
        ]
    )


def xlsx() -> bytes:
    content_types = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>"""
    root_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"""
    workbook = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets>
</workbook>"""
    wb_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>"""
    sheet = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetData>
<row r="1">
<c r="A1" t="inlineStr"><is><t>name</t></is></c>
<c r="B1" t="inlineStr"><is><t>score</t></is></c>
</row>
<row r="2">
<c r="A2" t="inlineStr"><is><t>alice</t></is></c>
<c r="B2"><v>1</v></c>
</row>
</sheetData>
</worksheet>"""
    return zip_bytes(
        [
            ("[Content_Types].xml", content_types.encode()),
            ("_rels/.rels", root_rels.encode()),
            ("xl/workbook.xml", workbook.encode()),
            ("xl/_rels/workbook.xml.rels", wb_rels.encode()),
            ("xl/worksheets/sheet1.xml", sheet.encode()),
        ]
    )


def pptx(text: str = "Hello") -> bytes:
    ns = (
        'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"'
    )
    content_types = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>
</Types>"""
    root_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>"""
    presentation = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation {ns}>
<p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>
<p:sldSz cx="9144000" cy="6858000"/>
</p:presentation>"""
    pres_rels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
</Relationships>"""
    slide = f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld {ns}><p:cSld><p:spTree>
<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
<p:grpSpPr/>
<p:sp>
<p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
<p:spPr><a:xfrm><a:off x="457200" y="274638"/><a:ext cx="8229600" cy="1143000"/></a:xfrm></p:spPr>
<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>{text}</a:t></a:r></a:p></p:txBody>
</p:sp>
</p:spTree></p:cSld></p:sld>"""
    return zip_bytes(
        [
            ("[Content_Types].xml", content_types.encode()),
            ("_rels/.rels", root_rels.encode()),
            ("ppt/presentation.xml", presentation.encode()),
            ("ppt/_rels/presentation.xml.rels", pres_rels.encode()),
            ("ppt/slides/slide1.xml", slide.encode()),
        ]
    )


def nested_json(levels: int = 500) -> bytes:
    return ("[" * levels + "0" + "]" * levels).encode("ascii")


def yaml_bomb() -> bytes:
    """Alias expansion well past the default node budget, still a few hundred bytes."""
    lines = ["a: &a [x, x, x, x, x, x, x, x, x, x]"]
    prev = "a"
    for letter in "bcdefg":
        refs = ", ".join(f"*{prev}" for _ in range(10))
        lines.append(f"{letter}: &{letter} [{refs}]")
        prev = letter
    lines.append("h: *g")
    return ("\n".join(lines) + "\n").encode("ascii")


def xxe() -> bytes:
    return b"""<?xml version="1.0"?>
<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<foo>&xxe;</foo>
"""


def zip_bomb() -> bytes:
    # 6 MiB of zeros: tiny on disk, far past a 100:1 ratio and the 1 MiB bomb floor.
    return zip_bytes([("zeros.bin", b"\x00" * (6 * 1024 * 1024))])


def valid_files() -> dict[str, bytes]:
    picture = checker_png(8)
    return {
        "tiny.png": picture,
        "tiny.jpg": jpeg(),
        "tiny.gif": GIF,
        "tiny.svg": svg(),
        "hello.pdf": pdf([["Hello"], ["World"]]),
        "people.csv": csv_text(2),
        "note.json": b'{"title":"smoke","n":1}\n',
        "note.yaml": b"title: smoke\nn: 1\n",
        "note.toml": b'title = "smoke"\nn = 1\n',
        "note.xml": b'<?xml version="1.0"?><note><title>smoke</title></note>\n',
        "pack.zip": zip_bytes([("hello.txt", b"hello from oxibench\n")]),
        "pack.tar.gz": tar_gz(),
        "note.md": b"# Smoke\n\nA short paragraph.\n",
        "note.html": b"<!DOCTYPE html><html><head><title>Smoke</title></head><body><p>Hello</p></body></html>\n",
        "note.txt": b"hello from oxibench\n",
        "hello.docx": docx(),
        "book.xlsx": xlsx(),
        "deck.pptx": pptx(),
        "tiny.wav": wav(),
    }


def hostile_files() -> dict[str, bytes]:
    picture = checker_png(8)
    return {
        "truncated.png": picture[:16],
        "photo.pdf": picture,
        "xxe.xml": xxe(),
        "nested.json": nested_json(500),
        "alias-bomb.yaml": yaml_bomb(),
        "zip-slip.zip": zip_bytes([("../../evil.txt", b"pwned\n")]),
        "zip-bomb.zip": zip_bomb(),
        "truncated.pdf": b"%PDF-1.4\n",
        "corrupt.zip": b"PK\x03\x04" + b"\x00" * 48,
        "bad.txt": b"hello \xff\xfe world\n",
    }


def licenses(valid: dict[str, bytes], hostile: dict[str, bytes]) -> str:
    lines = [
        "# Smoke corpus licenses",
        "",
        "Every file under `corpus/smoke/` is generated by `corpus/generate_smoke.py`.",
        "Nothing was downloaded. No public corpus (Govdocs1 or otherwise) is included.",
        "",
        "License for every file below: **CC0-1.0**, dedicated by the Oxibench authors.",
        "The repository as a whole is MIT OR Apache-2.0; these fixtures are CC0 so they",
        "can be copied into bug reports without a license question.",
        "",
        "| File | Bytes | What it is |",
        "| --- | ---: | --- |",
    ]
    notes = {
        "tiny.png": "8x8 RGB checkerboard PNG built with zlib",
        "tiny.jpg": "8x8 baseline JPEG of that checkerboard (embedded bytes, produced in-repo)",
        "tiny.gif": "1x1 red GIF89a",
        "tiny.svg": "8x8 SVG rectangle, no external references",
        "hello.pdf": "two-page PDF 1.4, Helvetica, text Hello / World",
        "people.csv": "two-row CSV",
        "note.json": "one JSON object",
        "note.yaml": "one YAML mapping",
        "note.toml": "one TOML table of keys",
        "note.xml": "one XML element, no DTD",
        "pack.zip": "ZIP with hello.txt",
        "pack.tar.gz": "ustar archive, gzip, one hello.txt, mtime 0",
        "note.md": "one Markdown heading and paragraph",
        "note.html": "one HTML document",
        "note.txt": "UTF-8 plain text",
        "hello.docx": "minimal WordprocessingML package",
        "book.xlsx": "one-sheet SpreadsheetML package, inline strings",
        "deck.pptx": "one-slide PresentationML package",
        "tiny.wav": "8-byte 8 kHz 8-bit mono PCM WAV",
        "truncated.png": "first 16 bytes of tiny.png",
        "photo.pdf": "tiny.png bytes with a .pdf name (extension mismatch)",
        "xxe.xml": "XML with an external entity pointing at file:///etc/passwd; must not be read",
        "nested.json": "JSON array nested 500 levels",
        "alias-bomb.yaml": "YAML alias bomb (10-way, 7 levels)",
        "zip-slip.zip": "ZIP whose only entry is named ../../evil.txt",
        "zip-bomb.zip": "ZIP of 6 MiB of NUL bytes, deflated (high ratio, small on disk)",
        "truncated.pdf": "PDF header only",
        "corrupt.zip": "ZIP local-file signature plus zeros, no central directory",
        "bad.txt": "text with invalid UTF-8 bytes FF FE",
    }
    for folder, files in (("valid", valid), ("hostile", hostile)):
        for name, data in files.items():
            lines.append(
                f"| `smoke/{folder}/{name}` | {len(data)} | {notes[name]} |"
            )
    lines.append("")
    return "\n".join(lines)


def write_tree(directory: Path, files: dict[str, bytes]) -> int:
    directory.mkdir(parents=True, exist_ok=True)
    # Drop leftovers from an earlier run so the tree matches this script.
    expected = set(files)
    for path in directory.iterdir():
        if path.name not in expected and path.is_file():
            path.unlink()
    total = 0
    for name, data in files.items():
        dest = directory / name
        dest.write_bytes(data)
        total += len(data)
    return total


def main() -> None:
    valid = valid_files()
    hostile = hostile_files()
    names = zipfile.ZipFile(io.BytesIO(hostile["zip-slip.zip"])).namelist()
    if names != ["../../evil.txt"]:
        raise SystemExit(f"zip-slip entry was rewritten: {names}")
    total = write_tree(VALID, valid) + write_tree(HOSTILE, hostile)
    (ROOT / "LICENSES.md").write_text(licenses(valid, hostile), encoding="utf-8")
    print(f"wrote {len(valid)} valid and {len(hostile)} hostile files, {total} bytes")
    if total > MAX_BYTES:
        raise SystemExit(f"smoke corpus is {total} bytes, over the {MAX_BYTES} byte budget")


if __name__ == "__main__":
    main()
