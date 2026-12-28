# Changelog

Each release of the plugin gets a heading `## [x.y.z] - YYYY-MM-DD`, newest first. The version
is the one in `.claude-plugin/plugin.json`; `pnpm check` fails when it has no heading here.

## [0.18.0] - 2026-12-28

- Optional Claude Code hook for both templates, off by default. After each `Edit`, `MultiEdit`
  or `Write` it formats and lints the edited file and feeds what it cannot fix back to the
  agent (exit 2), so a finding shows up on the edit and not at commit time. TypeScript:
  `scripts/claude-post-edit.ts` runs `biome check --write`; Python:
  `scripts/claude_post_edit.py` runs `ruff check --fix` and `ruff format`, and reports an unused
  import instead of deleting it. Other files, deleted paths and a `biome`, `uv` or
  `ruff` that is missing or cannot start exit 0. Each template has a
  `claude/settings-fragment.json` to merge.
- SKILL.md step 3 tells the agent to offer the hook and never install it silently. Both
  references cover the install, the merge into a `.claude/settings.json` that already has
  `PostToolUse`, and the removal.
- `node scripts/validate-templates.ts` fails when a fragment is not valid JSON or lacks the
  `PostToolUse` matcher, `pnpm test` runs both hooks on sample payloads, and
  `scripts/test-fixtures.sh` opts in on each fixture.

## [0.17.0] - 2026-12-28

- Both templates refuse a test that asserts nothing: it raises coverage and checks no behaviour.
  TypeScript: `vitest.config.ts` sets Vitest's `expect.requireAssertions`, so a test that
  finishes without running an `expect` matcher fails `pnpm test`. Python: a new
  `test-assertions` pre-commit hook runs `scripts/check_test_assertions.py` (standard library
  only), which refuses a test with no `assert`, `pytest.raises` or equivalent, mock or
  `unittest` assertion, or call to an `assert_...` helper; Ruff has no rule for it.
- README, SKILL.md, both references, both `quality-gates.md` blocks and `calibration.md` (a
  measure row, how to adopt it, and a "Fixing a failing gate" row that asks for a real assertion)
  document the gate. The fixture suite commits a test with and without an assertion in each
  language, and `pnpm consistency` checks that the docs and both templates agree.

## [0.16.0] - 2026-12-14

- Both `verify.yml` templates have a `New dependencies` step, on pull requests only and before
  the install, that lists every dependency the pull request adds to a `package.json` or
  `pyproject.toml` (against the merge base), looks each up on npm or PyPI and prints a table,
  also in the job summary. It fails when the package or its pinned version does not exist, or
  when it is not pinned the way the templates pin: TypeScript an exact `x.y.z`
  (`scripts/new-deps.ts`), Python `==x.y.z` (`scripts/check_new_deps.py`, standard library
  only). With no dependency added it prints one line; the pull request that adds the gates
  passes. `--registry` / `--index-url` point it at a private registry.
- README, SKILL.md, both references, both `quality-gates.md` blocks and the "Fixing a failing
  gate" table document the gate. `pnpm test` covers both scripts in temp git repos against a
  stub registry on localhost (a nonexistent package fails, a valid pinned one passes, ranges
  fail), and `node scripts/validate-templates.ts` checks where each step runs.

## [0.15.0] - 2026-12-14

- Both `verify.yml` templates have a `pr-size` job that fails a pull request adding plus
  deleting more than 500 lines against its base (`git diff --numstat -M <base>...HEAD`), so a
  large agent-generated change is split into pull requests a person can review. TypeScript:
  `scripts/pr-size.ts` reads `maxLines` and `exclude` from `pr-size.json`; Python:
  `scripts/check_pr_size.py` reads `max-lines` and `exclude` from `pr-size.toml`. Lockfiles
  never count; `exclude` holds generated-path globs; a pure rename counts 0. A person's
  `large-pr` label turns the failure into a warning, and a config absent on the base (first
  adoption) passes. Both threshold checks read the limit as a cap, so raising it needs the
  `loosen-threshold` label.
- The TypeScript glob matcher moves to `scripts/globs.ts`, shared by `file-length.ts` and
  `pr-size.ts`.
- README, SKILL.md, both references, both `quality-gates.md` blocks and the "Fixing a failing
  gate" table document the gate; its row tells the agent to split the change. `pnpm test`
  covers both scripts in temp git repos (an oversized diff fails, a small one passes),
  `node scripts/validate-templates.ts` checks each `pr-size` job, and `pnpm consistency`
  checks the default and the `.agents` / `.claude` excludes.

## [0.14.0] - 2026-12-14

- Optional mutation testing for both templates, off by default. SKILL.md tells the agent to
  skip it unless the user asks or the tests already have meaningful coverage. TypeScript:
  `stryker.config.json` (Vitest runner, `thresholds.break` 60) and
  `mutation-package-fragment.json` (`@stryker-mutator/core` and `vitest-runner` 10.1.1,
  `pnpm mutation`). Python: `mutmut-fragment.toml` (`mutmut==3.10.0` in a `mutation`
  dependency group, `[tool.mutmut]`, `[tool.mutation-score] min-score = 60`) and
  `scripts/check_mutation_score.py`, which runs mutmut on the changed files' mutants and exits
  1 under the minimum, 2 on a tool or config failure. Each template has its own
  `mutation.yml`, which runs every Monday and by hand (`base` and `all` inputs) on the source
  files changed since a base. Neither runs in `verify`, a hook or `verify.yml`.
