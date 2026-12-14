"""Run mutmut on the source files changed since a base ref and fail under a minimum score.

Optional mutation testing gate. It is slow, so it runs from .github/workflows/mutation.yml
(weekly and on demand), never from pre-commit or verify.yml.

Usage: python scripts/check_mutation_score.py (--base <ref> | --all)

`--base` mutates only the `.py` files under `[tool.mutmut] source_paths` that changed between
<ref> and HEAD (test files are skipped). `--all` mutates everything mutmut would, which is
how the starting score is measured (calibration.md, "Mutation score").

The score is the share of mutants the tests detect: killed and timed-out mutants over those
plus survived mutants and mutants no test runs (`no tests`). Skipped, suspicious and
segfaulting mutants are left out, as Stryker leaves out errors. The minimum is
`[tool.mutation-score] min-score` in pyproject.toml.

Exits 0 when the score is at or above the minimum, or when no changed file has a mutant;
1 when it is below, with each surviving mutant (`mutmut show <name>` prints the change);
2 when pyproject.toml, git or mutmut fails, or a mutant is left unchecked: never a silent
pass.
"""

import argparse
import fnmatch
import re
import subprocess
import sys
import tomllib
from collections import Counter
from pathlib import Path

PYPROJECT = Path("pyproject.toml")
DETECTED = ("killed", "timeout")
UNDETECTED = ("survived", "no tests")
RESULT_LINE = re.compile(r"^\s+(\S+): (.+?)\s*$")


class GateError(Exception):
    """A tool or config failure: the score cannot be trusted."""


def read_config() -> tuple[float, list[str]]:
    """The minimum score and mutmut's source paths from pyproject.toml."""
    try:
        data = tomllib.loads(PYPROJECT.read_text(encoding="utf-8"))
    except (OSError, tomllib.TOMLDecodeError) as error:
        raise GateError(f"{PYPROJECT}: {error}") from error
    tool = data.get("tool", {})
    minimum = tool.get("mutation-score", {}).get("min-score")
    if isinstance(minimum, bool) or not isinstance(minimum, int | float):
        raise GateError(
            f"{PYPROJECT}: [tool.mutation-score] min-score is missing or not a number"
        )
    paths = tool.get("mutmut", {}).get("source_paths", ["src/"])
    if not isinstance(paths, list) or not all(isinstance(p, str) for p in paths):
        raise GateError(
            f"{PYPROJECT}: [tool.mutmut] source_paths is not a list of paths"
        )
    return float(minimum), paths


def is_test_file(path: str) -> bool:
    parts = Path(path).parts
    name = parts[-1]
    return (
        "tests" in parts
        or "test" in parts
        or name.startswith("test_")
        or name.endswith("_test.py")
        or name == "conftest.py"
    )


def changed_files(base: str, source_paths: list[str]) -> list[str]:
    """Source `.py` files added, modified or renamed between `base` and HEAD."""
    command = [
        "git",
        "diff",
        "--name-only",
        "--diff-filter=AMR",
        base,
        "HEAD",
        "--",
        *source_paths,
    ]
    result = subprocess.run(command, capture_output=True, text=True, check=False)
    if result.returncode != 0:
        raise GateError(f"git diff against {base} failed: {result.stderr.strip()}")
    files = [line for line in result.stdout.splitlines() if line.endswith(".py")]
    return [path for path in files if not is_test_file(path)]


def mutant_patterns(path: str) -> list[str]:
    """mutmut's names for a file's mutants: `pkg.mod.x_func__mutmut_1`, `pkg.mod.xǁCǁm__mutmut_1`.

    mutmut drops a leading `src.` and the `__init__` module from the name.
    """
    module = path.removesuffix(".py").replace("/", ".")
    module = module.removeprefix("src.").removesuffix(".__init__")
    return [f"{module}.x_*", f"{module}.xǁ*"]


