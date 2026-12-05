"""Tighten the complexipy limit and the coverage floor in pyproject.toml, and the file-length
limit in file-length.toml, to what the code measures today.

`max-complexity-allowed` in `[tool.complexipy]` only goes down, to the highest cognitive
complexity complexipy reports; `fail_under` in `[tool.coverage.report]` only goes up, to the
total coverage rounded down to a whole percent; `max-lines` in file-length.toml only goes
down, to the longest file `scripts/check_file_length.py` checks. A value already at or past
the measured one is left byte-for-byte alone. Run `uv run pytest` first, so `.coverage` holds
this run's data, then `uv run python scripts/metrics_ratchet.py`.

Every measurement is taken before a config is read for writing, so a failure changes
nothing. Exit code 2 means a measurement or a config could not be read; the message names it.
"""

import json
import math
import re
import subprocess
import sys
import tomllib
from collections.abc import Callable
from pathlib import Path
from typing import NamedTuple

PYPROJECT = Path("pyproject.toml")
FILE_LENGTH = Path("file-length.toml")


class RatchetError(Exception):
    pass


def run_json(what: str, command: list[str]) -> object:
    """Run a tool and parse its stdout as JSON. complexipy exits 1 when a function is over the
    limit and still prints the full report, so the exit code is not the test; the output is."""
    try:
        result = subprocess.run(command, capture_output=True, text=True, check=False)
    except OSError as error:
        raise RatchetError(f"{what}: `{command[0]}` cannot be run ({error})") from error
    try:
        return json.loads(result.stdout)
    except json.JSONDecodeError as error:
        detail = (result.stderr + result.stdout).strip()[:200] or "no output"
        raise RatchetError(f"{what}: missing or not JSON ({detail})") from error


def measured_complexity() -> int:
    what = "measured max complexity (complexipy report)"
    report = run_json(
        what, ["complexipy", "--output-format", "json", "--output", "-", "--quiet"]
    )
    entries = report if isinstance(report, list) else []
    scores: list[int | float] = [
        entry["complexity"]
        for entry in entries
        if isinstance(entry, dict) and isinstance(entry.get("complexity"), int | float)
    ]
    if not scores:
        raise RatchetError(f"{what}: has no function complexities")
    return math.ceil(max(scores))


def measured_coverage() -> int:
    what = "measured coverage (coverage report)"
    # `--fail-under=0`: below `fail_under`, coverage appends "Coverage failure: ..." to the
    # JSON on stdout. The ratchet must still read the total, to leave the floor alone.
    report = run_json(what, ["coverage", "json", "-q", "-o", "-", "--fail-under=0"])
    totals = report.get("totals") if isinstance(report, dict) else None
    percent = totals.get("percent_covered") if isinstance(totals, dict) else None
    if not isinstance(percent, int | float):
        raise RatchetError(f"{what}: has no totals.percent_covered")
    return math.floor(percent)


def measured_file_length() -> int:
    what = "measured longest file (check_file_length.py report)"
    script = str(Path("scripts", "check_file_length.py"))
    report = run_json(what, [sys.executable, script, "--json"])
    files = report.get("files") if isinstance(report, dict) else None
    lines: list[int] = [
        entry["lines"]
        for entry in files or []
        if isinstance(entry, dict) and isinstance(entry.get("lines"), int)
    ]
    if not lines:
        raise RatchetError(f"{what}: has no files")
    return max(lines)


HEADER = re.compile(
    r"^[ \t]*\[\[?[ \t]*([^\[\]\r\n]+?)[ \t]*\]\]?[ \t]*(?:#.*)?\r?$", re.MULTILINE
)


def starts_statement(text: str, pos: int) -> bool:
    """Whether `pos` is between two TOML statements: the text before it parses on its own.
    A line inside a multi-line array or string fails that, however much it looks like a
    header."""
    try:
        tomllib.loads(text[:pos])
    except tomllib.TOMLDecodeError:
        return False
    return True


