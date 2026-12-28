---
name: quality-gates
description: Set up or audit pre-commit hooks and CI quality gates for a TypeScript or Python repo. Covers format, lint and import order (Biome / Ruff), strict type checking (tsc / mypy), tests with coverage floors (Vitest / pytest-cov), tests that assert nothing (Vitest / a check_test_assertions script), diff coverage of the lines a pull request changes (diff-cover, CI only), per-function complexity (Biome and cccc / Ruff and complexipy), file maintainability (FTA), lines per file (a file-length script in each template), TODO comments without an issue reference (a todo-check script in each template), duplication (jscpd), dead code and unused dependencies (knip / vulture and deptry), committed secrets (gitleaks), known vulnerabilities in production dependencies (pnpm audit / pip-audit, CI only), dependencies a pull request adds that the registry does not have or that are not pinned (a new-deps script in each template, CI only), git hooks (husky + lint-staged / pre-commit), a GitHub Actions verify workflow, a pull request size limit (CI only), and opt-in mutation testing (Stryker / mutmut) in a separate scheduled workflow. Use when asked to add linting, formatting, type checking, tests, coverage, static checks, quality gates, pre-commit hooks or CI to a TS/JS or Python project, to bring a repo up to the same standard as another, to check whether the tests actually catch changes (mutation testing), or when one of these gates fails and needs fixing.
---

# Quality gates

One recipe per language: the same gates run on each commit (git hooks) and in CI, so a change
that breaks formatting, types, tests, complexity, duplication or dead-code rules, or adds a
secret, never lands.

