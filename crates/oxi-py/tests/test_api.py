"""pytest against a `maturin develop` build of the oxi extension."""

from __future__ import annotations

import os
import signal
import sys
import threading
import time
from pathlib import Path

import pytest

import oxi

pytestmark = pytest.mark.filterwarnings("ignore::pytest.PytestUnhandledThreadExceptionWarning")


def _ids(all_tools: bool = False) -> set[str]:
    return {tool["id"] for tool in oxi.tools(all=all_tools)}


def require(tool_id: str) -> None:
    if tool_id not in _ids(all_tools=True):
        pytest.skip(f"{tool_id} is not in this build")


def test_probe_bytes_and_path(tmp_path: Path) -> None:
    raw = b'{"hello": "world"}\n'
    info = oxi.probe(raw, name="hello.json")
    assert info["schema_version"] == 1
    assert info["format"] == "json"
    assert info["mime"] == "application/json"
    assert info["size"] == len(raw)
    assert isinstance(info["blake3"], str) and len(info["blake3"]) == 64
    assert isinstance(info["flags"], list)

    path = tmp_path / "hello.json"
    path.write_bytes(raw)
    from_path = oxi.probe(path)
    assert from_path["format"] == "json"
    assert from_path["blake3"] == info["blake3"]

    viewed = oxi.probe(memoryview(raw), name="hello.json")
    assert viewed["format"] == "json"
    assert oxi.probe(bytearray(raw), name="hello.json")["size"] == len(raw)


def test_convert_json_to_yaml_in_memory_and_on_disk(tmp_path: Path) -> None:
    require("data.decode.json")
    require("data.encode.yaml")
    raw = b'{"hello": "world"}\n'
    out = oxi.convert(raw, format="yaml", name="hello.json")
    assert isinstance(out, bytes)
    assert b"hello" in out and b"world" in out

    back = oxi.convert(out, format="json", name="hello.yaml")
    assert isinstance(back, bytes)
    assert b"hello" in back and b"world" in back

    src = tmp_path / "hello.json"
    src.write_bytes(raw)
    dst = tmp_path / "hello.yaml"
    assert oxi.convert(src, dst) is None
    assert b"hello" in dst.read_bytes()

    folder = tmp_path / "batch"
    # A directory path has no extension, so the target format is explicit.
    oxi.convert(src, str(folder) + os.sep, format="yaml")
    assert (folder / "hello.yaml").is_file()

    oxi.convert(src, str(tmp_path / "{stem}-copy.yaml"))
    assert (tmp_path / "hello-copy.yaml").is_file()


def test_pipeline_options_dynamic_name_recipe_and_explain() -> None:
    require("data.format")
    raw = b'{"z": 1, "a": 2}'
    pretty = oxi.Pipeline(raw, name="notes.json").step("data.format", indent=4).run()
    assert isinstance(pretty, bytes)
    text = pretty.decode()
    assert "\n" in text
    assert text.index('"z"') < text.index('"a"')

    via_attr = oxi.Pipeline(raw, name="notes.json").data_format(indent=2).run()
    assert isinstance(via_attr, bytes) and b"\n" in via_attr

    require("data.minify")
    mini = oxi.Pipeline(raw, name="notes.json").step("data.minify").run()
    assert isinstance(mini, bytes)
    assert b"\n" not in mini
    assert pretty != mini

    require("text.line-endings")
    endings = oxi.Pipeline(b"a\nb\n", name="a.txt").text_line_endings(to="crlf").run()
    assert endings == b"a\r\nb\r\n"

    pipe = oxi.Pipeline(raw, name="notes.json").step("data.format", indent=2)
    again = oxi.Pipeline.from_recipe(pipe.to_recipe()).run()
    assert again == pipe.run()

    lines = pipe.explain()
    assert isinstance(lines, list) and lines
    assert any("data.format" in line for line in lines)


