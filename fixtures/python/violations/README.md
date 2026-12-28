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

`assertions/` holds the test-assertion cases. `test_no_assertion.py` runs `greet` and asserts
nothing, so the `test-assertions` hook must refuse it; `test_with_assertion.py` holds the same
test with an `assert` and one with `pytest.raises`, and must commit.

`suppressions/` holds the suppression cases. `noqa_bare.py` (`PGH004`), `type_ignore_bare.py`
(`PGH003`) and `noqa_unused.py` (`RUF100`) are each copied into `src/demo_app/` and must be
refused at commit; `test_coded_suppressions.py` uses `# noqa: E722` with a reason and
`# type: ignore[attr-defined]`, both suppressing a real finding, and must commit from `tests/`.
