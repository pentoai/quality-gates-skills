Import-boundary violations for scripts/test-fixtures.sh. They live outside `src/` so the
clean fixture passes; the test copies each set into `src/demo_app/` and expects
`uv run lint-imports` to refuse it (`cycle/` breaks the acyclic contract, `layers/` breaks the
`Layers` contract once `layers` is `["ui", "lib"]`).
