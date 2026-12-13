#!/usr/bin/env python3
"""Compare oxi with whatever reference tools are installed on this machine.

Writes a Markdown table of median wall time, peak RSS and output size.
A missing tool is reported as not installed. Losses are printed next to wins.

    python3 bench/compare.py --oxi ../target/release/oxi --runs 5
"""

from __future__ import annotations

import argparse
import os
import shutil
import statistics
import subprocess
import sys
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "corpus"))

import generate_smoke as gen  # noqa: E402


@dataclass
class Sample:
    seconds: float
    rss_bytes: int | None
    output_bytes: int | None
    ok: bool
    note: str = ""


@dataclass
class Row:
    job: str
    tool: str
    sample: Sample
    note: str = ""


@dataclass
class Job:
    name: str
    oxi: list[str]
    output: str | None
    references: list[tuple[str, list[str], str | None]] = field(default_factory=list)
    """(tool name, argv without the binary, output path relative to the work dir)."""


def which(name: str) -> str | None:
    return shutil.which(name)


def executable(path: Path) -> Path | None:
    if not path.is_absolute():
        path = Path.cwd() / path
    path = path.resolve()
    if path.is_file() and os.access(path, os.X_OK):
        return path
    return None


def find_oxi(explicit: str | None) -> Path | None:
    if explicit:
        return executable(Path(explicit))
    env = os.environ.get("OXI")
    if env:
        found = executable(Path(env))
        if found:
            return found
    on_path = which("oxi")
    if on_path:
        return executable(Path(on_path))
    for rel in ("target/cli/oxi", "target/release/oxi", "target/debug/oxi"):
        found = executable(ROOT / rel)
        if found:
            return found
    return None


def failure_note(stderr: bytes) -> str:
    kept: list[str] = []
    for line in stderr.decode("utf-8", "replace").splitlines():
        text = line.strip()
        if not text:
            continue
        lower = text.lower()
        if (
            "maximum resident set size" in lower
            or "peak memory footprint" in lower
            or "page reclaims" in lower
            or "instructions retired" in lower
            or "voluntary context" in lower
            or " real " in f" {lower} "
        ):
            continue
        if text[0].isdigit():
            continue
        kept.append(text)
    if not kept:
        return "command failed"
    return kept[-1][:180]


def parse_rss(stderr: bytes) -> int | None:
    text = stderr.decode("utf-8", "replace")
    for line in text.splitlines():
        lower = line.lower()
        if "maximum resident set size" in lower:
            digits = "".join(ch if ch.isdigit() else " " for ch in line).split()
            if not digits:
                continue
            value = int(digits[0])
            # macOS reports bytes. GNU time reports kilobytes.
            if "kbytes" in lower or "kb" in lower.split(":")[-1]:
                return value * 1024
            return value
    return None


def median(values: list[float]) -> float:
    return statistics.median(values)


def run_once(argv: list[str], work: Path, output: Path | None) -> Sample:
    if output is not None:
        output.parent.mkdir(parents=True, exist_ok=True)
        if output.exists():
            if output.is_dir():
                shutil.rmtree(output)
            else:
                output.unlink()
    if output is not None and str(output).endswith("/"):
        output.mkdir(parents=True, exist_ok=True)
    timer = "/usr/bin/time"
    if sys.platform == "darwin":
        cmd = [timer, "-l", *argv]
    else:
        cmd = [timer, "-v", *argv]
    started = time.perf_counter()
    proc = subprocess.run(cmd, cwd=work, capture_output=True)
    elapsed = time.perf_counter() - started
    if proc.returncode != 0:
        return Sample(elapsed, parse_rss(proc.stderr), None, False, failure_note(proc.stderr))
    size = None
    if output is not None and output.exists() and output.is_file():
        size = output.stat().st_size
    elif output is not None and output.exists() and output.is_dir():
        size = sum(p.stat().st_size for p in output.rglob("*") if p.is_file())
    return Sample(elapsed, parse_rss(proc.stderr), size, True)


