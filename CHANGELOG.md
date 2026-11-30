# Changelog

Each release of the plugin gets a heading `## [x.y.z] - YYYY-MM-DD`, newest first. The version
is the one in `.claude-plugin/plugin.json`; `pnpm check` fails when it has no heading here.

## [0.2.0] - 2026-11-30

- TypeScript `biome.json` now errors on `noExplicitAny`, `noNonNullAssertion` and
  `noEmptyBlockStatements`; the fixture test proves each one refuses a commit.

## [0.1.0] - 2026-11-28

- First release: the `quality-gates` skill with TypeScript and Python templates, references
  and fixtures.
