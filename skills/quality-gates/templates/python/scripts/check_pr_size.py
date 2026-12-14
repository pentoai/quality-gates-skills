"""Fail a pull request that changes more lines than `max-lines` in pr-size.toml.

A large agent-generated pull request cannot be reviewed, so the agent splits the change into
pull requests that each do one thing. A change exactly at the limit passes.

Usage: python scripts/check_pr_size.py --base <ref> [--allow-large]

It counts added plus deleted lines (`git diff --numstat -M <base>...HEAD`), so a pure rename
counts 0 and a binary file counts 0. Lockfiles (`LOCKFILES` below, in any folder) never count,
and neither does a path that matches an `exclude` glob in pr-size.toml (generated code). Globs
take `*`, `**`, `?` and `{a,b}`; a path is relative to the repo root.

Exit 1 prints the total, the limit and the largest files. `--allow-large` (set by CI when a
person added the `large-pr` label) prints the same as a GitHub `::warning::` and exits 0. A
pr-size.toml absent on the base passes with a notice (first adoption: the pull request that
adds the gates is large by nature). Exit 2 means pr-size.toml, the base ref or git could not
be read: never a silent pass.
"""

import re
import subprocess
import sys
import tomllib
from pathlib import Path
from typing import NamedTuple

CONFIG = Path("pr-size.toml")
LOCKFILES = {
    "pnpm-lock.yaml",
    "package-lock.json",
    "npm-shrinkwrap.json",
    "yarn.lock",
    "bun.lock",
    "bun.lockb",
    "uv.lock",
    "poetry.lock",
    "Pipfile.lock",
    "pdm.lock",
}
FIX = (
    "Split the change into smaller pull requests that each do one thing. Never raise "
    "max-lines in pr-size.toml or exclude source files to pass; only a person may add the "
    "large-pr label."
)


# The glob syntax of check_file_length.py: `**` crosses folders, `*` and `?` stay inside one.
GLOB = {"**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]"}
GLOB |= {"{": "(?:", "}": ")", ",": "|"}
GLOB_TOKEN = re.compile(r"\*\*/|\*\*|[*?{},]")


class PrSizeError(Exception):
    pass


class Change(NamedTuple):
    path: str
    lines: int


def read_config() -> tuple[int, list[str]]:
    try:
        config = tomllib.loads(CONFIG.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError) as error:
        raise PrSizeError(f"{CONFIG}: cannot be read as TOML ({error})") from error
    limit, exclude = config.get("max-lines"), config.get("exclude")
    if isinstance(limit, bool) or not isinstance(limit, int):
        raise PrSizeError(f"{CONFIG}: max-lines is not a whole number")
    if not isinstance(exclude, list) or not all(isinstance(g, str) for g in exclude):
        raise PrSizeError(f"{CONFIG}: exclude must be a list of globs")
    return limit, exclude


def glob_regex(glob: str) -> re.Pattern[str]:
    parts, at = [], 0
    for token in GLOB_TOKEN.finditer(glob):
        parts += [re.escape(glob[at : token.start()]), GLOB[token.group()]]
        at = token.end()
    return re.compile("".join([*parts, re.escape(glob[at:])]) + r"\Z")


def git(*args: str) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            ["git", *args], capture_output=True, text=True, check=False
        )
    except OSError as error:
        raise PrSizeError(f"git cannot be run ({error})") from error


def require_base(base: str) -> None:
    if git("rev-parse", "--verify", "--quiet", f"{base}^{{commit}}").returncode != 0:
        raise PrSizeError(
            f"base ref {base} cannot be read; fetch it first "
            "(actions/checkout fetch-depth: 0)"
        )


def changes(base: str) -> list[Change]:
    """Each changed file with its added plus deleted lines.

    With `-z`, an entry is `added\\tdeleted\\tpath\\0`, or `added\\tdeleted\\t\\0from\\0to\\0`
    for a rename; a binary file shows `-` for both counts.
    """
    result = git("diff", "--numstat", "-z", "-M", f"{base}...HEAD")
    if result.returncode != 0:
        raise PrSizeError(f"git diff against {base} failed")
    fields = iter(result.stdout.split("\0"))
    found: list[Change] = []
    for field in fields:
        added, _, rest = field.partition("\t")
        deleted, _, path = rest.partition("\t")
        if not added:
            continue
        if not path:  # a rename: the next two fields are the old and new paths
            next(fields, "")
            path = next(fields, "")
        lines = sum(int(n) for n in (added, deleted) if n.isdigit())
        found.append(Change(path, lines))
    return found


def is_excluded(path: str, globs: list[re.Pattern[str]]) -> bool:
    return path.rsplit("/", 1)[-1] in LOCKFILES or any(g.match(path) for g in globs)


def report(counted: list[Change], total: int, limit: int) -> list[str]:
    largest = sorted(counted, key=lambda change: (-change.lines, change.path))[:10]
    head = f"pr-size: {total} changed lines in {len(counted)} file(s), over the limit"
    return [
        f"{head} of {limit}. Largest:",
        *(f"  {change.path}: {change.lines} lines" for change in largest),
    ]


def parse_args(argv: list[str]) -> tuple[str, bool]:
    base = argv[argv.index("--base") + 1] if "--base" in argv[:-1] else ""
    if not base or base.startswith("--"):
        raise PrSizeError(
            "no base ref; usage: python scripts/check_pr_size.py --base <ref> "
            "[--allow-large]"
        )
    return base, "--allow-large" in argv


def main(argv: list[str]) -> int:
    base, allow_large = parse_args(argv)
    require_base(base)
    if git("cat-file", "-e", f"{base}:./{CONFIG}").returncode != 0:
        print(
            f"pr-size: {CONFIG} is not on {base}; first adoption, nothing to compare."
        )
        return 0
    limit, exclude = read_config()
    globs = [glob_regex(glob) for glob in exclude]
    every = changes(base)
    counted = [change for change in every if not is_excluded(change.path, globs)]
    total = sum(change.lines for change in counted)
    if total <= limit:
        print(
            f"pr-size: {total} changed lines in {len(counted)} file(s) "
            f"({len(every) - len(counted)} excluded), limit {limit}."
        )
        return 0
    lines = report(counted, total, limit)
    if allow_large:
        print(f"::warning::{lines[0]}")
        print("pr-size: over the limit, allowed by the large-pr label a person added.")
        return 0
    print("\n".join([*lines, FIX]), file=sys.stderr)
    return 1


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except PrSizeError as error:
        print(f"pr-size: {error}", file=sys.stderr)
        sys.exit(2)
