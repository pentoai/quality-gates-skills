"""Refuse a TODO, FIXME, XXX or HACK comment that does not name the issue tracking it.

The reference goes on the same line, as `#123` or an `http(s)://` link: `# TODO(#123): retry`.
Agents leave untracked stubs that nobody picks up; a reference makes each one somebody's.
Only `#` comments count (read with `tokenize`), so a tag inside a string or docstring is
left alone.

The files are the Python files git knows (tracked, plus untracked files that are not
ignored), test files included, outside generated code (migrations, protobuf stubs,
`_generated`), virtualenvs, build output and installed agent skills.

A file `tokenize` cannot read (a syntax error, a stray byte) is not skipped: it is warned
about on stderr and checked line by line from each `#` on, so a broken file never blocks the
other files and never hides a comment. A file that cannot be opened is skipped with a warning.

Run by the `todo-check` pre-commit hook: `uv run python scripts/check_todos.py`. Exit 1 prints
`path:line` for each comment without a reference on stderr; exit 2 means git could not be
read.
"""

import io
import re
import subprocess
import sys
import tokenize
from collections.abc import Iterator
from pathlib import Path

TAGS = ("TODO", "FIXME", "XXX", "HACK")
TAG = re.compile(rf"\b(?:{'|'.join(TAGS)})\b")
REFERENCE = re.compile(r"#\d+|https?://")
SKIPPED_FOLDERS = {
    ".agents",
    ".claude",
    "_generated",
    "generated",
    "migrations",
    ".venv",
    "build",
    "dist",
}
SKIPPED_FILES = re.compile(r"_pb2(_grpc)?\.pyi?\Z")
FIX = (
    "Do the work now, or open an issue and put its number or link on the same line: "
    "`# TODO(#123): ...`. Never reword the tag to pass."
)


class TodoCheckError(Exception):
    pass


def git_files() -> list[str]:
    """Tracked files and untracked ones git does not ignore, so .venv and builds stay out."""
    command = ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"]
    command += ["--", "*.py", "*.pyi"]
    try:
        result = subprocess.run(command, capture_output=True, text=True, check=True)
    except (OSError, subprocess.CalledProcessError) as error:
        raise TodoCheckError(
            "git ls-files failed; run it inside a git repository"
        ) from error
    paths = dict.fromkeys(result.stdout.split("\0"))
    return sorted(path for path in paths if path and checked(path))


def checked(path: str) -> bool:
    parts = Path(path).parts
    return (
        Path(path).is_file()
        and not SKIPPED_FILES.search(path)
        and not SKIPPED_FOLDERS.intersection(parts)
    )


def untracked(text: str) -> bool:
    return bool(TAG.search(text)) and not REFERENCE.search(text)


def comments(source: str) -> Iterator[tuple[int, str]]:
    """`#` comments from `tokenize`, so a `#` or a tag inside a string is left alone."""
    for token in tokenize.generate_tokens(io.StringIO(source).readline):
        if token.type == tokenize.COMMENT:
            yield token.start[0], token.string


def rough_comments(source: str) -> Iterator[tuple[int, str]]:
    """Each line from its first `#` on: may check a string, never misses a comment."""
    for number, line in enumerate(source.splitlines(), start=1):
        if "#" in line:
            yield number, line[line.index("#") :]


def offences(path: str) -> list[tuple[int, str]]:
    try:
        source = Path(path).read_text(encoding="utf-8", errors="replace")
    except OSError as error:
        print(f"todo-check: {path}: skipped, cannot be read ({error})", file=sys.stderr)
        return []
    try:
        found = list(comments(source))
    except (SyntaxError, tokenize.TokenError) as error:
        print(
            f"todo-check: {path}: cannot be tokenized ({error}); checked line by line",
            file=sys.stderr,
        )
        found = list(rough_comments(source))
    return [(line, text.strip()) for line, text in found if untracked(text)]


def main() -> int:
    try:
        files = git_files()
    except TodoCheckError as error:
        print(f"todo-check: {error}", file=sys.stderr)
        return 2
    found = [(path, *offence) for path in files for offence in offences(path)]
    if not found:
        print(
            f"todo-check: {len(files)} file(s) checked, every tagged comment names an issue."
        )
        return 0
    print(
        f"todo-check: {len(found)} comment(s) without an issue reference:",
        file=sys.stderr,
    )
    for path, line, text in found:
        print(f"  {path}:{line}: {text}", file=sys.stderr)
    print(FIX, file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
