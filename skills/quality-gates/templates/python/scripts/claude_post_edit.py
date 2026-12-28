"""Optional Claude Code `PostToolUse` hook: format and lint the file the agent just edited.

The agent hears about a finding now and not at commit time, many edits later. Formatter and
linter only; types, tests and metrics stay in the pre-commit hooks and CI.

Claude Code sends the tool call as JSON on stdin. Exit codes follow its hook contract: 0 is
silent (clean, fixed, not our file, or uv or ruff is not installed), 2 feeds stderr back to the
agent (findings that `ruff check --fix` could not fix), and 1 shows stderr to the person without
stopping the agent (the payload could not be read).

Standard library only, and run with `python3` rather than `uv run`, so that it can say when uv
is the missing tool.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

# The project is the folder above `scripts/`, wherever the agent's shell happens to be.
ROOT = Path(__file__).resolve().parent.parent

# `--no-sync`: an edit must not change the environment or uv.lock.
RUFF = ["uv", "run", "--no-sync", "ruff"]
# `--force-exclude`: a path given by name skips `extend-exclude` otherwise. F401 is reported,
# not fixed: agents add an import in one edit and use it in the next, and deleting it in
# between breaks the second edit.
CHECK = ["check", "--force-exclude", "--extend-unfixable", "F401"]
FORMAT = ["format", "--force-exclude"]
RUFF_MISSING = re.compile(r"Failed to spawn: `?ruff\b")


def edited_path(payload: object) -> str | None:
    tool_input = payload.get("tool_input") if isinstance(payload, dict) else None
    path = tool_input.get("file_path") if isinstance(tool_input, dict) else None
    return path if isinstance(path, str) else None


def source_file(path: str) -> str | None:
    """The edited file relative to the project; None when it is not one Ruff should see."""
    full = (ROOT / path).resolve()
    if full.suffix != ".py" or not full.is_file() or not full.is_relative_to(ROOT):
        return None
    return str(full.relative_to(ROOT))


def ruff(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [*RUFF, *args], cwd=ROOT, capture_output=True, text=True, check=False
    )


def skip(tool: str) -> int:
    print(f"claude-post-edit: {tool} is not installed; skipped", file=sys.stderr)
    return 0


def main() -> int:
    try:
        payload = json.load(sys.stdin)
    except ValueError as error:
        print(
            f"claude-post-edit: cannot read the hook payload ({error})", file=sys.stderr
        )
        return 1
    path = edited_path(payload)
    file = None if path is None else source_file(path)
    if file is None:
        return 0

    if shutil.which("uv") is None:
        return skip("uv")
    result = ruff(*CHECK, "--fix", "--", file)
    if RUFF_MISSING.search(result.stderr):
        return skip("ruff")
    formatted = ruff(*FORMAT, "--", file)
    if result.returncode != 0:
        # Again, after the formatter, so the line numbers match the file on disk.
        result = ruff(*CHECK, "--no-fix", "--", file)
    if result.returncode == 0:
        result = formatted
    if result.returncode == 0:
        return 0
    print(f"claude-post-edit: fix what ruff reports in {file}:", file=sys.stderr)
    print(f"{result.stdout}{result.stderr}".strip(), file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
