"""Refuse a pytest test that asserts nothing.

A test that only runs code raises coverage and proves nothing. Every test pytest collects (a
`test*` function, or a `test*` method of a `Test*` class or a `TestCase`) must contain one of:

- an `assert` on something other than a constant (`assert True` does not count);
- `pytest.raises`, `warns`, `deprecated_call`, `fail`, `RaisesGroup` or `RaisesExc`;
- a call whose name starts with `assert`, leading underscores ignored: a helper
  (`assert_valid(x)`), a mock (`m.assert_called_once()`), `self.assertEqual(...)`;
- a Playwright matcher (`expect(page).to_have_title(...)`).

A helper that asserts under another name is not followed: name it `assert_...`.

Run by the `test-assertions` pre-commit hook:
`uv run python scripts/check_test_assertions.py [path ...]` (default: `tests`; in a folder it
reads `test_*.py` and `*_test.py`, as pytest does). Exit 1 lists every test without an
assertion; exit 2 means a path does not exist or a file could not be parsed.
"""

import ast
import sys
from collections.abc import Iterator
from pathlib import Path

PYTEST_CHECKS = {
    "raises",
    "warns",
    "deprecated_call",
    "fail",
    "RaisesGroup",
    "RaisesExc",
}
FIX = (
    "Assert what the code returns or changes, or delete the test. Never add an assertion "
    "that cannot fail."
)

TestFunction = ast.FunctionDef | ast.AsyncFunctionDef


def last_name(node: ast.expr) -> str:
    """`c` for `a.b.c`, `a.b.c(...)` or a plain `c`; empty for anything else."""
    if isinstance(node, ast.Call):
        node = node.func
    if isinstance(node, ast.Attribute):
        return node.attr
    return node.id if isinstance(node, ast.Name) else ""


def is_asserting_call(call: ast.Call) -> bool:
    func, name = call.func, last_name(call.func)
    if name.lstrip("_").startswith("assert"):
        return True
    if isinstance(func, ast.Name):
        return name in PYTEST_CHECKS
    if not isinstance(func, ast.Attribute):
        return False
    if isinstance(func.value, ast.Call):
        return last_name(func.value) == "expect"
    return name in PYTEST_CHECKS and last_name(func.value) == "pytest"


def has_assertion(test: TestFunction) -> bool:
    for statement in test.body:
        for node in ast.walk(statement):
            if isinstance(node, ast.Assert):
                if not (isinstance(node.test, ast.Constant) and node.test.value):
                    return True
            elif isinstance(node, ast.Call) and is_asserting_call(node):
                return True
    return False


def is_test_class(node: ast.ClassDef) -> bool:
    return node.name.startswith("Test") or any(
        last_name(base).endswith("TestCase") for base in node.bases
    )


def is_test(node: TestFunction) -> bool:
    """A fixture named `test_client` is not a test."""
    return node.name.startswith("test") and not any(
        last_name(decorator) == "fixture" for decorator in node.decorator_list
    )


def collected_tests(parent: ast.AST) -> Iterator[TestFunction]:
    """The tests pytest collects, also inside an `if` or `try`, never inside a function."""
    for node in ast.iter_child_nodes(parent):
        if isinstance(node, TestFunction):
            if is_test(node):
                yield node
        elif not isinstance(node, ast.ClassDef) or is_test_class(node):
            yield from collected_tests(node)


def files_to_check(path: Path) -> list[Path]:
    if path.is_dir():
        return sorted({*path.rglob("test_*.py"), *path.rglob("*_test.py")})
    return [path]


def main(paths: list[str]) -> int:
    offences = 0
    for file in [file for path in paths for file in files_to_check(Path(path))]:
        try:
            tree = ast.parse(file.read_bytes(), filename=str(file))
        except (OSError, SyntaxError, ValueError) as error:
            print(f"{file}: cannot be parsed ({error})", file=sys.stderr)
            return 2
        for test in collected_tests(tree):
            if not has_assertion(test):
                offences += 1
                print(f"{file}:{test.lineno}: {test.name} has no assertion")
    if offences:
        print(f"\n{offences} test(s) without an assertion. {FIX}")
    return 1 if offences else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:] or ["tests"]))
