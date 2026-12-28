## Quality gates

Every commit runs the gates in `.pre-commit-config.yaml`; CI (`.github/workflows/verify.yml`)
runs the same hooks over the whole tree on every pull request and every push to `main`. Run
`uv run pre-commit run --all-files` before you say a change is done. After cloning, run
`uv sync && uv run pre-commit install` once.

| Gate | Command | Fails when |
| --- | --- | --- |
| Secrets | gitleaks (pinned in `.pre-commit-config.yaml`; CI scans the new commits) | a staged change or a new commit adds a key, token or password |
| Format, lint, import order | `uv run ruff check --fix` and `uv run ruff format` | any Ruff error |
| Slop patterns | `uv run ruff check` (`E722`, `BLE001`, `ERA001`, `S101`) | a bare or blind `except`, commented-out code, or an `assert` outside `tests/` |
| Suppressions | `uv run ruff check` (`PGH003`, `PGH004`, `RUF100`) | a bare `# noqa` or `# type: ignore`, or a `# noqa` that suppresses nothing (`--fix` removes it) |
| Skipped tests | `uv run python scripts/check_test_skips.py` (the `test-skips` hook) | a `pytest.mark.skip`, `skipif` or `xfail`, or a `pytest.skip()` call, has no `reason=` |
| Tests without assertions | `uv run python scripts/check_test_assertions.py` (the `test-assertions` hook) | a test has no `assert`, `pytest.raises` (or `warns`, `fail`), mock or `unittest` assertion, or call to an `assert_...` helper; it prints `path:line` |
| TODO comments | `uv run python scripts/check_todos.py` (the `todo-check` hook) | a `TODO`, `FIXME`, `XXX` or `HACK` comment, test files included, has no `#123` or `http(s)://` link on the same line; it prints `path:line` |
| Types | `uv run mypy` (strict) | any mypy error |
| Tests and coverage | `uv run pytest` (pytest-cov) | a test fails, or coverage drops below `fail_under` in `pyproject.toml` |
| Diff coverage | diff-cover on `coverage.xml` in `verify.yml` (pull requests only, CI only) | under 80% of the lines the pull request changes are covered; it lists each file and its missing lines. Files excluded from coverage are skipped |
| Pull request size | `python3 scripts/check_pr_size.py --base origin/main` (`pr-size.toml`; the `pr-size` job in `verify.yml`, pull requests only) | the pull request adds plus deletes more than `max-lines` lines; lockfiles and generated paths in `exclude` do not count |
| New dependencies | `python3 scripts/check_new_deps.py --base origin/main` (the `New dependencies` step in `verify.yml`, pull requests only) | a dependency the pull request adds to a `pyproject.toml` is not on PyPI, its version was never published, or it is not pinned with `==x.y.z` |
| Function complexity | `uv run complexipy` (cognitive); Ruff `C901` and `PLR091x` (cyclomatic, size) | a function is above a limit |
| File length | `uv run python scripts/check_file_length.py` (the `file-length` hook; `file-length.toml`: `max-lines`, `include`, `exclude`; tests, generated files and lockfiles are excluded) | a source file has more lines than `max-lines`; it prints each path, its line count and the limit |
| Duplication | `uv run pre-commit run jscpd --all-files` (`.jscpd.json`) | duplication is above `threshold` % |
| Import boundaries | `uv run lint-imports` (import-linter, `[tool.importlinter]`) | an import cycle, or an import from a layer above (layers listed in `layers`; empty by default, so only cycles fail) |
| Dead code | `uv run vulture` | an unused function, class, variable or import |
| Dependencies | `uv run deptry .` | an unused, missing or transitive dependency |
| Dependency audit | pip-audit through `uvx` in `verify.yml` (CI only) | a locked production dependency (`[project] dependencies`; not dependency groups or extras) has a known advisory, or the advisory service is unreachable |

When a gate fails, fix the code, not the gate. The fix and the forbidden shortcut for each gate
are in "Fixing a failing gate" in `references/calibration.md` of the quality-gates skill:

- Complexity or size: split the function along its responsibilities; extract named helpers and
  replace branch ladders with lookup tables or early returns.
- File length: split the module by responsibility into smaller modules and import them back.
  Never raise `max-lines`, add the file to `exclude` or join lines to get under the limit.
- Duplication: extract the shared logic once, or accept the copy only when the two copies are
  expected to diverge.
- import-linter: move the shared code into a lower module to break the cycle, or import
  downward only. Do not add `ignore_imports` to land a change.