def measure(argv: list[str], work: Path, output: Path | None, runs: int) -> Sample:
    samples = [run_once(argv, work, output) for _ in range(runs)]
    good = [s for s in samples if s.ok]
    if not good:
        return samples[-1]
    rss = [s.rss_bytes for s in good if s.rss_bytes is not None]
    sizes = [s.output_bytes for s in good if s.output_bytes is not None]
    return Sample(
        median([s.seconds for s in good]),
        int(median([float(v) for v in rss])) if rss else None,
        int(median([float(v) for v in sizes])) if sizes else None,
        True,
    )


def fmt_time(seconds: float | None) -> str:
    if seconds is None:
        return "—"
    if seconds < 1:
        return f"{seconds * 1000:.1f} ms"
    return f"{seconds:.2f} s"


def fmt_bytes(n: int | None) -> str:
    if n is None:
        return "—"
    if n < 1024:
        return f"{n} B"
    if n < 1024 * 1024:
        return f"{n / 1024:.1f} KiB"
    return f"{n / (1024 * 1024):.1f} MiB"


def prepare(work: Path) -> dict[str, Path]:
    png = gen.checker_png(64)
    (work / "sample.png").write_bytes(png)
    (work / "sample.jpg").write_bytes(gen.jpeg())
    (work / "sample.pdf").write_bytes(gen.pdf([["Hello"], ["World"], ["Again"]]))
    (work / "other.pdf").write_bytes(gen.pdf([["Second document"]]))
    (work / "note.md").write_bytes(b"# Smoke\n\n" + b"A short paragraph of text.\n" * 40)
    (work / "note.docx").write_bytes(gen.docx("Hello from oxibench"))
    (work / "people.csv").write_bytes(gen.csv_text(200))
    (work / "note.json").write_bytes(b'{"title":"smoke","rows":200,"ok":true}\n')
    (work / "hello.txt").write_bytes(b"hello from oxibench\n" * 50)
    (work / "pack.zip").write_bytes(gen.zip_bytes([("hello.txt", b"hello from oxibench\n")]))
    (work / "out").mkdir()
    return {
        "png": work / "sample.png",
        "jpg": work / "sample.jpg",
        "pdf": work / "sample.pdf",
        "pdf2": work / "other.pdf",
        "md": work / "note.md",
        "docx": work / "note.docx",
        "csv": work / "people.csv",
        "json": work / "note.json",
        "txt": work / "hello.txt",
        "zip": work / "pack.zip",
    }