| Gate | TypeScript | Python | Default |
| --- | --- | --- | --- |
| Format, lint, import order | Biome | Ruff | errors fail |
| Cognitive complexity per function | Biome `noExcessiveCognitiveComplexity` | complexipy | 15 |
| Cyclomatic complexity and size per function | cccc (40 / 40), Biome function length (120 lines) | Ruff `C901` (15), `PLR0911`–`PLR0915` | as listed |
| Bare `except` | (n/a) | Ruff `E722` | 0 findings |
| Blind `except Exception` | (n/a) | Ruff `BLE001` | 0 findings |
| Commented-out code | (n/a) | Ruff `ERA001` | 0 findings |
| `assert` in production code | (n/a) | Ruff `S101` (allowed in `tests/`) | 0 findings |
| Types | `tsc --noEmit`, strict flags | mypy `strict = true` | 0 errors |
| Tests and coverage | Vitest + `@vitest/coverage-v8` | pytest + pytest-cov | 85% in logic layers |
| Diff coverage | diff-cover 12.0.0 via `uvx` on `coverage/lcov.info` against `origin/<base>` (PRs only, CI only) | diff-cover 12.0.0 via `uvx` on `coverage.xml` against `origin/<base>` (PRs only, CI only) | 80% of the changed lines; files excluded from coverage are skipped |
| Focused tests | Biome `noFocusedTests` (`.only`) | (n/a: pytest has no `.only`) | 0 findings |
| Skipped tests | Biome `noSkippedTests` (every skip) | `scripts/check_test_skips.py` (`skip`, `skipif`, `xfail` without `reason=`) | 0 findings |
| Tests without assertions | Vitest `expect.requireAssertions` (in `pnpm test`) | `scripts/check_test_assertions.py` (the `test-assertions` hook) | 0 tests that assert nothing |
| Suppressions | Biome `noTsIgnore` (`@ts-ignore` refused); `pnpm metrics:ts-directives` (`scripts/ts-directives.ts`: `@ts-nocheck` refused, `@ts-expect-error` needs a description) | Ruff `PGH004` (bare `# noqa`), `PGH003` (bare `# type: ignore`), `RUF100` (unused `noqa`); `# noqa: E722` and `# type: ignore[attr-defined]` accepted | 0 findings |
| TODO comments | `pnpm metrics:todo-check` (`scripts/todo-check.ts`, in `metrics:check`) | `scripts/check_todos.py` (the `todo-check` hook) | 0 `TODO`, `FIXME`, `XXX` or `HACK` comments without `#123` or an `http(s)://` link on the same line; test files are checked |
| File maintainability | FTA (`fta-cli`) | (covered per function) | score 60 |
| File length | `pnpm metrics:file-length` (`scripts/file-length.ts`, `file-length.json`) | `scripts/check_file_length.py` (`file-length.toml`, the `file-length` hook) | 400 lines per file |
| Duplication | jscpd | jscpd | 5%, plus new clones on PRs (warning) |
| Import boundaries | dependency-cruiser | import-linter | 0 cycles, 0 layer violations (layers set per repo) |
| Dead code | knip (files, exports) | vulture (60% confidence) | 0 findings |
| Dependencies | knip | deptry | 0 findings |
| Secrets | gitleaks on staged changes (husky); CI scans the PR's commits | gitleaks on staged changes (pre-commit); CI scans the PR's commits | 0 findings |
| Dependency audit | `pnpm audit --prod --audit-level=high` (CI only) | pip-audit 2.10.1 via `uvx` on `uv export --no-default-groups` (CI only) | TS 0 high or critical, Python 0 known advisories |
| New dependencies | `scripts/new-deps.ts --base` in `verify.yml` (PRs only, CI only): each dependency added to a `package.json`, looked up on npm | `scripts/check_new_deps.py --base` in `verify.yml` (PRs only, CI only): each dependency added to a `pyproject.toml`, looked up on PyPI | 0 packages or versions the registry does not have; 0 unpinned (TS exact `x.y.z`, Python `==x.y.z`) |
| Loosened thresholds | `scripts/thresholds-check.ts --base` in `verify.yml` (PRs only) | `scripts/check_thresholds.py --base` in `verify.yml` (PRs only) | 0 raised caps or lowered floors; only a person adds the `loosen-threshold` label |
| Pull request size | `scripts/pr-size.ts --base` (`pr-size.json`) in the `pr-size` job of `verify.yml` (PRs only, CI only) | `scripts/check_pr_size.py --base` (`pr-size.toml`) in the `pr-size` job of `verify.yml` (PRs only, CI only) | 500 changed lines (added plus deleted); lockfiles and generated paths excluded; only a person adds the `large-pr` label |
| Git hooks | husky + lint-staged | pre-commit | every commit |
| CI | `.github/workflows/verify.yml` | `.github/workflows/verify.yml` | every PR and push to `main` |
| Everything, one command | `pnpm verify` | `uv run pre-commit run --all-files` | must exit 0 |

The file-length gate fails when a source file has more lines than the limit, so code is split
by responsibility instead of appended to one file; a file exactly at the limit passes. The
TypeScript command is `pnpm metrics:file-length` (in `metrics:check`, so `verify`, the hook
and CI run it); its config `file-length.json` has the keys `maxLines`, `include` and
`exclude`. The Python command is `uv run python scripts/check_file_length.py` (the
`file-length` hook, and a named step in `verify.yml`); its config `file-length.toml` has
`max-lines`, `include` and `exclude`. Both check the files git knows (ignored files never
count) and exclude by default test files, generated files (`_generated`, `generated`,
declarations, migrations, protobuf stubs), build output, lockfiles and `.agents` / `.claude`.
Each prints every offending path with its line count and the limit.

The pull request size gate fails a pull request that adds plus deletes more lines than the
limit against its base, so a large agent-generated change is split into pull requests a person
can review. It runs in its own `pr-size` job in `verify.yml`, on pull requests only. Its
config, `pr-size.json` (`maxLines`, `exclude`) or `pr-size.toml` (`max-lines`, `exclude`),
lists generated paths to leave out; lockfiles never count, and a pure rename counts 0. The
threshold check reads the limit as a cap. Only a person adds the `large-pr` label that lets
one large pull request through with a warning.