- `calibration.md` §5 says how to measure the starting score, set the floor and raise it only
  upward. `pnpm test` covers the score script with a fake mutmut. `node
  scripts/validate-templates.ts` fails when a `mutation.yml` gets a push or pull request
  trigger, or a hook, `verify.yml` or `package-fragment.json` runs Stryker or mutmut.
  `pnpm consistency` checks that the Stryker and mutmut versions in the docs match the
  fragments. `pnpm pins` reads `mutation-package-fragment.json` too.

## [0.13.0] - 2026-12-12

- Both templates refuse a `TODO`, `FIXME`, `XXX` or `HACK` comment that does not name the
  issue tracking it on the same line, as `#123` or an `http(s)://` link
  (`TODO(#123): retry`). TypeScript: `scripts/todo-check.ts` (`pnpm metrics:todo-check`, in
  `metrics:check`, so `verify`, the pre-commit hook and CI run it) reads `//` and `/* */`
  comments in the JS and TS files git knows; it tells a regex literal from a division, and
  checks text inside a string, template or regex literal from a `//` or `/*` on, so a backtick
  in JSX text cannot hide a later comment. Python: `scripts/check_todos.py` (the `todo-check`
  pre-commit hook, and a named `todo check` step in `verify.yml`) reads `#` comments with
  `tokenize`, and checks a file it cannot tokenize line by line, with a warning, instead of
  stopping the run. Both check test files, skip the generated, build and agent folders the
  file-length gate skips, print `path:line` per offence on stderr and exit 1, skip an
  unreadable path with a warning, and have no config, baseline or exclude list. Ruff's `TD` rules are not used: `TD003` looks for the link on the
  next line and they reject `FIXME` and `XXX`, so the two languages would disagree.
- `pnpm consistency` fails when the tag list in either script differs from a tag list in
  SKILL.md, README.md, `calibration.md`, the language's reference or `quality-gates.md`.
  `calibration.md` adds a measure row per language and a TODO comments remediation row (link
  each existing TODO to an issue or remove it). The fixtures prove that a TODO, FIXME, XXX and HACK
  without a reference are refused in a test file in each language, and that `TODO(#123):` and
  a same-line URL commit.

## [0.12.0] - 2026-12-12

- Both templates: CI fails a pull request whose changed lines are under-covered, even when the
  total stays above the coverage floor. `verify.yml` runs a `Diff coverage` step on pull
  requests only, after the tests: `uvx --from diff-cover==12.0.0 diff-cover <report>
  --compare-branch="origin/$BASE_REF" --fail-under=80`. TypeScript reads
  `coverage/lcov.info` (`vitest.config.ts` adds the `lcov` reporter) and installs uv with a
  SHA-pinned `astral-sh/setup-uv` step; Python reads `coverage.xml` (the pytest addopts add
  `--cov-report=xml`, and `coverage.xml` goes in `.gitignore`). The existing reporters,
  including the terminal report, stay. The log lists each under-covered file with its missing
  lines; a missing report fails the step with `::error::<report> is missing`; files excluded
  from coverage are skipped, so a pull request that changes no covered file passes. CI only,
  never a hook. Lower 80 only when the repo owner asks.
- The threshold check reads the `--fail-under` of each diff-cover command in `verify.yml` as
  its own floor (`diff-cover.fail-under`, then `diff-cover#2.fail-under` for a second job):
  lowering one, or dropping a step, needs the `loosen-threshold` label. The TypeScript check's
  key table and readers move to `scripts/thresholds-configs.ts`, which `thresholds-check.ts`
  imports, so each file stays under the template's FTA cap.
- `pnpm pins` reports the diff-cover pin (PyPI). `validate-templates` fails when a
  `verify.yml` has no pinned diff-cover step on pull requests after the tests, no
  missing-report message, or (TypeScript) no SHA-pinned setup-uv before it, or when a hook
  runs diff-cover. `pnpm consistency` checks the 80 default in both `verify.yml` files,
  SKILL.md, README.md and `calibration.md`, and the diff-cover version in every doc. The
  fixtures prove that under-covered changed lines and a missing report fail and that a change
  to no covered file passes. The references, SKILL.md, README, both `quality-gates.md` and
  `calibration.md` (measure, threshold and remediation rows) describe the gate.

## [0.11.0] - 2026-12-12