def test_events_and_progress() -> None:
    require("data.encode.yaml")
    events: list[dict] = []
    oxi.convert(
        b'{"a": 1}\n',
        format="yaml",
        name="a.json",
        on_event=events.append,
    )
    kinds = [event["event"] for event in events]
    assert "started" in kinds
    assert "output" in kinds
    assert kinds[-1] == "finished"
    assert events[-1]["ok"] is True
    assert events[0]["schema_version"] == 1

    require("crypto.encrypt")
    seen: list[tuple[int, int, str]] = []
    sealed = oxi.Pipeline(b"abc", name="n.txt").step(
        "crypto.encrypt", work_factor=10
    ).run(
        password="secret",
        progress=lambda done, total, unit: seen.append((done, total, unit)),
    )
    assert isinstance(sealed, bytes)
    assert seen
    assert seen[0][2] == "byte"


def test_tools_shape() -> None:
    listed = oxi.tools()
    assert isinstance(listed, list) and listed
    ids = [tool["id"] for tool in listed]
    assert ids == sorted(ids)
    for tool in listed:
        assert isinstance(tool["id"], str) and tool["id"]
        assert isinstance(tool["summary"], str)
        assert tool["role"] in {"transform", "inspect"}
        schema = tool["options"]
        assert schema["type"] == "object"
        assert "properties" in schema
        assert schema["additionalProperties"] is False
    require("data.format")
    pretty = next(tool for tool in listed if tool["id"] == "data.format")
    assert "indent" in pretty["options"]["properties"]
    codecs = oxi.tools(all=True)
    assert len(codecs) >= len(listed)
    assert any(tool["role"] == "decode" for tool in codecs)


def test_missing_file_is_usage(tmp_path: Path) -> None:
    missing = tmp_path / "no-such-file.json"
    with pytest.raises(oxi.UsageError) as caught:
        oxi.probe(missing)
    err = caught.value
    assert isinstance(err, oxi.OxiError)
    assert err.code == "E-IO-NOT-FOUND"
    assert err.exit_code == 2
    assert err.message
    assert hasattr(err, "hint")
    # probe_path reports the path in the message; the location object is
    # filled for job failures, which go through the per-input path.
    assert err.location is None or isinstance(err.location, dict)

    with pytest.raises(oxi.UsageError) as converted:
        oxi.convert(missing, tmp_path / "out.yaml")
    job_err = converted.value
    assert job_err.code == "E-IO-NOT-FOUND"
    assert job_err.exit_code == 2
    assert isinstance(job_err.location, dict)
    assert job_err.location.get("file", "").endswith("no-such-file.json")


def test_unknown_tool_and_bad_option() -> None:
    require("data.format")
    raw = b'{"a": 1}'
    with pytest.raises(oxi.UsageError) as unknown:
        oxi.Pipeline(raw, name="a.json").step("not.a.tool").run()
    assert unknown.value.code == "E-TOOL-UNKNOWN"
    assert unknown.value.exit_code == 2

    events: list[dict] = []
    with pytest.raises(oxi.UsageError) as bad:
        oxi.Pipeline(raw, name="a.json").step("data.format", indent=0).run(
            on_event=events.append
        )
    assert bad.value.code == "E-OPT-RANGE"
    assert bad.value.exit_code == 2
    assert bad.value.message
    assert events[-1]["event"] == "finished"
    assert any(event["event"] == "error" for event in events)


def test_no_route_is_unsupported() -> None:
    require("data.decode.json")
    with pytest.raises(oxi.UnsupportedError) as caught:
        oxi.convert(b'{"a": 1}', format="flac", name="a.json")
    assert caught.value.code == "E-NO-ROUTE"
    assert caught.value.exit_code == 3
    assert isinstance(caught.value, oxi.OxiError)


def test_cross_family_conversions() -> None:
    # Proves the full default family set (image, office, pdf) is linked.
    assert len(oxi.tools()) >= 100
    assert len(oxi.tools(all=True)) >= 190
    png = Path(__file__).resolve().parents[3] / "corpus" / "smoke" / "valid" / "tiny.png"
    jpg = oxi.convert(png.read_bytes(), format="jpeg", name="tiny.png")
    assert isinstance(jpg, bytes) and jpg[:2] == b"\xff\xd8"
    pdf = oxi.convert(b"# Hello\n\nFrom Python.\n", format="pdf", name="doc.md")
    assert isinstance(pdf, bytes) and pdf[:4] == b"%PDF"


