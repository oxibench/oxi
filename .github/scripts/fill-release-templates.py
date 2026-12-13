#!/usr/bin/env python3
"""Fill @@VERSION@@ and PLACEHOLDER_SHA256_* from a release SHA256SUMS file."""

from __future__ import annotations

import argparse
import re
import sys
import tempfile
from pathlib import Path

PLACEHOLDER = re.compile(r"PLACEHOLDER_SHA256_[A-Z0-9_]+")
HEX64 = re.compile(r"^[0-9a-fA-F]{64}$")


def token_for(filename: str, version: str) -> str | None:
    prefix = f"oxi-{version}-"
    if not filename.startswith(prefix):
        return None
    stem = filename[len(prefix) :]
    for ext in (".tar.gz", ".zip"):
        if stem.endswith(ext):
            stem = stem[: -len(ext)]
            break
    else:
        return None
    return "PLACEHOLDER_SHA256_" + stem.replace("-", "_").upper()


def load_sums(path: Path, version: str) -> dict[str, str]:
    mapping: dict[str, str] = {}
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        if len(parts) < 2:
            raise SystemExit(f"bad checksum line: {line}")
        digest, name = parts[0], parts[-1]
        if not HEX64.match(digest):
            raise SystemExit(f"not a sha256: {name}")
        token = token_for(name, version)
        if token is None:
            continue
        mapping[token] = digest.lower()
    if not mapping:
        raise SystemExit("SHA256SUMS had no oxi release assets")
    return mapping


def fill(text: str, version: str, mapping: dict[str, str]) -> str:
    text = text.replace("@@VERSION@@", version)

    def repl(match: re.Match[str]) -> str:
        token = match.group(0)
        if token not in mapping:
            raise SystemExit(f"no checksum for {token}")
        return mapping[token]

    return PLACEHOLDER.sub(repl, text)


def self_test() -> int:
    version = "9.9.9"
    digest = "ab" * 32
    name = f"oxi-{version}-x86_64-unknown-linux-musl.tar.gz"
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        sums = root / "SHA256SUMS"
        sums.write_text(f"{digest}  {name}\n", encoding="utf-8")
        template = root / "in.txt"
        template.write_text(
            "v@@VERSION@@ PLACEHOLDER_SHA256_X86_64_UNKNOWN_LINUX_MUSL\n",
            encoding="utf-8",
        )
        out = root / "out.txt"
        mapping = load_sums(sums, version)
        out.write_text(fill(template.read_text(encoding="utf-8"), version, mapping), encoding="utf-8")
        got = out.read_text(encoding="utf-8").strip()
        want = f"v{version} {digest}"
        if got != want:
            print(f"self-test mismatch: {got}", file=sys.stderr)
            return 1
    print("self-test ok")
    return 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--version")
    parser.add_argument("--checksums", type=Path)
    parser.add_argument("--input", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args(argv)
    if args.self_test:
        return self_test()
    if not args.version or not args.checksums or not args.input or not args.output:
        parser.error("--version, --checksums, --input and --output are required")
    version = args.version.removeprefix("v")
    text = fill(args.input.read_text(encoding="utf-8"), version, load_sums(args.checksums, version))
    if "@@VERSION@@" in text or "PLACEHOLDER_SHA256_" in text:
        raise SystemExit("unfilled placeholder remains")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(text, encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