The new dependency gate stops a package an agent made up, or a loose range, from landing. On
a pull request, the `New dependencies` step in `verify.yml` lists every dependency added to a
`package.json` or `pyproject.toml` against the merge base, looks each up on npm or PyPI, prints
a table (also in the job summary) and fails when the package or its pinned version does not
exist, or when it is not pinned the way the templates pin (TypeScript an exact `x.y.z`, as
`pnpm add -E` writes; Python `==x.y.z`). It runs before the install, needs the network, and
prints one line when no dependency is added. The pull request that adds the gates passes:
the script is not on its base yet.

Everything to copy is in `templates/typescript/` and `templates/python/` next to this file.
Read the reference for each language the repo uses before you change anything:

- `references/typescript.md`: install, templates, tsconfig flags, and variants (npm/yarn/bun,
  Next.js, Vite, monorepos, existing ESLint/Prettier or Jest, slow hooks, other CI).
- `references/python.md`: install, templates, framework notes, and variants (no uv, pyright,
  prek, a Python project in a subdirectory, slow hooks).
- `references/calibration.md`: adopting the gates on a codebase that does not meet them yet,
  the measure command per gate, the ratchet that the audit uses, and the optional mutation
  score (§5).

## Workflow

### 1. Survey the repo (read only)

Find out, before changing anything:

- Which languages: `package.json` / `tsconfig.json` mean TypeScript; `pyproject.toml`,
  `setup.py` or `requirements*.txt` mean Python. Both means both recipes (see below).
- TypeScript: package manager (lockfile), Node version, monorepo or not, framework, Tailwind.
- Python: uv or not (`uv.lock`), src layout or flat, the import package name, Python version,
  framework (FastAPI, Django, Flask) and how it finds handlers.
- What already exists: ESLint, Prettier, Biome, Jest, Vitest, husky, lefthook, lint-staged;
  Black, isort, flake8, pylint, mypy, pyright, pre-commit; gitleaks, detect-secrets or
  trufflehog (and a `.gitleaks.toml`); `.github/workflows/*`; tsconfig strictness.
- Generated or vendored folders every tool must skip (`_generated`, `generated`, `dist`,
  `.next`, `migrations`, `public/vendor`).
- Whether the repo has agent instructions (`AGENTS.md`, `CLAUDE.md`).

If a different tool already covers a gate (ESLint/Prettier, Jest, Black/flake8, pyright,
Poetry), ask whether to migrate or keep it; the variants in each reference cover both. Do not
remove a tool the user did not agree to remove. Everything else has a default here; do not
ask about it.

### 2. Install and 3. Copy the templates

Follow the reference for the language: it lists the install command with pinned versions, every
template with its destination and what to adapt, and the one-time hook installation. Merge into
existing files (`package.json`, `pyproject.toml`, `.gitignore`, `vitest.config.ts`) rather than
overwriting them. Append the language's `quality-gates.md` to `AGENTS.md` or `CLAUDE.md`
(create `AGENTS.md` if neither exists).

**Claude Code hook (optional).** Each template ships a `PostToolUse` hook that formats and
lints the file the agent just edited and feeds what it cannot fix back to the agent, so a
finding shows up on the edit and not at commit time. It covers the formatter and linter only.
When the user works with Claude Code, offer it in one sentence and wait for a yes; never
install it silently, and leave its script and settings fragment out when they decline or do
not answer. "Claude Code hook (optional)" in the language's reference says how to install it,
merge it into a `.claude/settings.json` that already has `PostToolUse`, and remove it.

### 4. Calibrate

Run the one command for the language. On a new or small repo it should pass after the
formatter's fix pass. On an existing codebase, follow `references/calibration.md`: fix what is
cheap, suppress single offenders in place with a reason, and where violations are broad set the
threshold to the measured worst value with the target recorded. Never lower a gate below what
the code already achieves.

### 5. Verify end to end

