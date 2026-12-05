# Changelog

Each release of the plugin gets a heading `## [x.y.z] - YYYY-MM-DD`, newest first. The version
is the one in `.claude-plugin/plugin.json`; `pnpm check` fails when it has no heading here.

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
