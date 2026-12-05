Import-boundary violations for scripts/test-fixtures.sh. They live outside `src/` so the
clean fixture passes; the test copies each set into `src/demo_app/` and expects
`uv run lint-imports` to refuse it (`cycle/` breaks the acyclic contract, `layers/` breaks the
`Layers` contract once `layers` is `["ui", "lib"]`).

`slop/` holds the anti-slop Ruff cases. Each file but the last two breaks one rule (`E722`,
`BLE001`, `ERA001`, `S101`); `clean.py` passes all four, and `test_assert_in_tests.py` is
copied to `tests/`, where `assert` is allowed. The test copies them in one at a time and runs
the same `ruff check` the pre-commit hook runs.

`skips/` holds the test-skip cases. `test_skip_bare.py` has a `@pytest.mark.skip` without
`reason=` and must be refused by the `test-skips` hook; `test_skip_with_reason.py` gives the
reason and must commit.