- Both templates: CI fails a pull request that loosens a quality-gate threshold.
  `verify.yml` runs a `Thresholds not loosened` step on pull requests (types `opened`,
  `synchronize`, `reopened`, `labeled`, `unlabeled`) that compares each threshold with the
  base commit (`git show <base>:<file>`). TypeScript: `scripts/thresholds-check.ts` reads the
  `fta.json` `score_cap`, the `cccc.toml` caps, `file-length.json` `maxLines`, Biome's
  `maxAllowedComplexity` and function `maxLines` (caps), and the `vitest.config.ts` coverage
  thresholds (floors). Python: `scripts/check_thresholds.py` reads `max-complexity-allowed`,
  mccabe `max-complexity`, vulture `min_confidence` and `max-lines` (caps) and `fail_under`
  (floor). vulture's `min_confidence` is a cap, since raising it hides findings. A raised
  cap, a lowered floor or a removed key prints `file key: base -> head` and exits 1;
  tightening passes; a config absent on the base passes with a notice (first adoption); an
  unparseable config (`file: unparseable`) or an unreadable base ref exits 1. A
  `loosen-threshold` label, added only by a person, turns each change into a
  `::warning::` and passes. `validate-templates` fails when the step or the label triggers
  are missing from a `verify.yml`. The fixtures prove that a loosened `score_cap`,
  `fail_under`, `max-cognitive` and `max-lines` are refused and pass with `--allow-loosen`.
  The references, `SKILL.md`, README, `calibration.md` and both `quality-gates.md` describe
  the check.

## [0.10.0] - 2026-12-12

- Both templates: refuse blanket and unexplained gate suppressions. Python: the Ruff rules
  `PGH004` (bare `# noqa`), `PGH003` (bare `# type: ignore`) and `RUF100` (a `# noqa` that
  suppresses nothing) are selected; `# noqa: E722  <why>` and `# type: ignore[attr-defined]`
  are accepted. The `ruff-check` hook now runs `--fix --show-fixes`, so the unused `noqa` it
  removes is named. TypeScript: Biome's `noTsIgnore` is an error with its fix off, so
  `@ts-ignore` is refused instead of rewritten; the new `scripts/ts-directives.ts`
  (`pnpm metrics:ts-directives`, in `metrics:check` and so in `verify`, the pre-commit hook
  and CI) refuses `@ts-nocheck` and a `@ts-expect-error` with no description, printing
  `path:line` for each. The gate tables, both references, both `quality-gates.md` and
  `calibration.md` (measure commands and a Suppressions remediation row) describe the rules;
  `pnpm consistency` fails when a suppression rule is in a template but not in the docs, or
  the other way round; the fixtures prove each refusal and each accepted form.

## [0.9.0] - 2026-12-05

- Releases: merging a `.claude-plugin/plugin.json` version bump to main runs the `release`
  workflow, which tags `vX.Y.Z` and publishes a GitHub release with that version's
  `CHANGELOG.md` section as notes (`scripts/release-notes.ts`). An existing release is left
  alone; a version that is not `X.Y.Z` or has no section fails before any tag is made. Only
  the current version is tagged; earlier versions are not backfilled. `pnpm pins` and the
  `pins` workflow now also check the actions pinned in `.github/workflows`.
- Both templates: a file-length gate, so agents split a growing file instead of appending to
  it. TypeScript: `scripts/file-length.ts` reads `file-length.json` (`maxLines`, `include`,
  `exclude`) and runs as `pnpm metrics:file-length`, part of `metrics:check` and so of
  `verify`, the pre-commit hook and CI. Python: `scripts/check_file_length.py` reads
  `file-length.toml` (`max-lines`, `include`, `exclude`) and runs as the `file-length`
  pre-commit hook and a named `verify.yml` step. The default limit is 400 lines; a file at the
  limit passes. Only files git knows are checked, and test files, generated files, build
  output, lockfiles and agent folders are excluded by default. A failure lists each path with
  its line count and the limit. `metrics:ratchet` and `metrics_ratchet.py` lower the limit to
  the longest checked file and never raise it. `calibration.md` says how to set the limit on
  an existing codebase and has a File length remediation row; the references, `SKILL.md`,
  README and both `quality-gates.md` describe the command, keys and exclusions;
  `pnpm consistency` checks the limit against the documented default; the fixtures prove a
  301-line file is refused and a 300-line one commits under a 300-line limit.

## [0.8.0] - 2026-12-05

- Both templates: a dependency vulnerability audit in `verify.yml`, CI only (it needs the
  network and its result changes without a code change). TypeScript runs
  `pnpm audit --prod --audit-level=high` (`dependencies` and `optionalDependencies`); Python
  runs pip-audit 2.10.1 through `uvx` on `uv export --no-default-groups --no-emit-project`
  (`[project] dependencies`, no groups or extras). An unreachable advisory service fails the
  step; rerun the job. The references and `quality-gates.md` say how to allow-list an advisory
  with no fix and where its reason goes (`audit.ignore` in `pnpm-workspace.yaml`,
  which replaces pnpm 10's `auditConfig.ignoreCves`; `--ignore-vuln` with a comment in `verify.yml`), and
  `calibration.md` has a Dependency audit remediation row. `validate-templates` fails when
  the audit step is missing from a `verify.yml` or runs in a hook, `pnpm pins` covers the
  pip-audit pin, and `pnpm consistency` checks every pip-audit version mention.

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
