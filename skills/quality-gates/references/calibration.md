# Calibrating the gates on an existing codebase

The template thresholds are the target. A codebase that predates the gates usually exceeds
some of them. The aim is a green run on the day the gates land, with no gate weaker than the
code already is, so that nothing gets worse from then on (a ratchet).

Measure every gate before choosing a number. Never pick a threshold without the measurement
in front of you.

## 1. Mechanical fixes first

| | TypeScript | Python |
| --- | --- | --- |
| Safe fixes | `pnpm exec biome check --write` | `uv run ruff check --fix && uv run ruff format` |
| Unsafe fixes (only if the user agrees; review the diff) | `pnpm exec biome check --write --unsafe` | `uv run ruff check --fix --unsafe-fixes` |
| What remains, by rule | `pnpm exec biome check --max-diagnostics=none 2>&1 \| grep -oE 'lint/[a-zA-Z]+/[a-zA-Z]+' \| sort \| uniq -c \| sort -rn` | `uv run ruff check --statistics --exit-zero` |

Commit the formatting pass on its own, then list what remains.

## 2. Measure each gate

TypeScript:

| Gate | Measure with | Read |
| --- | --- | --- |
| Biome cognitive complexity | `pnpm exec biome lint --only=complexity/noExcessiveCognitiveComplexity --max-diagnostics=none` | the highest score reported |
| Biome function length | `pnpm exec biome lint --only=complexity/noExcessiveLinesPerFunction --max-diagnostics=none` | the longest function |
| FTA | `pnpm exec fta . --config-path fta.json --json` | the highest `fta_score` |
| File length | `node scripts/file-length.ts --json` | `longest` (the line count of the longest checked file) |
| jscpd | `pnpm exec jscpd .` | the "Total" duplication % |
| cccc | `node scripts/cccc-check.ts` | `cognitive max`, `cyclomatic max` in the summary line |
| Coverage | `pnpm exec vitest run --coverage` with `thresholds` removed | lines and functions % per area |
| Diff coverage | `pnpm test`, then `uvx --from diff-cover==12.0.0 diff-cover coverage/lcov.info --compare-branch=origin/main --fail-under=80` on a branch | the "Coverage" % and each file's missing lines |
| knip | `pnpm lint:unused` | each finding |
| Focused and skipped tests | `pnpm exec biome lint --only=suspicious/noFocusedTests --only=suspicious/noSkippedTests --max-diagnostics=none` | each finding |
| Tests without assertions | `pnpm exec vitest run` with `requireAssertions` on | each test failing with `expected any number of assertion, but got none` |
| Suppressions | `pnpm exec biome lint --only=suspicious/noTsIgnore --max-diagnostics=none` and `node scripts/ts-directives.ts` | each finding and each `path:line` |
| TODO comments | `node scripts/todo-check.ts` | each `path:line` it lists |
| dependency-cruiser | `pnpm metrics:deps` | the violation count in the summary and each rule name |
| tsc strict flags | `pnpm typecheck` after each added flag | error count per flag |
| gitleaks | `gitleaks git --redact --verbose` (the whole history) | each finding's `RuleID`, `File` and `Fingerprint` |
| pnpm audit | `pnpm audit --prod --audit-level=high` | each advisory's package, GHSA link and patched versions |

Python:

| Gate | Measure with | Read |
| --- | --- | --- |
| Cognitive complexity | `uv run complexipy --sort desc --top 10 --plain` | the highest score |
| Cyclomatic complexity and size | `uv run ruff check --select C901,PLR0911,PLR0912,PLR0913,PLR0915 --exit-zero --output-format concise` | the highest value in each `(n > limit)` |
| jscpd | `uv run pre-commit run jscpd --all-files` | the "Total" duplication % |
| Coverage | `uv run pytest --cov-fail-under=0` | total and per-file % |
| Diff coverage | `uv run pytest`, then `uvx --from diff-cover==12.0.0 diff-cover coverage.xml --compare-branch=origin/main --fail-under=80` on a branch | the "Coverage" % and each file's missing lines |
| File length | `uv run python scripts/check_file_length.py --json` | the first entry's `lines` (files are sorted longest first) |
| Skipped tests | `uv run python scripts/check_test_skips.py` | each `file:line` it lists |
| Tests without assertions | `uv run python scripts/check_test_assertions.py` | each `file:line` it lists |
| Suppressions | `uv run ruff check --select PGH003,PGH004,RUF100 --no-fix --exit-zero --output-format concise` | each `file:line` and its code |
| TODO comments | `uv run python scripts/check_todos.py` | each `path:line` it lists |
| vulture | `uv run vulture` | each finding |
| deptry | `uv run deptry .` | each finding |
| import-linter | `uv run lint-imports` | the "broken" count and each contract name |
| mypy strict | `uv run mypy` with `strict = true`, then without | the error count in the last line |
| gitleaks | `gitleaks git --redact --verbose` (the whole history) | each finding's `RuleID`, `File` and `Fingerprint` |
| pip-audit | `uv export --frozen --no-default-groups --no-emit-project --format requirements-txt -o /tmp/req.txt && uvx --from pip-audit==2.10.1 pip-audit --strict --disable-pip -r /tmp/req.txt` | each advisory's ID and fix version |

## 3. Choose thresholds

- **At or under the template target:** keep the target.
- **Over the target, a handful of offenders (≲5):** keep the target and fix or split those
  functions/files now if the change is small and tests cover them. Otherwise suppress each
  one where it is, with a reason, and keep the target:

  | Gate | TypeScript | Python |
  | --- | --- | --- |
  | Lint rule or complexity | `// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy parser, split tracked in #123` | `# noqa: C901  legacy parser, split tracked in #123` |
  | complexipy | | `# complexipy: ignore (legacy parser, #123)` on the `def` line |
  | cccc (no per-function ignore) | add the file to `exclude` in `cccc.toml`, with the reason in a comment; Biome still checks its other functions | |
  | FTA | add the file to `exclude_filenames` in `fta.json` | |
  | Duplication | `// jscpd:ignore-start` / `// jscpd:ignore-end` | `# jscpd:ignore-start` / `# jscpd:ignore-end` |
  | Types | `// @ts-expect-error reason` | `# type: ignore[code]  # reason` |

- **Over the target broadly:** set the threshold to the measured worst value (rounded up to
  the next 5), write the target next to it, and tell the user. TOML holds comments:
  `max-cognitive = 65  # target 40; lower as the parser is split` in `cccc.toml`, or
  `max-complexity-allowed = 30  # target 15` in `[tool.complexipy]`. JSON configs cannot
  hold comments: record the target in the quality-gates section of the repo's agent
  instructions instead.
- **File length:** the target is the template's limit (400 lines). When a handful of files
  exceed it, split them now if tests cover them. Otherwise set the limit to the longest
  checked file's line count rounded up to the next 10, and record the target: in a comment
  next to `max-lines` in `file-length.toml` (`max-lines = 1210  # target 400; lower as
  billing.py is split`), or for `file-length.json`, which holds no comments, in the
  quality-gates section of the agent instructions. A file at the limit passes, so the
  rounded value is green on day one. Do not exclude a long source file to pass; the
  exclusions are for code nobody edits by hand (tests, generated files, lockfiles). If the
  repo keeps tests or generated code elsewhere, add that pattern to `exclude` and say so.
- **Coverage:** set each floor a few points under the measured value, so the next commit
  cannot lower it. Gate only the logic layers (domain, utils, data access): `coverage.include`
  and `thresholds` in Vitest, `[tool.coverage.run] source` in Python. A codebase with no tests
  starts with the include pointing at the folder the user wants tested first and a floor of 0,
  raised as tests land; do not gate UI components by unit coverage.
- **Diff coverage:** the default is 80% of the lines each pull request changes, and it needs
  no calibration: it measures only new and edited lines, so existing untested code never fails
  it, and files excluded from coverage are skipped. Keep 80 even when the total floor is
  lower. Lower it only when the repo owner asks (a repo where most changes touch code that
  is hard to unit test), in its own commit with the reason; never to land a change.