def test_corrupt_input() -> None:
    require("data.decode.xml")
    require("data.encode.json")
    bad = b"<?xml version='1.0'?><root>&nope;</root>"
    with pytest.raises(oxi.CorruptError) as caught:
        oxi.convert(bad, format="json", name="a.xml")
    assert caught.value.exit_code == 4
    assert caught.value.code.startswith("E-DATA-XML")
    assert caught.value.message


def test_limit_error() -> None:
    engine = oxi.Engine(limits={"max_input_bytes": 4})
    with pytest.raises(oxi.LimitError) as caught:
        engine.probe(b"12345", name="a.bin")
    assert caught.value.code == "E-LIMIT-INPUT"
    assert caught.value.exit_code == 5
    assert caught.value.hint


def test_password_required() -> None:
    require("crypto.encrypt")
    with pytest.raises(oxi.PasswordError) as caught:
        oxi.Pipeline(b"secret", name="note.txt").step("crypto.encrypt").run()
    assert caught.value.code == "E-CRYPTO-PASSWORD-REQUIRED"
    assert caught.value.exit_code == 6
    assert caught.value.hint
    assert caught.value.message


def test_overwrite_refused_then_allowed(tmp_path: Path) -> None:
    require("data.encode.yaml")
    src = tmp_path / "a.json"
    src.write_text('{"n": 1}\n', encoding="utf-8")
    dst = tmp_path / "a.yaml"
    oxi.convert(src, dst)
    with pytest.raises(oxi.UsageError) as caught:
        oxi.convert(src, dst)
    assert caught.value.code == "E-IO-EXISTS"
    assert caught.value.exit_code == 2
    oxi.convert(src, dst, overwrite=True)
    assert b"n" in dst.read_bytes()


def test_cancel_handle() -> None:
    require("data.encode.yaml")
    handle = oxi.CancelHandle()
    assert handle.is_cancelled() is False
    handle.cancel()
    assert handle.is_cancelled() is True
    with pytest.raises(oxi.CancelledError) as caught:
        oxi.convert(
            b'{"a": 1}',
            format="yaml",
            name="a.json",
            cancel=handle,
        )
    assert caught.value.code == "E-CANCELLED"
    assert caught.value.exit_code == 130
    assert caught.value.message


def test_other_thread_runs_during_engine_call() -> None:
    require("crypto.encrypt")
    counter = {"n": 0}
    stop = threading.Event()

    def spin() -> None:
        while not stop.is_set():
            counter["n"] += 1

    thread = threading.Thread(target=spin)
    thread.start()
    deadline = time.monotonic() + 2
    while counter["n"] == 0 and time.monotonic() < deadline:
        time.sleep(0.001)
    before = counter["n"]
    try:
        sealed = (
            oxi.Pipeline(b"hello oxibench\n", name="note.txt")
            .step("crypto.encrypt", work_factor=16)
            .run(password="secret")
        )
    finally:
        stop.set()
        thread.join()
    assert isinstance(sealed, bytes)
    assert sealed.startswith(b"age-encryption.org/") or sealed.startswith(
        b"-----BEGIN AGE"
    )
    assert counter["n"] > before + 1000


def test_keyboard_interrupt_cancels() -> None:
    require("crypto.encrypt")

    def poke() -> None:
        time.sleep(0.2)
        signal.raise_signal(signal.SIGINT)

    threading.Thread(target=poke, daemon=True).start()
    with pytest.raises(KeyboardInterrupt):
        oxi.Pipeline(b"hello oxibench\n", name="note.txt").step(
            "crypto.encrypt", work_factor=18
        ).run(password="secret", timeout=30_000)


def test_rust_panic_becomes_python_exception() -> None:
    from oxi import _oxi as raw

    with pytest.raises(BaseException) as caught:
        raw._trigger_panic()
    assert not isinstance(caught.value, KeyboardInterrupt)
    name = type(caught.value).__name__.lower()
    text = str(caught.value).lower()
    assert "panic" in name or "panic" in text


