# Changelog

Each release of the plugin gets a heading `## [x.y.z] - YYYY-MM-DD`, newest first. The version
is the one in `.claude-plugin/plugin.json`; `pnpm check` fails when it has no heading here.

## [0.2.0] - 2026-11-30

- Python template: Ruff now also selects `E722`, `BLE001`, `ERA001` and `S101` (`assert` is
  allowed in `tests/`), with fixtures that prove each refuses a bad commit and remediation rows.

## [0.1.0] - 2026-11-28

- First release: the `quality-gates` skill with TypeScript and Python templates, references
  and fixtures.