def run_mutmut(patterns: list[str]) -> int:
    """Run mutmut on the mutants matching `patterns` (all when empty); its output streams."""
    try:
        return subprocess.run(["mutmut", "run", *patterns], check=False).returncode
    except FileNotFoundError as error:
        raise GateError(
            "mutmut is not installed: run with `uv run --group mutation`"
        ) from error


def results() -> dict[str, str]:
    """Every mutant mutmut knows with its status, from `mutmut results --all true`."""
    try:
        result = subprocess.run(
            ["mutmut", "results", "--all", "true"],
            capture_output=True,
            text=True,
            check=False,
        )
    except FileNotFoundError as error:
        raise GateError(
            "mutmut is not installed: run with `uv run --group mutation`"
        ) from error
    if result.returncode != 0:
        raise GateError(f"mutmut results failed: {result.stderr.strip()}")
    found = (RESULT_LINE.match(line) for line in result.stdout.splitlines())
    return {match[1]: match[2] for match in found if match}


def matching(statuses: dict[str, str], patterns: list[str]) -> dict[str, str]:
    if not patterns:
        return statuses
    return {
        name: status
        for name, status in statuses.items()
        if any(fnmatch.fnmatchcase(name, pattern) for pattern in patterns)
    }


def score(statuses: dict[str, str]) -> tuple[float | None, int, int]:
    """The score in percent (None when no mutant counts), detected and counted mutants."""
    counts = Counter(statuses.values())
    detected = sum(counts[status] for status in DETECTED)
    counted = detected + sum(counts[status] for status in UNDETECTED)
    return (100 * detected / counted if counted else None), detected, counted


def mutate(patterns: list[str], scope: str) -> dict[str, str] | None:
    """Run mutmut and return the statuses in scope; None when the scope has no mutant."""
    exit_code = run_mutmut(patterns)
    known = results()
    mine = matching(known, patterns)
    if not mine:
        if exit_code != 0 and not known:
            raise GateError(f"mutmut run exited {exit_code} before generating mutants")
        # mutmut exits 1 when a name filter matches nothing: the files hold no mutable code.
        print(f"No mutants in {scope}; nothing to score.")
        return None
    if exit_code != 0:
        raise GateError(f"mutmut run exited {exit_code}")
    unchecked = sorted(name for name, status in mine.items() if status == "not checked")
    if unchecked:
        raise GateError(
            f"{len(unchecked)} mutant(s) were not checked, first {unchecked[0]}"
        )
    return mine


def check(base: str | None) -> int:
    minimum, source_paths = read_config()
    if base is None:
        patterns: list[str] = []
        scope = "the source paths"
    else:
        files = changed_files(base, source_paths)
        if not files:
            print(
                f"No source file under {', '.join(source_paths)} changed since {base}."
            )
            return 0
        print("Mutating:", *files, sep="\n  ", flush=True)
        patterns = [pattern for path in files for pattern in mutant_patterns(path)]
        scope = "the changed files"
    statuses = mutate(patterns, scope)
    if statuses is None:
        return 0
    value, detected, counted = score(statuses)
    if value is None:
        print(
            f"No mutant in {scope} was tested (all skipped or suspicious); nothing to score."
        )
        return 0
    summary = f"mutation score {value:.1f}% ({detected} of {counted} detected), min-score {minimum:g}"
    if value >= minimum:
        print(f"check-mutation-score: {summary}")
        return 0
    print(f"check-mutation-score: {summary}", file=sys.stderr)
    for name, status in sorted(statuses.items()):
        if status in UNDETECTED:
            print(f"  {name}: {status}", file=sys.stderr)
    print(
        "Add tests that fail for these changes; `mutmut show <name>` prints each.",
        file=sys.stderr,
    )
    return 1


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    scope = parser.add_mutually_exclusive_group(required=True)
    scope.add_argument(
        "--base", help="mutate the source files changed since this git ref"
    )
    scope.add_argument("--all", action="store_true", help="mutate every source file")
    args = parser.parse_args(argv)
    try:
        return check(None if args.all else args.base)
    except GateError as error:
        print(f"check-mutation-score: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