def test_engine_run_keeps_per_input_failures(tmp_path: Path) -> None:
    missing = tmp_path / "gone.json"
    summary = oxi.Engine().run(
        {
            "inputs": [str(missing)],
            "output": str(tmp_path / "out.yaml"),
        }
    )
    assert summary["failures"]
    assert summary["failures"][0]["code"] == "E-IO-NOT-FOUND"
    assert summary["outputs"] == []


def test_dir_lists_only_the_public_api() -> None:
    names = set(dir(oxi))
    for leaked in ("os", "json", "base64", "threading", "Any", "Optional"):
        assert leaked not in names
    assert {"convert", "probe", "Pipeline", "Engine"} <= names


def test_pipeline_typo_raises_attribute_error() -> None:
    pipeline = oxi.Pipeline(b'{"a": 1}', name="a.json")
    with pytest.raises(AttributeError):
        pipeline.to_bytes()


def test_bad_engine_config_is_usage() -> None:
    with pytest.raises(oxi.UsageError) as caught:
        oxi.Engine(jobs="many")  # type: ignore[arg-type]
    assert caught.value.code == "E-CONFIG-PARSE"
    assert caught.value.exit_code == 2


# ---------------------------------------------------------------- rebuilt engine

CORPUS = Path(__file__).resolve().parents[3] / "corpus" / "smoke" / "valid"
ON_MAC = sys.platform == "darwin"

TEXT_SVG = (
    b'<svg xmlns="http://www.w3.org/2000/svg" width="640" height="160">'
    b'<rect width="640" height="160" fill="white"/>'
    b'<text x="20" y="100" font-family="Helvetica, Arial, sans-serif" '
    b'font-size="64" fill="black">HELLO OXI</text></svg>'
)


def test_pdf_to_svg(tmp_path: Path) -> None:
    require("pdf.convert.pdf-svg")
    src = CORPUS / "hello.pdf"
    out = oxi.convert(src, format="svg")
    pages = out if isinstance(out, list) else [out]
    assert pages and all(isinstance(page, bytes) for page in pages)
    assert b"<svg" in pages[0]

    dst = tmp_path / "hello.svg"
    oxi.convert(src, dst)
    written = sorted(tmp_path.glob("*.svg"))
    assert written
    assert b"<svg" in written[0].read_bytes()

    route = oxi.explain(src, format="svg")
    assert any("pdf -> svg" in line for line in route)
    assert any("lossless" in line for line in route)


def test_svg_to_pdf_is_vector_not_raster() -> None:
    src = CORPUS / "tiny.svg"
    route = oxi.explain(src, format="pdf")
    joined = "\n".join(route)
    assert "<vector>" in joined
    assert "<raster>" not in joined
    assert "lossless" in joined
    pdf = oxi.convert(src, format="pdf")
    assert isinstance(pdf, bytes) and pdf[:5] == b"%PDF-"

    # Bytes plus a name take the same route as a path.
    assert oxi.explain(TEXT_SVG, format="pdf", name="t.svg")[-1] == route[-1]


def test_png_to_docx_refused_with_ocr_hint() -> None:
    png = CORPUS / "tiny.png"
    with pytest.raises(oxi.UnsupportedError) as caught:
        oxi.convert(png, format="docx")
    err = caught.value
    assert err.code == "E-NO-ROUTE"
    assert err.exit_code == 3
    assert err.hint and "OCR" in err.hint

    with pytest.raises(oxi.UnsupportedError) as explained:
        oxi.explain(png, format="docx")
    assert explained.value.code == "E-NO-ROUTE"


