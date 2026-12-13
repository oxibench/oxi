#!/usr/bin/env python3
"""Fail when a Criterion benchmark is slower than the base branch by more than the limit.

Criterion writes ``target/criterion/<id>/<baseline>/estimates.json``.
``mean.point_estimate`` is nanoseconds. A benchmark that exists only on the
pull request is reported and does not fail.
"""

from __future__ import annotations

import argparse
import json
import sys
import tempfile
from pathlib import Path


def index(root: Path, baseline: str) -> dict[str, Path]:
    found: dict[str, Path] = {}
    if not root.exists():
        return found
    for estimates in root.rglob("estimates.json"):
        if estimates.parent.name != baseline:
            continue
        parts = estimates.parts
        if "criterion" not in parts:
            continue
        at = parts.index("criterion")
        key = str(Path(*parts[at + 1 : -2]))
        found[key] = estimates
    return found


def mean_ns(path: Path) -> float:
    data = json.loads(path.read_text(encoding="utf-8"))
    return float(data["mean"]["point_estimate"])


def compare(base_root: Path, pr_root: Path, limit: float) -> int:
    base = index(base_root, "base")
    pull = index(pr_root, "pr")
    if not pull:
        print(f"no Criterion estimates named 'pr' under {pr_root}")
        print("nothing to compare; the regression gate is not applied")
        return 0
    failed = False
    compared = 0
    for key in sorted(pull):
        pr_mean = mean_ns(pull[key])
        if key not in base:
            print(f"new benchmark {key}: {pr_mean:.0f} ns (no baseline)")
            continue
        base_mean = mean_ns(base[key])
        if base_mean == 0:
            print(f"skip {key}: baseline mean is 0")
            continue
        delta = (pr_mean - base_mean) / base_mean
        compared += 1
        status = "FAIL" if delta > limit else "ok"
        print(
            f"{status} {key}: {delta:+.2%} "
            f"(base {base_mean:.0f} ns, pr {pr_mean:.0f} ns)"
        )
        if delta > limit:
            failed = True
    print(f"compared {compared} benchmark(s); limit {limit:.0%}")
    return 1 if failed else 0


def self_test() -> int:
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)

        def write(tree: str, baseline: str, name: str, mean: float) -> None:
            path = root / tree / "criterion" / name / baseline / "estimates.json"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(
                json.dumps({"mean": {"point_estimate": mean}}),
                encoding="utf-8",
            )

        write("base-target", "base", "parse", 100.0)
        write("pr-target", "pr", "parse", 104.0)
        write("pr-target", "pr", "fresh", 50.0)
        if compare(root / "base-target", root / "pr-target", 0.05) != 0:
            print("self-test: 4% regression should pass", file=sys.stderr)
            return 1
        write("pr-target", "pr", "parse", 106.0)
        if compare(root / "base-target", root / "pr-target", 0.05) != 1:
            print("self-test: 6% regression should fail", file=sys.stderr)
            return 1
    print("self-test ok")
    return 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", type=Path)
    parser.add_argument("--pr", type=Path)
    parser.add_argument("--limit", type=float, default=0.05)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args(argv)
    if args.self_test:
        return self_test()
    if args.base is None or args.pr is None:
        parser.error("--base and --pr are required")
    return compare(args.base, args.pr, args.limit)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
