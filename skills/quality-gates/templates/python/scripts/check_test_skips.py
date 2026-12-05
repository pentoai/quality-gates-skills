"""Refuse a pytest skip or xfail that does not say why.

`pytest.mark.skip`, `pytest.mark.skipif` and `pytest.mark.xfail` must carry a non-empty
`reason=`, wherever they appear: as a decorator, in `pytestmark`, or in
`pytest.param(..., marks=...)`. A call to `pytest.skip()` or `pytest.xfail()` must pass its
reason too. A skip without a reason is how a failing test quietly stops running; a skip with
one (a platform the test cannot run on, a bug tracked elsewhere) is allowed.

Run by the `test-skips` pre-commit hook: `uv run python scripts/check_test_skips.py [path ...]`
(default: `tests`). Exit 1 lists every skip without a reason; exit 2 means a file could not be
parsed.
"""

import ast
import sys
from collections.abc import Iterator
from pathlib import Path

MARKERS = {"skip", "skipif", "xfail"}
CALLS = {"skip", "xfail"}
FIX = (
    "A skipped test no longer runs. Make it pass or delete it. Skip only with reason= saying "
    "why (a platform it cannot run on, a tracked bug), never to land a failing test."
)


def is_marker(node: ast.expr) -> bool:
    """`pytest.mark.skip`, or `mark.skip` after `from pytest import mark`."""
    if not isinstance(node, ast.Attribute) or node.attr not in MARKERS:
        return False
    owner = node.value
    return (isinstance(owner, ast.Attribute) and owner.attr == "mark") or (
        isinstance(owner, ast.Name) and owner.id == "mark"
    )


def is_skip_call(node: ast.Call) -> bool:
    """`pytest.skip(...)` or `pytest.xfail(...)` inside a test body."""
    func = node.func
    return (
        isinstance(func, ast.Attribute)
        and func.attr in CALLS
        and isinstance(func.value, ast.Name)
        and func.value.id == "pytest"
    )


def has_reason(call: ast.Call, positional: bool) -> bool:
    """A `reason=` keyword (or, for `pytest.skip("...")`, the first argument) that is not an
    empty string."""
    values = [k.value for k in call.keywords if k.arg == "reason"]
    if positional:
        values += call.args[:1]
    return any(
        not (isinstance(v, ast.Constant) and v.value in ("", None)) for v in values
    )


def findings(tree: ast.AST) -> Iterator[tuple[int, str]]:
    called: set[int] = set()
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        if is_marker(node.func):
            called.add(id(node.func))
            if not has_reason(node, positional=False):
                yield node.lineno, f"{ast.unparse(node.func)}(...) has no reason="
        elif is_skip_call(node) and not has_reason(node, positional=True):
            yield node.lineno, f"{ast.unparse(node.func)}() has no reason"
    for node in ast.walk(tree):
        if isinstance(node, ast.expr) and is_marker(node) and id(node) not in called:
            yield node.lineno, f"{ast.unparse(node)} has no reason="


def python_files(paths: list[str]) -> Iterator[Path]:
    for path in map(Path, paths):
        if path.is_dir():
            yield from sorted(path.rglob("*.py"))
        elif path.suffix == ".py":
            yield path


def main(paths: list[str]) -> int:
    problems: list[str] = []
    for file in python_files(paths):
        try:
            tree = ast.parse(file.read_text(encoding="utf-8"), filename=str(file))
        except (OSError, SyntaxError, UnicodeDecodeError) as error:
            print(f"{file}: cannot be parsed ({error})", file=sys.stderr)
            return 2
        problems += [f"{file}:{line}: {what}" for line, what in sorted(findings(tree))]
    for problem in problems:
        print(problem)
    if problems:
        print(f"\n{len(problems)} skip(s) without a reason. {FIX}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:] or ["tests"]))