- **knip, vulture:** fix real dead code. For a false positive (a file loaded by a framework, a
  handler registered by a decorator, a name called by reflection), add it to knip's `entry` or
  `ignore`, or to vulture's `ignore_decorators`, `ignore_names` or `exclude`. Unused
  dependencies that the build really needs go in knip's `ignoreDependencies` or deptry's
  `per_rule_ignores`, with the reason in the commit message.
- **dependency-cruiser:** the default is 0 violations. When the repo already has some, break
  the cycle (move the shared code into a lower module). When there are too many to fix now,
  record the count and ratchet it down with a baseline:
  `pnpm exec depcruise-baseline src --config .dependency-cruiser.cjs` writes
  `.dependency-cruiser-known-violations.json`; commit it, add `--ignore-known` to the
  `metrics:deps` script so verify, the hooks and CI ignore only those violations, and write the
  count in the quality-gates section of the agent instructions. A new violation still fails.
  After each fix, rerun the baseline command so the file only shrinks. Or fill `LAYERS` only
  with the layers that are already clean.
- **import-linter:** the default is 0 broken contracts. When the repo already has violations,
  break the cycle (move the shared code into a lower module). When there are too many to fix
  now, list each known import in `ignore_imports` of the broken contract
  (`"your_package.a -> your_package.b"`), with a comment giving the reason and the count in
  the quality-gates section of the agent instructions. A new violation still fails. Remove
  entries as they are fixed; never add one to land a change. Or fill `layers` only with the
  layers that are already clean.
- **gitleaks:** the default is 0 findings, and there is no threshold. The hook scans only
  staged changes and CI only the new commits, so a secret already in the history does not
  fail them, but it is still live. Tell the user about each one: it must be rotated (removing
  it from the code does not revoke it). Once it is rotated, put its `Fingerprint` in
  `.gitleaksignore` under a `#` comment saying when it was rotated, so a later full scan is
  clean. For a false positive in new code, see "Secrets (gitleaks)" in the language's
  reference.
- **Dependency audit:** the default is 0 high or critical advisories (pnpm) or 0 known
  advisories (pip-audit), and there is no threshold. Upgrade each vulnerable dependency to its
  fixed version now; it is usually a lockfile change. Allow-list an advisory only when no fix
  exists or the vulnerable code is unreachable, with the reason, the date and who allowed it
  written next to the entry (`audit.ignore` in `pnpm-workspace.yaml`, or
  `--ignore-vuln` with a comment in `verify.yml`; see "Dependency audit" in the language's
  reference). Remove the entry once a fix ships.
- **Focused and skipped tests:** the default is 0 findings, and there is no threshold. Remove
  every `.only` now. For each existing skip, run the test: if it passes, unskip it; if it
  fails, list it for the user, who decides between fixing it now and deleting it. In Python a
  skip about the environment (a platform, an optional dependency) or a tracked bug may stay
  once it has a `reason=` saying so. In TypeScript, a skip the user wants to keep for now is
  suppressed in place with the reason (`// biome-ignore lint/suspicious/noSkippedTests: flaky
  on CI, fix tracked in #123`), counted in the quality-gates section of the agent
  instructions, and removed when it is fixed; never add one to land a change.
- **Tests without assertions:** the default is 0, and there is no threshold. For each one the
  measure lists, add an assertion on what the test's name promises; when it promises nothing the
  code can be checked for, delete it. The coverage floor may drop with it: that coverage was not
  real, so set the floor to the new measured value with the target recorded. When the list is too
  long to fix now, ask the user before leaving the gate out, and record it in the quality-gates
  section of the agent instructions.
- **tsc strict flags:** add `strict` first. Add `noUncheckedIndexedAccess` only if its error
  count is small enough to fix now or the user agrees to fix them; it is the most valuable and
  the noisiest. The rest (`noFallthroughCasesInSwitch`, `noImplicitOverride`,
  `verbatimModuleSyntax`, `isolatedModules`) are cheap.
