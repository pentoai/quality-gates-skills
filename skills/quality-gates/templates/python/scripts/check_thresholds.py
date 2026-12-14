"""Fail a pull request that loosens a quality-gate threshold.

Compares each threshold in the working tree with the same key at a base ref
(`git show <base>:<file>`), so a change cannot raise a limit in the same pull request that
breaks it.

Usage: python scripts/check_thresholds.py --base <ref> [--allow-loosen]

| File               | Key                                                | Direction |
| ------------------ | -------------------------------------------------- | --------- |
| `pyproject.toml`   | `[tool.complexipy] max-complexity-allowed`         | cap       |
| `pyproject.toml`   | `[tool.ruff.lint.mccabe] max-complexity`           | cap       |
| `pyproject.toml`   | `[tool.coverage.report] fail_under`                | floor     |
| `pyproject.toml`   | `[tool.vulture] min_confidence`                    | cap       |
| `file-length.toml` | `max-lines`                                        | cap       |
| `pr-size.toml`     | `max-lines`                                        | cap       |
| `.github/workflows/verify.yml` | `--fail-under` of each `diff-cover` command | floor |

vulture reports only findings at or above `min_confidence`, so raising it hides dead code:
it is a cap, not a floor. verify.yml is read as text: each diff-cover command's
`--fail-under` is a floor, `diff-cover.fail-under` for the first, `diff-cover#2.fail-under`
for the second.

A cap may only go down and a floor only up; an equal or stricter value passes. A loosened
value, or a key on the base that is gone from the working tree, prints `file key: base ->
head` and exits 1. A config file absent on the base passes with a notice (first adoption). A
config that cannot be parsed, or a base ref that cannot be read, exits 1: never a silent pass.
`--allow-loosen` (set by CI when a person added the `loosen-threshold` label) prints each
change as a GitHub `::warning::` and exits 0.
"""

import re
import subprocess
import sys
import tomllib
from pathlib import Path
from typing import Literal, NamedTuple

Direction = Literal["cap", "floor"]
WORKFLOW = ".github/workflows/verify.yml"


class Threshold(NamedTuple):
    file: str
    table: str  # "" for the root table
    key: str
    direction: Direction


THRESHOLDS = [
    Threshold("pyproject.toml", "tool.complexipy", "max-complexity-allowed", "cap"),
    Threshold("pyproject.toml", "tool.ruff.lint.mccabe", "max-complexity", "cap"),
    Threshold("pyproject.toml", "tool.coverage.report", "fail_under", "floor"),
    Threshold("pyproject.toml", "tool.vulture", "min_confidence", "cap"),
    Threshold("file-length.toml", "", "max-lines", "cap"),
    Threshold("pr-size.toml", "", "max-lines", "cap"),
]

DIFF_COVER = re.compile(
    r"""\bdiff-cover\b[^\n]*?--fail-under(?:=|\s+)["']?([^\s"';]*)"""
)


class CheckError(Exception):
    pass


def git(*args: str) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            ["git", *args], capture_output=True, text=True, check=False
        )
    except OSError as error:
        raise CheckError(f"git cannot be run ({error})") from error


def require_base(base: str) -> None:
    if git("rev-parse", "--verify", "--quiet", f"{base}^{{commit}}").returncode != 0:
        raise CheckError(
            f"base ref {base} cannot be read; fetch it first "
            "(actions/checkout fetch-depth: 0)"
        )


def at_base(base: str, file: str) -> str | None:
    """The file's text at `base`, or None when the base has no such file."""
    if git("cat-file", "-e", f"{base}:./{file}").returncode != 0:
        return None
    shown = git("show", f"{base}:./{file}")
    if shown.returncode != 0:
        raise CheckError(f"{file}: cannot be read at {base}")
    return shown.stdout