- vulture: delete the dead code. For a name a framework calls by reflection (a route, a
  fixture, a CLI command), add its decorator to `ignore_decorators` or the name to
  `ignore_names` in `[tool.vulture]`.
- deptry: remove the unused dependency, or add the missing one with `uv add`.
- Coverage: add tests for the code you changed, or list a file in `[tool.coverage.run] omit`
  only when it does nothing but drive an external service.

Skipped test: make the test pass or delete it, never skip it to land a change; a skipped test
silently stops testing. A skip stays only for what is not the test's fault (a platform, an
optional dependency, a tracked bug), with `reason=` saying which. The TypeScript template
refuses every skip because `it.skip` cannot carry a reason; pytest prints this one.

Test without an assertion: assert what the code returns or changes, or delete the test. A test
that only runs the code raises coverage and proves nothing. For code that must raise, use
`pytest.raises`; name a helper that asserts `assert_...`, so the hook sees it. Never pass with
`assert True`, an assertion that cannot fail, or by removing the `test-assertions` hook.

Suppression: fix the finding, never silence it. A bare `# noqa` or `# type: ignore` is
refused because it hides every rule on the line, including the next one; an unused `# noqa`
is refused, and `ruff check --fix` deletes it. Where a suppression must stay, name the code
and say why: `# noqa: E722  <why>`, `# type: ignore[attr-defined]  # <why>`. Never add the
file to `per-file-ignores` or drop a code from `extend-select` to pass.

TODO comment: do the work now and delete the comment, or open an issue and put its number or
link on the same line: `# TODO(#123): retry on timeout`. Never invent a reference, reword the
tag (`ToDo`, `NOTE`) or move the reference to the next line to pass.

gitleaks: when it prints `leaks found`, remove the secret, read it from the environment, and
tell the user to rotate it; it was on disk and may be in a commit already. A false positive (a
fake test value) is allowed only with a `# gitleaks:allow <why>` comment on that line or an
`[[allowlists]]` entry in `.gitleaks.toml` whose `description` says why, never to land a real
secret. When the hook says gitleaks is missing, run the install command it prints.

Dependency audit: when it lists an advisory, upgrade the dependency to the fixed version it
names (for a transitive one, upgrade what pulls it in). Allow-list an advisory only when no
fixed version exists, never to land a change: add `--ignore-vuln <ID>` to the pip-audit line in
`verify.yml` and write the ID and the reason in the comment above the step. When the step fails
because the advisory service is unreachable, it is an outage, not a finding: rerun the job.

Diff coverage: add tests that run the lines it lists, even when the total is above
`fail_under`. Lower `--fail-under=80` only when the repo owner asks, in its own commit; never
add a file to `omit` to pass. Reproduce it with `uv run pytest`, then `uvx --from
diff-cover==12.0.0 diff-cover coverage.xml --compare-branch=origin/main`.

After a change that improved a metric, run `uv run pytest`, then
`uv run python scripts/metrics_ratchet.py`. It reads the highest complexipy complexity, the
coverage total and the longest checked file, lowers `max-complexity-allowed` and raises
`fail_under` in `pyproject.toml`, lowers `max-lines` in `file-length.toml`, and never loosens
one. It runs by hand only, not in the hooks or `verify.yml`. When a
measurement is missing (no `.coverage` data, complexipy not installed) it exits 2, names the
measurement and changes nothing. Commit its change on its own.

Pull request size: a pull request over `max-lines` changed lines fails the `pr-size` job.
Split the change into smaller pull requests that each do one thing (a refactor first, then the
feature; one module at a time) and open them in order. Never raise `max-lines` in
`pr-size.toml`, add source paths to `exclude`, or add the `large-pr` label: only a person adds
it, for a change that cannot be split.

New dependencies: add a package only after checking its real name on pypi.org, and pin it with
`uv add "name==x.y.z"` (`uv add` alone writes `>=`). When the `New dependencies` step fails,
fix the name or drop the package; never switch to a range, a wildcard, a URL or a git source
to pass.

A pull request that loosens a threshold fails CI: the `Thresholds not loosened` step compares
every cap and floor with the base branch and prints `file key: base -> head` for each one
raised, lowered or removed. Tightening is always allowed, and a config new to the repo (first
adoption) passes. The only override is the `loosen-threshold` label, and only a person adds it;
never add it, or ask for it, to land your change.

A threshold changes only on purpose, in its own commit that says why. Never bypass a hook with
`--no-verify` to land a change; it is for emergencies, and CI still runs.