- **mypy strict:** `strict` is global. When a few legacy modules hold most of the errors,
  keep `strict = true` and relax only those modules in a `[[tool.mypy.overrides]]` block
  (`disallow_untyped_defs = false`, or `ignore_errors = true` as a last resort), with the
  target recorded in a comment.
- **Filename convention (TypeScript):** match what the repo already does (`git ls-files
  'src/**' | head -50`). React repos often use PascalCase components: `"filenameCases":
  ["kebab-case", "PascalCase"]`, or drop the rule. Renaming files is a separate change the
  user must approve.

## 4. Ratchet

Whatever was loosened is recorded with its target. Each later change that brings the worst
value down may lower a limit in the same commit, and one that raises coverage may raise its
floor. A limit never goes up, and a coverage floor never goes down, to let a new change
through.

In a TypeScript repo, `pnpm test` then `pnpm metrics:ratchet` does the tightening: it reads
the FTA and cccc JSON output and `coverage/coverage-summary.json`, then rewrites `score_cap`
in `fta.json`, `max-cognitive` and `max-cyclomatic` in `cccc.toml`, and the `lines` and
`functions` floors in `vitest.config.ts` to the measured values (coverage rounded down to a
whole percent; the FTA cap rounded up to a whole number, because fta-cli ignores a
`fta.json` with a decimal `score_cap`). It prints `file: key old -> new` per change, never loosens a threshold, and
changes nothing if a report or config is missing or unparseable. Run it after a change that
improved a metric, and commit the result on its own with the numbers. It does not know your
targets: a threshold recorded as "target 40" in a comment stays a comment. Limits: `fta --json`
leaves out files under `exclude_under`, which `score_cap` still covers, so the new cap comes from
the reported files only (the script prints a note). It reads one coverage total, so it refuses a
`vitest.config.ts` with several threshold globs or `perFile`: edit those by hand. A missing key
is skipped with a warning on stderr. It also lowers `maxLines` in `file-length.json` to the
longest file `scripts/file-length.ts` checks, so a split file tightens the limit.

In a Python repo, `uv run pytest` then `uv run python scripts/metrics_ratchet.py` does the
same for `pyproject.toml`: it lowers `max-complexity-allowed` in `[tool.complexipy]` to the
highest complexity complexipy reports and raises `fail_under` to the `coverage json` total
(rounded down), and lowers `max-lines` in `file-length.toml` to the longest file
`scripts/check_file_length.py` checks, and never the other way. It is run by hand, not in
`verify.yml`, and exits 2 without writing when a measurement is missing. Details in
`python.md`, "Ratchet the thresholds".

To find out what can be tightened now (limits lowered, coverage floors raised), run the audit
in `SKILL.md` ("Audit an existing setup"): it measures every gate with the commands in §2 and
proposes only tighter thresholds.

## 5. Mutation score (optional)