def jobs(oxi: Path) -> list[Job]:
    o = str(oxi)
    base = [o, "--deterministic", "-y"]
    built: list[Job] = [
        Job(
            "PNG to JPEG",
            [*base, "sample.png", "out/sample.jpg"],
            "out/sample.jpg",
        ),
        Job(
            "image resize",
            [*base, "-f", "resize:32", "sample.png", "out/small.png"],
            "out/small.png",
        ),
        Job(
            "PDF merge",
            [*base, "-o", "out/merged.pdf", "pdf", "merge", "sample.pdf", "other.pdf"],
            "out/merged.pdf",
        ),
        Job(
            "PDF extract text",
            [*base, "-o", "out/text.txt", "pdf", "extract-text", "sample.pdf"],
            "out/text.txt",
        ),
        Job(
            "JSON to YAML",
            [*base, "note.json", "out/note.yaml"],
            "out/note.yaml",
        ),
        Job(
            "CSV to JSON",
            [*base, "people.csv", "out/people.json"],
            "out/people.json",
        ),
        Job(
            "ZIP create",
            [*base, "-o", "out/pack.zip", "archive", "create", "hello.txt"],
            "out/pack.zip",
        ),
        Job(
            "ZIP extract",
            [*base, "-o", "out/unzipped/", "archive", "extract", "pack.zip"],
            "out/unzipped/",
        ),
        Job(
            "BLAKE3",
            [*base, "crypto", "hash", "hello.txt"],
            None,
        ),
        Job(
            "Markdown to HTML",
            [*base, "note.md", "out/note.html"],
            "out/note.html",
        ),
        Job(
            "DOCX to PDF",
            [*base, "note.docx", "out/note.pdf"],
            "out/note.pdf",
        ),
        Job(
            "PNG to SVG (VTracer)",
            [*base, "sample.png", "out/sample.svg"],
            "out/sample.svg",
        ),
    ]
    magick = which("magick") or which("convert")
    if magick:
        built[0].references.append(("ImageMagick", [magick, "sample.png", "out/magick.jpg"], "out/magick.jpg"))
        resize = [magick, "sample.png", "-resize", "32x32", "out/magick-small.png"]
        built[1].references.append(("ImageMagick", resize, "out/magick-small.png"))
    else:
        built[0].references.append(("ImageMagick", [], None))
        built[1].references.append(("ImageMagick", [], None))

    if which("qpdf"):
        built[2].references.append(
            (
                "qpdf",
                ["qpdf", "--empty", "--pages", "sample.pdf", "other.pdf", "--", "out/qpdf.pdf"],
                "out/qpdf.pdf",
            )
        )
    elif which("gs"):
        built[2].references.append(
            (
                "ghostscript",
                [
                    "gs",
                    "-q",
                    "-dNOPAUSE",
                    "-dBATCH",
                    "-dSAFER",
                    "-sDEVICE=pdfwrite",
                    "-sOutputFile=out/gs.pdf",
                    "sample.pdf",
                    "other.pdf",
                ],
                "out/gs.pdf",
            )
        )
    else:
        built[2].references.append(("qpdf/ghostscript", [], None))

    if which("pandoc"):
        built[9].references.append(
            ("pandoc", ["pandoc", "note.md", "-o", "out/pandoc.html"], "out/pandoc.html")
        )
        built[10].references.append(
            ("pandoc", ["pandoc", "note.docx", "-o", "out/pandoc.pdf"], "out/pandoc.pdf")
        )
    else:
        built[9].references.append(("pandoc", [], None))
        built[10].references.append(("pandoc", [], None))
    if which("soffice"):
        built[10].references.append(
            (
                "libreoffice",
                ["soffice", "--headless", "--convert-to", "pdf", "--outdir", "out/lo", "note.docx"],
                "out/lo/note.pdf",
            )
        )

    if which("jq"):
        built[4].references.append(("jq (parse only)", ["jq", ".", "note.json"], None))
    else:
        built[4].references.append(("jq", [], None))

    if which("zip"):
        built[6].references.append(("zip", ["zip", "-j", "-q", "out/ref.zip", "hello.txt"], "out/ref.zip"))
    else:
        built[6].references.append(("zip", [], None))
    if which("unzip"):
        built[7].references.append(
            ("unzip", ["unzip", "-qq", "-d", "out/ref-unzipped", "pack.zip"], "out/ref-unzipped")
        )
    else:
        built[7].references.append(("unzip", [], None))

    if which("b3sum"):
        built[8].references.append(("b3sum", ["b3sum", "hello.txt"], None))
    elif which("shasum"):
        built[8].references.append(
            ("shasum (SHA-256, not BLAKE3)", ["shasum", "-a", "256", "hello.txt"], None)
        )
    else:
        built[8].references.append(("b3sum/shasum", [], None))
    return built


def add_missing(rows: list[Row], job: str, tool: str) -> None:
    rows.append(Row(job, tool, Sample(0, None, None, False, "not installed"), "not installed"))