def table_span(text: str, table: str) -> tuple[int, int] | None:
    """The offsets of a TOML table's body, from its header to the next header. The root
    table, `""`, runs from the start of the file to the first header."""
    headers = [m for m in HEADER.finditer(text) if starts_statement(text, m.start())]
    if not table:
        return 0, headers[0].start() if headers else len(text)
    for i, header in enumerate(headers):
        if header[1] == table:
            following = headers[i + 1].start() if i + 1 < len(headers) else len(text)
            return header.end(), following
    return None


def configured(parsed: dict[str, object], table: str, key: str) -> object:
    value: object = parsed
    for part in [*table.split("."), key] if table else [key]:
        value = value.get(part) if isinstance(value, dict) else None
    return value


class Threshold(NamedTuple):
    table: str  # "" for the root table
    key: str
    measured: int
    stricter: Callable[[float, int], bool]


def tighten(config: Path, text: str, threshold: Threshold) -> tuple[str, str | None]:
    """Rewrite `key` in `table` to `measured` when that is stricter; keep every other byte."""
    table, key, measured, stricter = threshold
    value = configured(tomllib.loads(text), table, key)
    where = f" in [{table}]" if table else ""
    if value is None:
        warn(config, f"no {key}{where}; skipped")
        return text, None
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise RatchetError(f"{config}: {key} is not a number")
    span = table_span(text, table)
    pattern = re.compile(
        rf"^([ \t]*{re.escape(key)}[ \t]*=[ \t]*)([^\s#]+)", re.MULTILINE
    )
    match = pattern.search(text, *span) if span else None
    if not match or not same_number(match[2], value):
        warn(
            config,
            f"{key}{where} is not a plain `{key} = <number>` line; edit it by hand",
        )
        return text, None
    if not stricter(value, measured):
        return text, None
    new_text = text[: match.start(2)] + str(measured) + text[match.end(2) :]
    return new_text, f"{config}: {key} {match[2]} -> {measured}"


def same_number(token: str, value: float) -> bool:
    """Whether the matched token is the value tomllib parsed, so the regex found the key."""
    try:
        return float(token) == value
    except ValueError:
        return False


def warn(config: Path, message: str) -> None:
    print(f"metrics_ratchet: {config}: {message}", file=sys.stderr)


def lower(old: float, now: int) -> bool:
    return now < old


def higher(old: float, now: int) -> bool:
    return now > old


def read_toml(config: Path) -> str:
    try:
        # Bytes, not read_text: newline translation would rewrite CRLF line endings.
        text = config.read_bytes().decode("utf-8")
        tomllib.loads(text)
    except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError) as error:
        raise RatchetError(f"{config}: cannot be read as TOML ({error})") from error
    return text


def main() -> None:
    complexity = measured_complexity()
    coverage = measured_coverage()
    longest = measured_file_length()
    plan = {
        PYPROJECT: [
            Threshold("tool.complexipy", "max-complexity-allowed", complexity, lower),
            Threshold("tool.coverage.report", "fail_under", coverage, higher),
        ],
        FILE_LENGTH: [Threshold("", "max-lines", longest, lower)],
    }
    texts = {config: read_toml(config) for config in plan}
    edits: dict[Path, str] = {}
    changes: list[str] = []
    for config, thresholds in plan.items():
        text = texts[config]
        for threshold in thresholds:
            text, change = tighten(config, text, threshold)
            changes += [change] if change else []
        if text != texts[config]:
            edits[config] = text
    if not changes:
        print(
            "metrics_ratchet: nothing changed; no threshold was looser than the code."
        )
        return
    for config, text in edits.items():
        config.write_bytes(text.encode("utf-8"))
    print("\n".join(changes))


if __name__ == "__main__":
    try:
        main()
    except RatchetError as error:
        print(f"metrics_ratchet: {error}", file=sys.stderr)
        sys.exit(2)