All must be shown, not assumed:

1. The one command exits 0 (`pnpm verify`, `uv run pre-commit run --all-files`). TypeScript:
   `pnpm build` exits 0 too.
2. The hooks are installed: `git config core.hooksPath` prints `.husky/_` (husky), or
   `.git/hooks/pre-commit` exists and mentions pre-commit.
3. A gate bites: add an unused import and a `console.log` / `print()` to a source file, stage
   it, try to commit, confirm the commit is refused, then revert the file. If the commit lands,
   the hook is not installed: `git reset HEAD~1`, revert the file, and fix the hook first.
4. The installed skill is not scanned as project code: when it lives in the repo
   (`.agents/`, `.claude/`, `skills-lock.json`), every tool's ignore list covers it (the
   templates already do).
5. `verify.yml` is valid YAML and names the repo's default branch.
6. gitleaks bites: `gitleaks version` prints the pinned version, a staged file with a fake AWS
   access key is refused, and `gitleaks git --redact` over the history finds nothing (a leak
   it finds is a live secret: tell the user to rotate it; see `references/calibration.md`).
7. The dependency audit passes locally: `pnpm audit --prod --audit-level=high`, or the two
   commands of the `Dependency audit` step in the Python `verify.yml`. It is not in any hook.
8. The tests write the report diff coverage reads: `coverage/lcov.info` after `pnpm test`,
   `coverage.xml` after `uv run pytest`, both gitignored. The step itself runs on pull
   requests only.

### 6. Report

Tell the user, in short:

- What was added and which existing tools were kept, migrated or removed.
- Every threshold that differs from the defaults above, its measured value and its target.
- Every suppression added and why.
- Whether the optional Claude Code hook was offered, and installed or declined.
- That everyone who commits needs the pinned gitleaks binary (the hook prints the install
  command when it is missing), and any secret found in the history, which must be rotated.
- Every advisory the dependency audit found, and for each the upgrade made or, when no fix
  exists, the allow-list entry and its reason.
- That `verify` and `pr-size` must be made required status checks on the default branch by a
  repo admin (GitHub → Settings → Rules), which the workflow cannot do itself.

Commit in reviewable steps when asked to commit: tooling and configs; the one-off formatting
pass; then calibration fixes.

## Audit an existing setup

Use this when the repo already has gates (or the user asks to audit, review or "bring it up
to the standard of" another repo). It changes nothing until the user agrees to the proposals.

1. **Detect what is installed.** TypeScript: `biome.json`, `vitest.config.ts`, `fta.json`,
   `cccc.toml`, `knip.json`, `.jscpd.json`, `file-length.json`, `pr-size.json`, the `verify`
   and `metrics:*` scripts, `.husky/`, `.github/workflows/verify.yml`. Python: the
   `[tool.ruff]`, `[tool.mypy]`, `[tool.coverage]`, `[tool.complexipy]`, `[tool.vulture]`,
   `[tool.deptry]` and `[tool.importlinter]` tables, `file-length.toml`, `pr-size.toml`,
   `.pre-commit-config.yaml`, `.jscpd.json`, `verify.yml`.
2. **Flag what is missing** against the template set in the language's reference (the
   "Template | Destination | Adapt" table) and the gate table above: for example no knip,
   no `verify.yml`, no hook, no coverage floor. Offer to add each through the normal
   workflow (steps 2 to 5); do not add it silently.
3. **Read the recorded targets.** Where a threshold was loosened, its target is in a comment
   in `cccc.toml` or `pyproject.toml`, or in the quality-gates section of `AGENTS.md` /
   `CLAUDE.md` for JSON configs. With no record, the target is the default in the table above.
4. **Measure each gate** with the commands in `references/calibration.md` §2. Run each
   measure on its own and read the number named in its "Read" column.
