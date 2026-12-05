"""Tighten the complexipy limit and the coverage floor in pyproject.toml to what the code
measures today.

`max-complexity-allowed` in `[tool.complexipy]` only goes down, to the highest cognitive
complexity complexipy reports; `fail_under` in `[tool.coverage.report]` only goes up, to the
total coverage rounded down to a whole percent. A value already at or past the measured one is
left byte-for-byte alone. Run `uv run pytest` first, so `.coverage` holds this run's data, then
`uv run python scripts/metrics_ratchet.py`.

Both measurements are taken before pyproject.toml is read for writing, so a failure changes
nothing. Exit code 2 means a measurement or pyproject.toml could not be read; the message
names it.
"""

import json
import math
import re
import subprocess
import sys
import tomllib
from collections.abc import Callable
from pathlib import Path

PYPROJECT = Path("pyproject.toml")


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
    """The offsets of a TOML table's body, from its header to the next header."""
    headers = [m for m in HEADER.finditer(text) if starts_statement(text, m.start())]
    for i, header in enumerate(headers):
        if header[1] == table:
            following = headers[i + 1].start() if i + 1 < len(headers) else len(text)
            return header.end(), following
    return None


def configured(parsed: dict[str, object], table: str, key: str) -> object:
    value: object = parsed
    for part in [*table.split("."), key]:
        value = value.get(part) if isinstance(value, dict) else None
    return value


def tighten(
    text: str,
    table: str,
    key: str,
    measured: int,
    stricter: Callable[[float, int], bool],
) -> tuple[str, str | None]:
    """Rewrite `key` in `table` to `measured` when that is stricter; keep every other byte."""
    value = configured(tomllib.loads(text), table, key)
    if value is None:
        warn(f"no {key} in [{table}]; skipped")
        return text, None
    if isinstance(value, bool) or not isinstance(value, int | float):
        raise RatchetError(f"pyproject.toml: {key} is not a number")
    span = table_span(text, table)
    pattern = re.compile(
        rf"^([ \t]*{re.escape(key)}[ \t]*=[ \t]*)([^\s#]+)", re.MULTILINE
    )
    match = pattern.search(text, *span) if span else None
    if not match or not same_number(match[2], value):
        warn(
            f"{key} in [{table}] is not a plain `{key} = <number>` line; edit it by hand"
        )
        return text, None
    if not stricter(value, measured):
        return text, None
    new_text = text[: match.start(2)] + str(measured) + text[match.end(2) :]
    return new_text, f"pyproject.toml: {key} {match[2]} -> {measured}"


def same_number(token: str, value: float) -> bool:
    """Whether the matched token is the value tomllib parsed, so the regex found the key."""
    try:
        return float(token) == value
    except ValueError:
        return False


def warn(message: str) -> None:
    print(f"metrics_ratchet: pyproject.toml: {message}", file=sys.stderr)


def lower(old: float, now: int) -> bool:
    return now < old


def higher(old: float, now: int) -> bool:
    return now > old


def main() -> None:
    complexity = measured_complexity()
    coverage = measured_coverage()
    try:
        # Bytes, not read_text: newline translation would rewrite CRLF line endings.
        text = PYPROJECT.read_bytes().decode("utf-8")
        tomllib.loads(text)
    except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError) as error:
        raise RatchetError(
            f"pyproject.toml: cannot be read as TOML ({error})"
        ) from error
    text, cx = tighten(
        text, "tool.complexipy", "max-complexity-allowed", complexity, lower
    )
    text, cov = tighten(text, "tool.coverage.report", "fail_under", coverage, higher)
    changes = [change for change in (cx, cov) if change]
    if not changes:
        print(
            "metrics_ratchet: nothing changed; no threshold was looser than the code."
        )
        return
    PYPROJECT.write_bytes(text.encode("utf-8"))
    print("\n".join(changes))


if __name__ == "__main__":
    try:
        main()
    except RatchetError as error:
        print(f"metrics_ratchet: {error}", file=sys.stderr)
        sys.exit(2)
