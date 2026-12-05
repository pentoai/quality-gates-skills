# Changelog

Each release of the plugin gets a heading `## [x.y.z] - YYYY-MM-DD`, newest first. The version
is the one in `.claude-plugin/plugin.json`; `pnpm check` fails when it has no heading here.

## [0.7.0] - 2026-12-05

- Both templates refuse focused and unexplained skipped tests. TypeScript: `biome.json` makes
  `noFocusedTests` and `noSkippedTests` errors, so every `.only` and every skip is refused.
  Python: a new `test-skips` pre-commit hook runs `scripts/check_test_skips.py`, which refuses
  `pytest.mark.skip`, `skipif` and `xfail` (and `pytest.skip()` / `pytest.xfail()` calls)
  without a `reason=`; a skip with a reason is accepted. The asymmetry is deliberate: `it.skip`
  cannot carry a reason, a pytest marker can. README, `SKILL.md`, both references, both
  `quality-gates.md` and `calibration.md` (Focused tests and Skipped tests remediation rows)
  say so, and the fixtures prove each refusal.

## [0.6.0] - 2026-12-05

- Both templates: a gitleaks 8.30.1 secrets gate. The husky and pre-commit hooks scan the
  staged changes first and fail with the install command when gitleaks is missing or another
  version; each `verify.yml` installs the same version checked against a SHA-256 and scans the
  pull request's commits (or the pushed commits on `main`). The references and
  `quality-gates.md` say how to allow a false positive (`gitleaks:allow` or a `.gitleaks.toml`
  allowlist, with the reason written there), and `calibration.md` has a Secrets remediation
  row. `pnpm pins` and `pnpm consistency` cover the gitleaks pin and checksum, and the
  fixtures prove a fake AWS access key is refused.

## [0.5.0] - 2026-12-05

- Python template: `scripts/metrics_ratchet.py` lowers `max-complexity-allowed` in
  `[tool.complexipy]` to the highest complexity complexipy measures and raises coverage
  `fail_under` to the measured total (rounded down), and never loosens either. It is run by
  hand (`uv run python scripts/metrics_ratchet.py` after `uv run pytest`), not in
  `verify.yml`, and exits 2 without writing when a measurement is missing.

## [0.4.0] - 2026-12-01

- Python template: Ruff now also selects `E722`, `BLE001`, `ERA001` and `S101` (`assert` is
  allowed in `tests/`), with fixtures that prove each refuses a bad commit and remediation rows.

## [0.3.0] - 2026-11-30

- TypeScript template: `metrics:ratchet` (`scripts/metrics-ratchet.ts`) tightens `fta.json`,
  `cccc.toml` and the vitest coverage thresholds to the measured values and never loosens one. The FTA cap is written as a whole number (rounded up), as fta-cli requires.
  The vitest template now also writes the `json-summary` coverage report it reads.

## [0.2.0] - 2026-11-30

- TypeScript `biome.json` now errors on `noExplicitAny`, `noNonNullAssertion` and
  `noEmptyBlockStatements`; the fixture test proves each one refuses a commit.

## [0.1.0] - 2026-11-28

- First release: the `quality-gates` skill with TypeScript and Python templates, references
  and fixtures.