def diff_cover_floors(text: str) -> dict[str, object]:
    """The `--fail-under` of each diff-cover command, `\\` continuations joined.

    Each is its own floor: `diff-cover.fail-under` for the first, `diff-cover#2.fail-under`
    for the second (a repo with both languages runs one per job), and so on.
    """
    floors: dict[str, object] = {}
    for n, raw in enumerate(DIFF_COVER.findall(re.sub(r"\\\r?\n", " ", text)), 1):
        key = "diff-cover.fail-under" if n == 1 else f"diff-cover#{n}.fail-under"
        try:
            floors[key] = float(raw)
        except ValueError:
            floors[key] = raw  # value_of reports it as not a number
    return floors


def parse(file: str, text: str, side: str) -> dict[str, object]:
    if file == WORKFLOW:
        return diff_cover_floors(text)
    try:
        return tomllib.loads(text)
    except tomllib.TOMLDecodeError as error:
        raise CheckError(f"{file}: unparseable ({side}: {error})") from error


def value_of(doc: dict[str, object], threshold: Threshold, side: str) -> float | None:
    parts = threshold.table.split(".") if threshold.table else []
    node: object = doc
    for part in [*parts, threshold.key]:
        node = node.get(part) if isinstance(node, dict) else None
    if node is None:
        return None
    if isinstance(node, bool) or not isinstance(node, int | float):
        raise CheckError(
            f"{threshold.file}: unparseable ({side}: {threshold.key} is not a number)"
        )
    return node


def name(threshold: Threshold) -> str:
    return f"{threshold.table}.{threshold.key}" if threshold.table else threshold.key


def thresholds_of(file: str, old: dict[str, object]) -> list[Threshold]:
    """The thresholds of one file; the workflow has one floor per diff-cover command."""
    if file == WORKFLOW:
        return [Threshold(WORKFLOW, "", key, "floor") for key in old]
    return [t for t in THRESHOLDS if t.file == file]


def loosened(base: str) -> list[str]:
    changes: list[str] = []
    files = [*dict.fromkeys(threshold.file for threshold in THRESHOLDS), WORKFLOW]
    for file in files:
        before = at_base(base, file)
        if before is None:
            if Path(file).exists():
                print(
                    f"check_thresholds: {file} is not on {base}; first adoption, "
                    "nothing to compare."
                )
            continue
        old = parse(file, before, base)
        path = Path(file)
        # Bytes, not read_text: tomllib wants the file's exact text.
        new = (
            parse(file, path.read_bytes().decode("utf-8"), "working tree")
            if path.exists()
            else {}
        )
        for threshold in thresholds_of(file, old):
            was = value_of(old, threshold, base)
            if was is None:
                continue
            now = value_of(new, threshold, "working tree")
            looser = now is None or (
                now > was if threshold.direction == "cap" else now < was
            )
            if looser:
                shown = "(removed)" if now is None else f"{now:g}"
                changes.append(f"{file} {name(threshold)}: {was:g} -> {shown}")
    return changes


def parse_args(argv: list[str]) -> tuple[str, bool]:
    base = argv[argv.index("--base") + 1] if "--base" in argv[:-1] else ""
    if not base or base.startswith("--"):
        raise CheckError(
            "no base ref; usage: python scripts/check_thresholds.py --base <ref> "
            "[--allow-loosen]"
        )
    return base, "--allow-loosen" in argv


def main(argv: list[str]) -> int:
    base, allow_loosen = parse_args(argv)
    require_base(base)
    changes = loosened(base)
    if not changes:
        print(f"check_thresholds: no threshold is looser than on {base}.")
        return 0
    if allow_loosen:
        for change in changes:
            print(f"::warning::{change}")
        print(
            "check_thresholds: loosened, allowed by the loosen-threshold label a "
            "person added."
        )
        return 0
    print("\n".join(changes))
    print(
        "check_thresholds: a threshold was loosened. Fix the code, not the gate; only a "
        "person may add the loosen-threshold label to allow it.",
        file=sys.stderr,
    )
    return 1


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except CheckError as error:
        print(f"check_thresholds: {error}", file=sys.stderr)
        sys.exit(1)