5. **Report one table per language**, one row per gate:

   | Gate | Configured | Target | Measured | Proposed |
   | --- | --- | --- | --- | --- |
   | cccc cognitive | 65 | 40 | 52 | 55 |

   Proposed follows `references/calibration.md` §3 and §4. Most gates are limits (a maximum:
   complexity, duplication %, FTA score, finding counts); coverage is a floor (a minimum).
   The two tighten in opposite directions:

   - **Limit:** propose the measured worst value rounded up to the next 5, never below the
     target. Write `keep` when that is not lower than the configured value, or when the
     configured value already equals the target. When the measured value is at or under the
     target, write `target met` and propose the target itself.
   - **Floor:** propose a few points under the measured value, never above the target. Write
     `keep` when that is not higher than the configured floor, or when the floor already
     equals the target. When the measured value is at or above the target, write `target met`
     and propose the target itself.
6. **Only ever tighten.** Tightening is down for a limit and up for a floor. Never loosen a
   threshold, even if the measure is worse than configured (a limit below the measured value,
   a floor above it): report that row as a regression and name the offending files or
   functions so the code can be fixed instead.

   | Gate | Configured | Target | Measured | Proposed |
   | --- | --- | --- | --- | --- |
   | Coverage lines (floor) | 80 | 85 | 92 | 85 (target met) |
   | Coverage lines (floor) | 80 | 85 | 75 | regression: keep 80, add tests |
   | Coverage lines (floor, target 95) | 80 | 95 | 92 | 89 |

7. **Apply only what the user approves,** one gate per commit, with the reason and the
   measured value in the message ("Lower cccc cognitive max from 65 to 55: worst is now 52", "Raise the lines floor from 80 to 89: measured 92").
   Re-run the one command before each commit.

   TypeScript shortcut: after `pnpm test`, `pnpm metrics:ratchet` tightens `fta.json`,
   `cccc.toml`, `maxLines` in `file-length.json` (to the longest checked file) and the vitest
   coverage floors to the measured values in one go (see
   `references/calibration.md` §4). Run it after any change that improved a metric, and
   commit its output on its own. It never loosens, and it ignores recorded targets.

   Python shortcut: after `uv run pytest`, `uv run python scripts/metrics_ratchet.py` reads
   three values, the highest complexipy complexity, the coverage total from `coverage json`
   and the longest file `check_file_length.py` checks, and only tightens: it lowers
   `max-complexity-allowed` and raises `fail_under` in `pyproject.toml`, lowers `max-lines`
   in `file-length.toml`, and leaves an equal or stricter value unchanged. It is manual, not in
   `verify.yml`. When a measurement is missing or unparseable it exits 2, names it and leaves
   both files unchanged (see `references/python.md`, "Ratchet the thresholds").

## Mutation testing (optional)

Mutation testing shows whether the tests catch a change, which coverage cannot: Stryker
(TypeScript) or mutmut (Python) changes the code in small ways and reruns the tests. It is
not one of the gates above and not part of the default setup. Skip it unless the user asks
for it, or the repo already has tests with meaningful coverage (the coverage floors met in
the logic layers). On a repo with few tests it only measures their absence.

When it applies, follow "Mutation testing (optional)" in the language's reference: pinned
versions, a config template, and a separate `mutation.yml` that runs weekly and on demand on
the files changed since a base, failing under a minimum score. Never add it to `verify`, a
git hook or `verify.yml`; it is too slow for every commit. Measure the starting score and set
the minimum as in `references/calibration.md` §5; the minimum only goes up. When the weekly
run fails, add tests that kill the listed survivors; never lower the minimum to pass.

## Both languages in one repo

- Git runs one pre-commit hook, so one manager owns it. With a `package.json` at the root,
  husky does: append `uv run --project <python dir> pre-commit run` to `.husky/pre-commit`
  and do not run `pre-commit install` (it refuses while `core.hooksPath` is set).
- Keep one `.jscpd.json` at the root with both formats (`"format": ["typescript", "tsx",
  "javascript", "jsx", "python"]`), run it from `pnpm metrics:jscpd`, and drop the `jscpd`
  hook from `.pre-commit-config.yaml`.