def main() -> int:
    parser = argparse.ArgumentParser(description="Compare oxi with installed reference tools")
    parser.add_argument("--oxi", help="path to the oxi binary")
    parser.add_argument("--runs", type=int, default=5, help="repetitions (median)")
    parser.add_argument("--out", type=Path, help="also write the Markdown table to this path")
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("--runs must be at least 1")

    oxi = find_oxi(args.oxi)
    lines = ["# Oxibench end-to-end comparison", ""]
    if oxi is None:
        lines.append("oxi binary: **not found**. Pass `--oxi`, set `OXI`, or build `target/debug/oxi`.")
        lines.append("")
    else:
        lines.append(f"oxi binary: `{oxi}`")
        lines.append(f"runs: {args.runs} (median)")
        lines.append("")

    rows: list[Row] = []
    with tempfile.TemporaryDirectory(prefix="oxibench-compare-") as tmp:
        work = Path(tmp)
        prepare(work)
        if oxi is None:
            for name, tool in [
                ("PNG to JPEG", "ImageMagick"),
                ("image resize", "ImageMagick"),
                ("PDF merge", "qpdf/ghostscript"),
                ("JSON to YAML", "jq"),
                ("ZIP create", "zip"),
                ("ZIP extract", "unzip"),
                ("BLAKE3", "b3sum/shasum"),
                ("Markdown to HTML", "pandoc"),
                ("DOCX to PDF", "pandoc"),
            ]:
                add_missing(rows, name, "oxi")
                if which(tool.split()[0]) is None and tool not in {"qpdf/ghostscript", "b3sum/shasum"}:
                    add_missing(rows, name, tool)
            text = render(lines, rows)
        else:
            for job in jobs(oxi):
                out = work / job.output if job.output else None
                sample = measure(job.oxi, work, out, args.runs)
                rows.append(Row(job.name, "oxi", sample, "" if sample.ok else sample.note))
                for tool, argv, rel in job.references:
                    if not argv:
                        add_missing(rows, job.name, tool)
                        continue
                    ref_out = work / rel if rel else None
                    ref = measure(argv, work, ref_out, args.runs)
                    rows.append(Row(job.name, tool, ref, "" if ref.ok else ref.note))
            text = render(lines, rows)

    sys.stdout.write(text)
    if args.out:
        args.out.write_text(text, encoding="utf-8")
    if oxi is not None and any(row.tool == "oxi" and not row.sample.ok for row in rows):
        return 1
    return 0


def render(lines: list[str], rows: list[Row]) -> str:
    lines.append("| Job | Tool | Median time | Peak RSS | Output | |")
    lines.append("| --- | --- | ---: | ---: | ---: | --- |")
    by_job: dict[str, list[Row]] = {}
    for row in rows:
        by_job.setdefault(row.job, []).append(row)
    for row in rows:
        if not row.sample.ok and row.note == "not installed":
            lines.append(f"| {row.job} | {row.tool} | — | — | — | not installed |")
            continue
        if not row.sample.ok:
            lines.append(
                f"| {row.job} | {row.tool} | — | — | — | failed: {row.note or row.sample.note} |"
            )
            continue
        verdict = ""
        peers = [
            other
            for other in by_job[row.job]
            if other.tool != row.tool
            and other.sample.ok
            and other.sample.seconds > 0
            and "parse only" not in other.tool.lower()
            and "not " not in other.tool.lower()
            and "sha-256" not in other.tool.lower()
        ]
        if row.tool == "oxi" and peers:
            best = min(peers, key=lambda other: other.sample.seconds)
            if best.sample.seconds > 0:
                delta = (row.sample.seconds - best.sample.seconds) / best.sample.seconds
                if delta > 0.05:
                    verdict = f"slower than {best.tool} by {delta:.0%}"
                elif delta < -0.05:
                    verdict = f"faster than {best.tool} by {-delta:.0%}"
                else:
                    verdict = f"within 5% of {best.tool}"
        lines.append(
            f"| {row.job} | {row.tool} | {fmt_time(row.sample.seconds)} | "
            f"{fmt_bytes(row.sample.rss_bytes)} | {fmt_bytes(row.sample.output_bytes)} | {verdict} |"
        )
    lines.append("")
    lines.append(
        "Reference tools that are not on `PATH` are omitted from the timing columns. "
        "jq parses JSON and does not write YAML. shasum, when b3sum is absent, is SHA-256, "
        "so that row is not a BLAKE3 comparison."
    )
    lines.append("")
    return "\n".join(lines)


if __name__ == "__main__":
    sys.exit(main())
