"""Refuse a source file that has more lines than `max-lines` in file-length.toml.

Agents append to the file they already have open, so without a limit one module grows until
nobody can read it. A file exactly at the limit passes. The files are the ones git knows
(tracked, plus untracked files that are not ignored) that match an `include` glob and no
`exclude` glob; globs take `*`, `**`, `?` and `{a,b}`.

Run by the `file-length` pre-commit hook: `uv run python scripts/check_file_length.py`. Exit 1
lists each file over the limit with its line count. `--json` prints every checked file with
its count instead and exits 0 (metrics_ratchet.py reads it). Exit 2 means file-length.toml or
git could not be read.
"""

import json
import re
import subprocess
import sys
import tomllib
from pathlib import Path
from typing import TypeGuard

CONFIG = Path("file-length.toml")
FIX = (
    "Split each file by responsibility. Never raise max-lines in file-length.toml or exclude "
    "the file to pass."
)


class FileLengthError(Exception):
    pass


def read_config() -> tuple[int, list[str], list[str]]:
    try:
        config = tomllib.loads(CONFIG.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError) as error:
        raise FileLengthError(f"{CONFIG}: cannot be read as TOML ({error})") from error
    limit = config.get("max-lines")
    include, exclude = config.get("include"), config.get("exclude")
    if isinstance(limit, bool) or not isinstance(limit, int):
        raise FileLengthError(f"{CONFIG}: max-lines is not a whole number")
    if not is_string_list(include) or not is_string_list(exclude):
        raise FileLengthError(f"{CONFIG}: include and exclude must be lists of globs")
    return limit, include, exclude


def is_string_list(value: object) -> TypeGuard[list[str]]:
    return isinstance(value, list) and all(isinstance(item, str) for item in value)


def glob_to_regex(glob: str) -> re.Pattern[str]:
    """A glob as an anchored regex: `**` crosses folders, `*` and `?` stay inside one."""
    tokens = {"**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]"}
    tokens |= {"{": "(?:", "}": ")", ",": "|"}
    parts = re.split(r"(\*\*/|\*\*|[*?{},])", glob)
    return re.compile(
        "".join(tokens.get(part, re.escape(part)) for part in parts) + r"\Z"
    )


def git_files() -> list[str]:
    """Tracked files and untracked ones git does not ignore, so .venv and builds stay out."""
    command = ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"]
    try:
        result = subprocess.run(command, capture_output=True, text=True, check=True)
    except (OSError, subprocess.CalledProcessError) as error:
        raise FileLengthError(
            "git ls-files failed; run it inside a git repository"
        ) from error
    # A file deleted in the working tree is still listed until the deletion is staged.
    paths = dict.fromkeys(result.stdout.split("\0"))
    return [path for path in paths if path and Path(path).is_file()]


def count_lines(path: str) -> int:
    data = Path(path).read_bytes()
    return data.count(b"\n") + (0 if data.endswith(b"\n") or not data else 1)


def measure(include: list[str], exclude: list[str]) -> list[tuple[str, int]]:
    wanted = [glob_to_regex(glob) for glob in include]
    unwanted = [glob_to_regex(glob) for glob in exclude]
    files = [
        (path, count_lines(path))
        for path in git_files()
        if any(g.match(path) for g in wanted)
        and not any(g.match(path) for g in unwanted)
    ]
    return sorted(files, key=lambda file: (-file[1], file[0]))


def main(argv: list[str]) -> int:
    limit, include, exclude = read_config()
    files = measure(include, exclude)
    if "--json" in argv:
        report = [{"path": path, "lines": lines} for path, lines in files]
        print(json.dumps({"max-lines": limit, "files": report}))
        return 0
    over = [(path, lines) for path, lines in files if lines > limit]
    if not over:
        largest = f", largest {files[0][0]} ({files[0][1]})" if files else ""
        print(
            f"file-length: {len(files)} file(s) checked{largest}, limit {limit} lines."
        )
        return 0
    print(f"file-length: {len(over)} file(s) over the limit of {limit} lines:")
    for path, lines in over:
        print(f"  {path}: {lines} lines (limit {limit})")
    print(FIX)
    return 1


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except FileLengthError as error:
        print(f"file-length: {error}", file=sys.stderr)
        sys.exit(2)