- husky runs gitleaks, so drop the `gitleaks` hook from `.pre-commit-config.yaml` too.
- The optional Claude Code hooks share one root `.claude/settings.json`: append both
  `PostToolUse` entries. Each script skips the other language's files.
- One `verify.yml` with two jobs, `typescript` and `python`, each taken from its template.
  Keep the jscpd new-clones step, and the gitleaks install and commit-scan steps, in one job
  only (the `python` job needs no gitleaks once its hook is dropped). Keep the dependency
  audit step in both jobs: each audits its own lockfile. Keep the `Diff coverage` step in
  both jobs too, each on its own report (the `python` job's with `working-directory` set to
  the Python project). The threshold check reads each diff-cover command's `--fail-under` as
  its own floor (`diff-cover.fail-under`, then `diff-cover#2.fail-under`), so lowering
  either needs the `loosen-threshold` label.
- Keep the `New dependencies` step in both jobs: the TypeScript one checks `package.json`
  files, the Python one `pyproject.toml` files.
- Keep one `pr-size` job, the TypeScript one with `pr-size.json` at the root: it counts the
  whole repo's diff. Add the Python generated paths (`**/migrations/**`, `**/*_pb2.py`) to its
  `exclude`, and drop the Python `pr-size` job and `pr-size.toml`.
- A Python project in a subdirectory needs the hook entries adjusted: see
  `references/python.md`.

## When a gate fails later

Fix the code, not the gate. The rules are in the language's `quality-gates.md` (which step 3
copies into the repo's agent instructions): split complex functions and long files by
responsibility (never raise the file-length limit or exclude the file), extract
duplicated logic, delete dead code, and add tests for changed logic. Make a failing test pass
or delete it; never skip it or leave `.only` behind. Give a test that asserts nothing a real
assertion on what the code returns or changes, never one that cannot fail. Never silence a gate with a bare
`# noqa`, a bare `# type: ignore`, `@ts-ignore` or `@ts-nocheck`: a suppression that must
stay names its rule (`# noqa: E722`, `# type: ignore[attr-defined]`) or says why
(`// @ts-expect-error <description>`). Never leave an untracked TODO: a `TODO`, `FIXME`,
`XXX` or `HACK` comment, tests included, names its issue on the same line as `#123` or an
`http(s)://` link (`TODO(#123): retry`), or the work is done and the comment deleted. Raise a
threshold only when the user asks, in its own commit, with the reason.

A pull request also needs 80% of the lines it changes covered (the `Diff coverage` step, CI
only): a total above the floor does not let new code go untested. Add tests for the lines it
lists; lower 80 only when the repo owner asks.

A pull request also stays under 500 changed lines (the `pr-size` job, CI only), lockfiles and
generated paths excluded. When it fails, split the change into smaller pull requests that each
do one thing and land them in order; never raise the limit, exclude source paths or add the
`large-pr` label yourself.

A dependency a pull request adds must exist on its registry and be pinned (the
`New dependencies` step, CI only). When it fails, find the real package (or drop it and write
the code), and pin it: `pnpm add -E name@x.y.z` or `uv add "name==x.y.z"`. Never switch to a
range, a git or file dependency, or drop the step to pass.

CI enforces that last rule. On every pull request, `verify.yml` compares each cap (complexity,
FTA, cccc, file length, pull request size) and floor (coverage, diff coverage) with the base
branch and fails on one that was loosened or removed, printing `file key: base -> head`.
Tightening is always allowed, and a config that is new on the base (first adoption) passes.
Only a person adds the `loosen-threshold` label that lets a loosening through with a warning;
an agent never adds it.
See "Loosened thresholds (CI)" in the language's reference.

For each gate's typical failure, fix and forbidden shortcut, see "Fixing a failing gate" in
`references/calibration.md`.
