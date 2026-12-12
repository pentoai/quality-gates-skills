"""Refuse a TODO, FIXME, XXX or HACK comment that does not name the issue tracking it.

The reference goes on the same line, as `#123` or an `http(s)://` link: `# TODO(#123): retry`.
Agents leave untracked stubs that nobody picks up; a reference makes each one somebody's.
Only `#` comments count (read with `tokenize`), so a tag inside a string or docstring is
left alone.

The files are the Python files git knows (tracked, plus untracked files that are not
ignored), test files included, outside generated code (migrations, protobuf stubs,
`_generated`), virtualenvs, build output and installed agent skills.

Run by the `todo-check` pre-commit hook: `uv run python scripts/check_todos.py`. Exit 1 prints
`path:line` for each comment without a reference; exit 2 means git or a file could not be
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


def offences(path: str) -> Iterator[tuple[int, str]]:
    try:
        source = Path(path).read_text(encoding="utf-8")
        tokens = list(tokenize.generate_tokens(io.StringIO(source).readline))
    except (OSError, UnicodeDecodeError, SyntaxError, tokenize.TokenError) as error:
        raise TodoCheckError(f"{path}: cannot be read ({error})") from error
    for token in tokens:
        text = token.string
        if (
            token.type == tokenize.COMMENT
            and TAG.search(text)
            and not REFERENCE.search(text)
        ):
            yield token.start[0], text.strip()


def main() -> int:
    try:
        files = git_files()
        found = [(path, *offence) for path in files for offence in offences(path)]
    except TodoCheckError as error:
        print(f"todo-check: {error}", file=sys.stderr)
        return 2
    if not found:
        print(
            f"todo-check: {len(files)} file(s) checked, every tagged comment names an issue."
        )
        return 0
    print(f"todo-check: {len(found)} comment(s) without an issue reference:")
    for path, line, text in found:
        print(f"  {path}:{line}: {text}")
    print(FIX)
    return 1


if __name__ == "__main__":
    sys.exit(main())