def test_same_format_strip_metadata_pdf() -> None:
    require("pdf.decode.doc")
    md = b"---\ntitle: Secret Plan\nauthor: Jane Roe\n---\n# Hi\n\nbody\n"
    pdf = oxi.convert(md, format="pdf", name="doc.md")
    assert isinstance(pdf, bytes)
    assert b"Jane Roe" in pdf and b"Secret Plan" in pdf

    kept = oxi.convert(pdf, format="pdf", name="doc.pdf")
    assert kept == pdf

    stripped = oxi.convert(pdf, format="pdf", name="doc.pdf", strip_metadata=True)
    assert isinstance(stripped, bytes) and stripped[:5] == b"%PDF-"
    assert stripped != pdf
    for secret in (b"Jane Roe", b"Secret Plan", b"/Author", b"/CreationDate", b"/Metadata"):
        assert secret not in stripped, secret

    piped = oxi.Pipeline(pdf, name="doc.pdf", strip_metadata=True).run(format="pdf")
    assert b"Jane Roe" not in piped


def test_deterministic_engine_is_byte_identical() -> None:
    engine = oxi.Engine(deterministic=True)
    md = b"# Same\n\nEvery time.\n"
    first = oxi.convert(md, format="pdf", name="a.md", engine=engine)
    second = oxi.convert(md, format="pdf", name="a.md", engine=engine)
    assert isinstance(first, bytes)
    assert first == second


def test_timeout_ms_alias() -> None:
    require("data.encode.yaml")
    out = oxi.convert(b'{"a": 1}', format="yaml", name="a.json", timeout_ms=30_000)
    assert isinstance(out, bytes) and b"a" in out
    recipe = oxi.Pipeline(b"{}", name="a.json", timeout_ms=1234).to_recipe()
    assert recipe["timeout"] == 1234
    with pytest.raises(oxi.UsageError):
        oxi.convert(b"{}", format="yaml", name="a.json", timeout=1, timeout_ms=2)
    engine = oxi.Engine(timeout_ms=0)
    assert engine.probe(b"{}", name="a.json")["format"] == "json"


def test_timeout_ms_expires() -> None:
    md = (("# Title\n\n" + "Lorem ipsum dolor sit amet. " * 200 + "\n\n") * 60).encode()
    with pytest.raises(oxi.LimitError) as caught:
        oxi.convert(md, format="pdf", name="long.md", timeout_ms=1)
    assert caught.value.code == "E-LIMIT-TIME"
    assert caught.value.exit_code == 5


def test_has_tool_reports_platform_family() -> None:
    assert oxi.has_tool("pdf.convert.pdf-svg")
    assert not oxi.has_tool("no.such-tool")
    assert oxi.has_tool("apple.ocr") is ON_MAC


@pytest.mark.skipif(not ON_MAC, reason="native ImageIO HEIC is macOS-only")
def test_png_heic_jpeg_round_trip() -> None:
    png = (CORPUS / "tiny.png").read_bytes()
    heic = oxi.convert(png, format="heic", name="tiny.png")
    assert isinstance(heic, bytes)
    assert heic[4:8] == b"ftyp"
    assert oxi.probe(heic)["format"] == "heic"
    jpg = oxi.convert(heic, format="jpeg", name="tiny.heic")
    assert isinstance(jpg, bytes) and jpg[:3] == b"\xff\xd8\xff"
    back = oxi.convert(jpg, format="png", name="tiny.jpg")
    assert isinstance(back, bytes) and back[:8] == b"\x89PNG\r\n\x1a\n"


@pytest.mark.skipif(not ON_MAC, reason="Apple Vision OCR is macOS-only")
def test_apple_ocr_reads_rendered_svg_text() -> None:
    png = oxi.convert(TEXT_SVG, format="png", name="text.svg")
    assert isinstance(png, bytes) and png[:4] == b"\x89PNG"
    result = oxi.Pipeline(png, name="text.png").apple_ocr().run()
    assert isinstance(result, dict)
    assert result["engine"] == "apple-vision"
    assert result["page_count"] == 1
    assert "HELLO OXI" in result["text"].upper()


@pytest.mark.skipif(not ON_MAC, reason="Apple Vision OCR is macOS-only")
def test_apple_ocr_rejects_garbage() -> None:
    with pytest.raises(oxi.OxiError) as caught:
        oxi.Pipeline(b"\x89PNG\r\n\x1a\nnot really a png", name="bad.png").apple_ocr().run()
    assert caught.value.code.startswith("E-")