Only when the repo adopts the optional mutation testing gate ("Mutation testing (optional)"
in the language's reference). The minimum is a floor: `thresholds.break` in
`stryker.config.json`, `[tool.mutation-score] min-score` in `pyproject.toml`. The template's
60 is the target.

**Measure the starting score** over every file the gate mutates, before you set the floor:

| | Measure with | Read |
| --- | --- | --- |
| TypeScript | `pnpm mutation`, or run `mutation.yml` by hand with `all` checked | the `All files` row, `% Mutation score` `total` column |
| Python | `uv run --group mutation python scripts/check_mutation_score.py --all`, or `mutation.yml` with `all` | `mutation score N%` in the last line |

Both print the score whether the run passes or not. On a large codebase the full run takes
hours: run it once, in CI or overnight, not in a loop.

**Set the floor:**

- **At or above the target:** keep the target.
- **Under the target:** set the floor to the measured score rounded down to the next 5 (52.8
  becomes 50), and record the target: `min-score = 50  # target 60` in `pyproject.toml`, or,
  for `stryker.config.json`, in the quality-gates section of the agent instructions. A run
  that scores at the floor passes, so the gate is green on day one.
- **Under 30:** the tests mostly run code without checking what it returns. Tell the user,
  and add assertions to the core logic before adopting the gate; a floor this low proves
  little.

The weekly run scores only the files changed since the base, so its score moves more than
the total: a week that touched one well-tested file scores high, one that touched a legacy
module scores low. A changed file under the floor is the signal the gate exists for: its
tests do not pin its behaviour.

**Ratchet upward only.** Raise the floor when the weekly runs show the tests got stronger:
after four scheduled runs in a row that each scored at least 5 points above it, raise it to
the lowest of those four scores rounded down to the next 5, never above the target unless the
user asks. Raise it in its own commit with the scores in the message ("Raise the mutation
floor from 50 to 60: last four runs 68, 71, 66, 74"). Never lower it to let a run pass. When
a run fails, add tests that kill the listed survivors, or delete the code no test needs. An
equivalent mutant (one that changes no behaviour) is disabled in place with a reason
(`// Stryker disable next-line <mutator>: <why>`, `# pragma: no mutate  (<why>)`), never by
lowering the floor. Lower it only when the user asks, in its own commit, with the reason.

Neither `metrics:ratchet` nor `metrics_ratchet.py` reads the mutation score, and the
threshold check in `verify.yml` does not watch the floor: raising it is a manual edit, and a
lowered floor is caught in review only.

## Fixing a failing gate

A failing gate points at code. The cheapest move is to loosen the gate; take the fix below
instead. A threshold or an ignore list changes only when the user asks, in its own commit,
with the reason (§3 and §4 above).

| Gate | Typical failure | Fix | Forbidden shortcut |
| --- | --- | --- | --- |
| Format, lint, import order | Biome or Ruff reports a style or lint error, including `noExplicitAny`, `noNonNullAssertion` or `noEmptyBlockStatements` | Run the safe fixer (§1), then fix the rest by hand. Use `unknown` and narrow it instead of `any`; check for `null` or `undefined` instead of `!`; put a statement or a comment saying why in an empty block, or delete the block | Turning the rule off or adding a blanket ignore |
| Cognitive complexity per function | A function scores above the limit | Split it along its responsibilities; use early returns and lookup tables | Raising the limit or adding `biome-ignore` / `complexipy: ignore` |
| Cyclomatic complexity and size per function | A function has too many branches, arguments or lines | Extract named helpers; replace branch ladders with a table | Raising `max-cyclomatic`, `maxLines` or the `PLR` limits, or excluding the file |
| Bare `except` | Ruff `E722`: `except:` also catches `KeyboardInterrupt` and `SystemExit` | Catch the specific exception the code can recover from, and let the rest propagate | `except Exception:`, `# noqa: E722` or removing `E722` from `extend-select` |
| Blind `except Exception` | Ruff `BLE001`: the handler hides every failure | Catch the narrow type (`ValueError`, `OSError`); at a true boundary, log with `logging.exception` and re-raise | `# noqa: BLE001` to land a change, or removing `BLE001` from `extend-select` |
| Commented-out code | Ruff `ERA001`: code left in a comment | Delete it; git keeps the history. Keep a real explanatory comment in prose | Rewording the code until the rule stops matching, `# noqa: ERA001` or removing `ERA001` |
| `assert` in production code | Ruff `S101`: `python -O` strips asserts, so the check can vanish | Raise a real error (`ValueError`, `TypeError`) or narrow the type with an `isinstance` check; keep `assert` in `tests/` | `# noqa: S101` in `src/`, widening the `tests/**` exemption or removing `S101` |
| Types | `tsc` or mypy reports an error | Fix the type at its source; narrow with a type guard | `any`, `as` casts, a `@ts-expect-error` or `# type: ignore[code]` added to land a change, or relaxing `strict` |
| Tests and coverage | A test fails, or coverage drops below the floor | Fix the code, or add tests for the logic you changed | Lowering the floor, deleting the test or growing `omit` / `exclude` |
| Diff coverage | The `Diff coverage` step prints `Failure. Coverage is below 80%.` and `src/lib/billing.ts (25.0%): Missing lines 5-7` for each file, or `coverage/lcov.info is missing` / `coverage.xml is missing` | Add tests that run the listed lines; delete changed code no test needs. A missing report means the `lcov` reporter or `--cov-report=xml` was dropped: put it back | Lowering `--fail-under=80`, moving the file out of `coverage.include` / `source` or into `exclude` / `omit`, `continue-on-error`, dropping the step, or tests that run the lines without asserting anything |
| Focused tests | Biome `lint/suspicious/noFocusedTests`: `Don't focus the test.` on an `it.only`, `describe.only` or `test.only`, so the rest of the suite stopped running | Remove `.only` and run the whole suite; fix what the other tests now report | A `biome-ignore` comment, turning the rule off, or moving the other tests out of the suite |
| Skipped tests | Biome `lint/suspicious/noSkippedTests`: `Don't disable tests.` on an `it.skip`, `describe.skip` or `xit`; or `check_test_skips.py`: `tests/test_x.py:6: pytest.mark.skip has no reason=` (also `skipif`, `xfail`, `pytest.skip()`) | Make the test pass or delete it, never skip it. In Python only, a skip about the environment (a platform, an optional dependency) or a tracked bug stays, with `reason=` saying so | Skipping a failing test to land a change, a vague `reason="flaky"`, commenting the test out, a new `biome-ignore` comment, or removing the rule or the `test-skips` hook |
| Tests without assertions | Vitest: `Error: expected any number of assertion, but got none` under the test's name; or `check_test_assertions.py`: `tests/test_x.py:4: test_greet_runs has no assertion` | Add a real assertion on what the code returns, raises or changes (`expect(greet("Ada")).toBe("Hello, Ada!")`, `assert greet("Ada") == "Hello, Ada!"`, `pytest.raises`), or delete the test. A Python helper that asserts is named `assert_...` | Suppressing it: `expect(true).toBe(true)`, `assert True` or a matcher that cannot fail (`toBeDefined()` on a constant), setting `requireAssertions` to `false`, removing the `test-assertions` hook, or renaming the test so it is not collected |
| Suppressions | Ruff `PGH004` `Use specific rule codes when using noqa`, `PGH003` `Use specific rule codes when ignoring type issues` or `RUF100` `Unused noqa directive`; Biome `lint/suspicious/noTsIgnore`; or `ts-directives: src/a.ts:4: @ts-expect-error has no description` (also `@ts-nocheck`) | Fix the finding the suppression hid. One that must stay names its rule and says why: `# noqa: E722  <why>`, `# type: ignore[attr-defined]  # <why>`, `// @ts-expect-error <why>`; delete an unused `noqa`. An adopting repo fixes or codes each existing bare suppression (list them with §2) before it commits the rules | Excluding files (`per-file-ignores`, `extend-exclude`, Biome `includes`) or removing `PGH003`, `PGH004`, `RUF100`, `noTsIgnore` or `metrics:ts-directives`; a description that says nothing (`// @ts-expect-error fix`) |
| TODO comments | `todo-check: 1 comment(s) without an issue reference:` then `src/billing.ts:12: // TODO: handle errors` for each `TODO`, `FIXME`, `XXX` or `HACK` comment with no `#123` or `http(s)://` link on its line (test files included) | Do the work and delete the comment, or open an issue and put its reference on the same line: `TODO(#123): retry on timeout`. An adopting repo links each existing TODO to an issue or removes it before it commits the gate: there is no baseline file and no excluded path | A fake reference (`#0`, `#1`, a link to nothing), rewording the tag (`ToDo`, `T0D0`, `NOTE`) to slip past, moving the reference to another line, adding a baseline or an exclude list, or removing `metrics:todo-check` or the `todo-check` hook |
| File maintainability | A file's FTA score is above `score_cap` | Split the file by responsibility | Raising `score_cap` or adding the file to `exclude_filenames` |
| File length | `file-length: 1 file(s) over the limit of 400 lines:` then `src/billing.ts: 431 lines (limit 400)` for each file | Split the file by responsibility: move each cohesive group of functions or classes into its own module and import it back | Raising `maxLines` / `max-lines`, adding the file or its folder to `exclude`, narrowing `include`, or joining lines to get under the limit |
| Duplication | jscpd finds clones above the threshold | Extract the shared logic once | Raising `threshold` or wrapping the clone in `jscpd:ignore` |
| Import boundaries | A cycle, or an import from a layer above | Move the shared code into a lower module; make the import point down | Adding a rule exception, an `ignore_imports` entry or emptying `LAYERS` / `layers` |
| Dead code and dependencies | knip, vulture or deptry reports an unused or missing item | Delete the dead code; add or remove the dependency | Adding it to `ignore` lists or lowering vulture's confidence to hide it |
| Secrets | gitleaks prints `leaks found: N` with the `RuleID`, `File` and `Line` of each finding (for example `RuleID: aws-access-token`) | Remove the secret from the change and read it from the environment or a secret manager; rotate it, because it was on disk and may already be in a commit or a log; in tests use an obviously fake value built at runtime | Allow-listing a real secret (`.gitleaks.toml`, `.gitleaksignore` or a `gitleaks:allow` comment), `--no-verify`, or only removing the line while leaving the secret live |
| Dependency audit | `pnpm audit` prints `N vulnerabilities found` with each package, its patched versions and its GHSA link; pip-audit prints a table of name, version, advisory ID and fix versions | Upgrade the dependency to a fixed version (for a transitive one, upgrade what pulls it in or add an override). Only when no fix exists, allow-list the advisory with its reason next to the entry (`audit.ignore` in `pnpm-workspace.yaml`, or `--ignore-vuln` with a comment in `verify.yml`). When the advisory service is unreachable, rerun the job | Allow-listing an advisory that has a fix, an entry without a reason, `--ignore-registry-errors`, `continue-on-error`, lowering `--audit-level`, or moving the dependency to `devDependencies` / a dependency group to hide it |
| New dependencies | The `New dependencies` step prints `new-deps: 1 of 2 added dependency(ies) failed.` and a table row such as `\| left-padd \| 1.3.0 \| package.json \| dependencies \| no such package \| yes \| FAIL \|`, or `no (use an exact version)` / `no (use ==x.y.z)` in the Pinned column | Find the package the code meant (its real name on npmjs.com or pypi.org), or drop it and write the few lines yourself; pin it to a published version with `pnpm add -E name@x.y.z` or `uv add "name==x.y.z"`. When the registry is unreachable (exit 2), rerun the job | Switching to a range, a tag, `*`, a git, file or URL dependency, moving it to `peerDependencies`, or dropping the step from `verify.yml` |
| Loosened thresholds | The `Thresholds not loosened` step prints `file key: base -> head` for each cap raised, floor lowered or key removed against the pull request's base, or `file: unparseable` | Revert the threshold and fix the code until it passes the base's value. A loosening the user asked for goes in its own commit with the reason, and a person adds the `loosen-threshold` label | An agent adding the label, deleting or renaming the config or key, moving the threshold into a variable, or dropping the step from `verify.yml` |
| Pull request size | The `pr-size` job prints `pr-size: 812 changed lines in 14 file(s), over the limit of 500. Largest:` then `src/billing.ts: 310 lines` for up to ten files | Split the change into smaller pull requests that each do one thing (a refactor, then the feature; one module per pull request), stacked on each other when they depend; land each green. A change that cannot be split goes to a person, who decides whether to add the `large-pr` label | An agent adding the `large-pr` label, raising `maxLines` / `max-lines`, adding source paths to `exclude`, squashing unrelated work into a "cleanup", or dropping the job from `verify.yml` |
| Git hooks | A hook rejects the commit | Read the failing gate's output and fix that gate | `git commit --no-verify` or editing the hook |
| CI | `verify.yml` fails on a pull request | Reproduce it locally with `pnpm verify` or `uv run pre-commit run --all-files` and fix the cause | Skipping the step, `continue-on-error` or retrying until it passes |
| One command for everything | `pnpm verify` or `pre-commit run --all-files` fails | Fix the first failing gate in the output, then rerun | Dropping a step from the command |
