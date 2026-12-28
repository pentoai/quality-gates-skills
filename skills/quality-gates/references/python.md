# Python

The templates in `templates/python/` assume uv, a `pyproject.toml` at the repo root, the src
layout (`src/<package>/`), tests in `tests/`, and GitHub Actions. The variants below cover the
rest. Change only what the repo needs.

## Install

```sh
uv add --dev ruff mypy pytest pytest-cov complexipy vulture deptry import-linter==2.17 pre-commit
```

`import-linter` is pinned with `==` so a new release cannot change the gate. `uv.lock` pins the exact versions for every machine and CI. jscpd is not a Python package:
pre-commit installs it into its own Node environment from the `jscpd` hook (it uses the
system Node when there is one and downloads one otherwise).

## Copy the templates

| Template | Destination | Adapt |
| --- | --- | --- |
| `pyproject-fragment.toml` | merge into `pyproject.toml` | `your_package` (coverage `source`, deptry `known_first_party`) and `src/`; `[tool.mypy] files`; `[tool.importlinter] root_package` (set it to the import package) and the `layers` list (fill it with the package's modules, top layer first; leave it empty when none are clear yet); coverage `source` to the logic layers; vulture settings per framework (below) |
| `.pre-commit-config.yaml` | `.pre-commit-config.yaml` | nothing for the default layout; keep the `gitleaks` hook first |
| `.jscpd.json` | `.jscpd.json` | `ignore` |
| `file-length.toml` | `file-length.toml` | `exclude` for test or generated folders the defaults miss |
| `pr-size.toml` | `pr-size.toml` | `exclude` for generated paths the defaults miss; never source |
| `scripts/metrics_ratchet.py` | `scripts/metrics_ratchet.py` | nothing |
| `scripts/check_file_length.py` | `scripts/check_file_length.py` | nothing |
| `scripts/check_thresholds.py` | `scripts/check_thresholds.py` | nothing |
| `scripts/check_pr_size.py` | `scripts/check_pr_size.py` | nothing |
| `scripts/check_new_deps.py` | `scripts/check_new_deps.py` | nothing |
| `scripts/check_test_skips.py` | `scripts/check_test_skips.py` | the `test-skips` hook's paths when tests are not in `tests/` |
| `scripts/check_test_assertions.py` | `scripts/check_test_assertions.py` | the `test-assertions` hook's paths when tests are not in `tests/` |
| `scripts/check_todos.py` | `scripts/check_todos.py` | nothing |
| `github/workflows/verify.yml` | `.github/workflows/verify.yml` | default branch |
| `quality-gates.md` | append to `AGENTS.md` / `CLAUDE.md` | nothing |
| `mutmut-fragment.toml` | merge into `pyproject.toml` (optional, see "Mutation testing (optional)") | `source_paths` and the test path for the layout; `min-score` to the measured score |
| `scripts/check_mutation_score.py` | `scripts/check_mutation_score.py` (optional) | nothing |
| `github/workflows/mutation.yml` | `.github/workflows/mutation.yml` (optional) | the cron day |
| `scripts/claude_post_edit.py` | `scripts/claude_post_edit.py` (optional, only when the user agrees, see "Claude Code hook (optional)") | nothing |
| `claude/settings-fragment.json` | merge into `.claude/settings.json` (optional, with the script) | the script's path when the project is in a subdirectory |

Then:

- Add `.coverage`, `htmlcov/` and `coverage.xml` to `.gitignore`. Ruff, mypy, pytest and
  complexipy write their caches with their own `.gitignore`.
- Run `uv run pre-commit install` once. Unlike husky, nothing installs the hook on clone, so
  the `quality-gates.md` block tells people and agents to run it after cloning.
- Install the pinned gitleaks binary (see "Secrets (gitleaks)" below), or every hook run
  fails with the install command.
- Run `uv run ruff check --fix && uv run ruff format`, then
  `uv run pre-commit run --all-files`.

The template also selects `E722` (bare except), `BLE001` (blind except), `ERA001`
(commented-out code) and `S101` (assert; exempt under `tests/`). On a repo with existing
violations, follow `calibration.md`. Delete commented-out code (`ruff check --select ERA001
--fix --unsafe-fixes` does it; review the diff). Ruff has no autofix for `E722`, `BLE001` or
`S101`: narrowing an exception is a judgement per site, so name the exception that site can
recover from and never swap in a blanket `except Exception`; replace a production assert with
a real error. A site that must stay gets an in-place `# noqa: <code>` with the reason. Do not
drop a code from `extend-select`.

`S101` is exempt only for `tests/**`. If the repo keeps tests elsewhere (`test_*.py` beside the
code, `src/**/tests/`, `conftest.py`), widen that `per-file-ignores` entry to match its layout
instead of suppressing each assert.

pytest exits with code 5 when it collects no tests, which fails the hook. A repo with no tests
gets its first test for the package's core logic in this change.

Entry points named in `[project.scripts]` are called by the installer, not by code, so vulture
reports them: add their function names to `ignore_names` in `[tool.vulture]`.

## Secrets (gitleaks)

gitleaks is a Go binary, not a Python package, so uv does not install it. The `gitleaks`
hook in `.pre-commit-config.yaml` pins it (`GITLEAKS_VERSION=8.30.1`), scans the staged
changes first, and fails with the install command when gitleaks is missing or is another
version. Install it once per machine:

```sh
mkdir -p ~/.local/bin && curl -sSfL https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz | tar -xz -C ~/.local/bin gitleaks
```

(swap `linux_x64` for `darwin_arm64`, `darwin_x64` or `linux_arm64`, and make sure
`~/.local/bin` is on `PATH`). `verify.yml` downloads the same version, checks it against
`GITLEAKS_SHA256` (the `pre-commit` step needs it too), and scans the pull request's commits
(or the pushed commits on `main`), so a commit made with `--no-verify` is still caught. To move to a new version, change
`GITLEAKS_VERSION` in `.pre-commit-config.yaml` and `verify.yml` and `GITLEAKS_SHA256` from the
release's `checksums.txt`, in one commit.

A real secret is never allowed: remove it, rotate it, and read it from the environment. A
false positive (a test fixture, a public identifier that looks like a key) is allowed in one
of two ways, and the reason is always written down where the allow is:

- One line: end it with a `gitleaks:allow` comment that says why, for example
  `SAMPLE = "..."  # gitleaks:allow fake key for the parser test, not a credential`.
- A file or pattern: a `.gitleaks.toml` at the repo root that keeps the default rules and adds
  an allowlist whose `description` is the reason:

  ```toml
  [extend]
  useDefault = true

  [[allowlists]]
  description = "Recorded HTTP fixtures with fake tokens; nothing in them is a credential"
  paths = ['''^tests/fixtures/http/''']
  ```

Say why in the commit message too. Never widen an allowlist to land a change.

## Dependency audit (CI only)

`verify.yml` runs [pip-audit](https://github.com/pypa/pip-audit) through `uvx`, pinned
(`pip-audit==2.10.1`), after the pre-commit step. `uv export --frozen --no-default-groups
--no-emit-project` writes the locked production dependencies from `uv.lock` to a hashed
requirements file: `[project] dependencies`, direct and transitive. Dependency groups (`dev`
and any other) and optional extras are left out; add `--all-extras` (or `--extra <name>`) to
the export when the extras ship. In a uv workspace, add `--no-emit-workspace` too. pip-audit
audits that file without resolving again (`--disable-pip`), and `--strict` fails the step when a
package cannot be audited instead of skipping it. pip-audit has no severity filter, so any
known advisory fails. It is never in a hook: it needs the network, and a new advisory can fail
it with no code change, so a hook would refuse commits that did not cause the failure.

When the advisory service (the PyPI JSON API) cannot be reached, pip-audit raises a connection
error and the step fails. It does not warn and pass. A red audit step that ends in a
`requests.exceptions` traceback (`ConnectionError`, `ProxyError`, a timeout or an HTTP 5xx) is an
outage, not a finding: rerun the job (GitHub → the run → Re-run jobs → Re-run failed jobs, or
`gh run rerun <run-id> --failed`) once PyPI is back. Locally, the step's two commands reproduce
it (write the export to any path instead of `$RUNNER_TEMP`).

Fix a finding by upgrading the dependency to a fixed version from the report's "Fix Versions"
column (`uv lock --upgrade-package <pkg>`, or raise its lower bound in `pyproject.toml` and run
`uv lock`). Only when no fixed version exists, or the vulnerable code is unreachable, allow-list
the advisory with `--ignore-vuln <ID>` on the pip-audit line, and record the reason in the
comment above the step, one line per ID:

```yaml
      # Ignored advisories (pip-audit --ignore-vuln):
      # - PYSEC-2026-1234 (somepkg <= 1.2.3): no fixed release yet; we never pass untrusted
      #   input to somepkg.parse. Revisit when 1.2.4 ships. Allowed by <name>, 2026-12-05.
      - name: Dependency audit
        run: |
          uv export --frozen --no-default-groups --no-emit-project --format requirements-txt \
            -o "$RUNNER_TEMP/requirements.txt"
          uvx --from pip-audit==2.10.1 pip-audit --strict --disable-pip \
            -r "$RUNNER_TEMP/requirements.txt" --ignore-vuln PYSEC-2026-1234
```

`pnpm pins` reports when pip-audit has a newer release.

## Diff coverage (CI only)

`fail_under` gates the total, so a change can add untested code as long as the total stays
above it. On a pull request, the `Diff coverage` step in `verify.yml` gates the lines the
change adds or edits instead: at least 80% of them must be covered. It runs
[diff-cover](https://github.com/Bachmann1234/diff_cover), pinned, through `uvx` after the
pre-commit step:

```sh
uvx --from diff-cover==12.0.0 diff-cover coverage.xml --compare-branch="origin/$BASE_REF" --fail-under=80
```

- It reads `coverage.xml`, which `--cov-report=xml` in the pytest `addopts` writes on every
  pytest run (the pre-commit step runs the pytest hook). Keep the terminal report next to it.
  A missing report fails the step with `::error::coverage.xml is missing`.
- It diffs `origin/<base branch>...HEAD`; `fetch-depth: 0` on the checkout fetches the base.
- Only files in the report count. Files outside `[tool.coverage.run] source`, or in its
  `omit`, are skipped, so a pull request that changes no covered file passes with
  `No lines with coverage information in this diff.`
- On failure it prints `Failure. Coverage is below 80%.` and each file with its uncovered
  lines: `src/your_package/billing.py (25.0%): Missing lines 5-7`. Add tests that run those
  lines.
- CI only, never a hook: a commit has no pull request base to diff against. To reproduce it,
  run `uv run pytest`, then the command above with `origin/main` in place of
  `origin/$BASE_REF`.
- 80 is the default. Lower it only when the repo owner asks, in its own commit with the reason;
  the threshold check reads `--fail-under` as a floor, so that pull request also needs a
  person's `loosen-threshold` label. Raising it is always allowed. Keep the number on the
  diff-cover command line, where the threshold check reads it.

`pnpm pins` reports when diff-cover has a newer release.

## Suppressions

An agent that cannot fix a finding is tempted to silence it. The template selects three Ruff
rules so that every suppression names what it silences:

- `PGH004` refuses a bare `# noqa`: it silences every rule on the line, including ones that
  start firing later. `# noqa: E722  <why>` is accepted.
- `PGH003` refuses a bare `# type: ignore`: it hides every mypy error on the line.
  `# type: ignore[attr-defined]  # <why>` is accepted.
- `RUF100` refuses a `# noqa` that suppresses nothing, because the finding is gone or the
  rule is not enabled (`# noqa: E501` with `E501` off). The `ruff-check` hook runs
  `--fix --show-fixes`, so it deletes the comment, names `RUF100`, and the commit is refused
  until the fixed file is staged again.

mypy's `strict` already turns on `warn_unused_ignores`, so an unused `# type: ignore[code]`
fails mypy. On an existing codebase, list the bare and unused suppressions with
`references/calibration.md` §2, then fix or code each one; do not add the files to
`per-file-ignores` or `extend-exclude`, or drop the codes from `extend-select`.

## Skipped tests

The `test-skips` hook runs `scripts/check_test_skips.py`, which reads every file under
`tests/` and refuses `@pytest.mark.skip`, `@pytest.mark.skipif` and `@pytest.mark.xfail`
without a non-empty `reason=`, wherever the marker sits (a decorator, `pytestmark`,
`pytest.param(marks=...)`), and a `pytest.skip()` or `pytest.xfail()` call with no reason. It
prints `tests/test_x.py:6: pytest.mark.skip has no reason=` for each one. Neither Ruff nor
pytest has a rule for this, so the script parses the files with `ast`; it needs no
dependency. When tests live elsewhere, pass the paths to the hook entry
(`uv run python scripts/check_test_skips.py tests src/your_package`).

An agent that cannot make a test pass is tempted to skip it, and the suite then silently stops
testing that behaviour. The fix is to make the test pass or delete it, never to skip it. A
skip with a reason is accepted for what is not the test's fault: a platform it cannot run on,
an optional dependency, a bug tracked elsewhere
(`@pytest.mark.skipif(sys.platform == "win32", reason="POSIX file modes")`). pytest prints the
reason with every run (`-rs`), so the skip stays visible.

The TypeScript template refuses every skip instead. The asymmetry is on purpose: `it.skip`
takes no reason the runner keeps, and Biome's `noSkippedTests` cannot require one, so a
TypeScript skip is always unexplained, while a pytest marker carries its reason where it is
read. pytest has no `.only`: focusing is a command-line choice (`-k`, a path), so nothing can
be left focused in a commit.

## Tests without assertions

Agents write tests that run the code and assert nothing: coverage goes up and no behaviour is
checked. The `test-assertions` hook runs `scripts/check_test_assertions.py`, which parses the
`test_*.py` and `*_test.py` files under `tests/` and refuses every test pytest collects that
has none of:

- an `assert` (one on a constant, `assert True`, does not count);
- `pytest.raises`, `warns`, `deprecated_call`, `fail`, `RaisesGroup` or `RaisesExc`;
- a call whose name starts with `assert`: a helper (`assert_valid(order)`), a mock
  (`send.assert_called_once()`), `self.assertEqual(...)`;
- a Playwright matcher (`expect(page).to_have_title(...)`).

It prints `tests/test_x.py:4: test_greet_runs has no assertion` for each one and exits 1. The
fix is a real assertion on what the code returns, raises or changes, or deleting the test. The
script does not follow calls, so a helper that asserts under another name (`check_order`) is
not seen: name it `assert_order`. It cannot tell a weak assertion from a good one; mutation
testing (below) does.

Ruff has no rule for this: its `PT` rules check how a test asserts (`PT011`, a `pytest.raises`
that is too broad), not that it does. The script needs no dependency. When tests live
elsewhere, pass the paths to the hook entry
(`uv run python scripts/check_test_assertions.py tests src/your_package`). On an existing
codebase, follow `references/calibration.md` §3.

## TODO comments

Agents leave `# TODO: handle errors` stubs that nobody tracks. The `todo-check` hook runs
`uv run python scripts/check_todos.py`, which refuses a comment that contains `TODO`, `FIXME`,
`XXX` or `HACK` (upper case, as a whole word) unless the same line names the issue that tracks
it: `#` followed by a number (`# TODO(#123): retry on timeout`) or an `http://` or `https://`
link (`# FIXME https://github.com/org/repo/issues/9`). A reference on the next line does not
count. `verify.yml` runs it in the pre-commit step and again as a named `todo check` step.

It reads the Python files git knows (`.py`, `.pyi`), test files included, and skips the same
generated and build paths as the file-length gate: `.agents`, `.claude`, `_generated`,
`generated`, `migrations`, `.venv`, `build`, `dist` and protobuf stubs (`*_pb2.py`,
`*_pb2.pyi`, `*_pb2_grpc.py`). It reads `#` comments with `tokenize`, so a tag in a string or
docstring does not count. A file `tokenize` rejects (a syntax error) does not stop the run: it
gets a warning on stderr and is checked line by line from each `#` on, so it cannot hide a
comment; a file that cannot be opened is skipped with a warning. For each offence it prints
`path:line` and the comment on stderr (`src/your_package/a.py:12: # TODO: handle errors`),
then exits 1; it exits 2 when git cannot be read. It has no config, baseline or exclude list.

Ruff's `TD` and `FIX` rules are not used: `TD003` looks for the issue link on the line after
the TODO and rejects `FIXME` and `XXX` outright, so the Python and TypeScript templates would
accept different comments. Both ship a script with the same behaviour instead. With the
project in a subdirectory, the hook runs as
`uv run --directory backend python scripts/check_todos.py`. On an existing codebase, list the
comments with `uv run python scripts/check_todos.py`, then link each one to an issue or do the
work and delete the comment.

## File length

The `file-length` hook runs `uv run python scripts/check_file_length.py`, which fails when a
source file has more lines than `max-lines` in `file-length.toml` (400 by default). A file
exactly at the limit passes. `verify.yml` runs it in the pre-commit step and again as a named
`file length` step. Ruff's `PLR0915` and complexipy limit a function, not a module, so nothing
else stops a file of many small functions from growing; agents append to the file they have
open, so this gate makes them split it.

`file-length.toml` has three keys: `max-lines`, `include` (globs of files to check; default
`**/*.py` and `**/*.pyi`) and `exclude`. The script checks the files git knows (tracked, plus
untracked files that are not ignored), so `.venv` and gitignored output never count.
`exclude` lists, by default, test files (`tests/**`, `test_*.py`, `*_test.py`,
`conftest.py`), generated code (`migrations`, `_generated`, `generated`, `*_pb2.py`,
`*_pb2_grpc.py`), lockfiles (`uv.lock`, `poetry.lock`), `.venv`, `build`, `dist` and
`.agents` / `.claude`; the comment above the list says so. Globs take `*`, `**`, `?` and
`{a,b}`; a path is relative to the repo root.

On failure it prints `file-length: N file(s) over the limit of 400 lines:` and one
`path: count lines (limit 400)` line per file, then exits 1. `--json` prints every checked file
with its count, longest first, and exits 0; `scripts/metrics_ratchet.py` reads it (below).
With the project in a subdirectory, run the hook as
`uv run --directory backend python scripts/check_file_length.py` and keep `file-length.toml`
in `backend/`; its paths are then relative to `backend/`. On an existing codebase, set the
limit as in `calibration.md` §3.

## Ratchet the thresholds

`scripts/metrics_ratchet.py` tightens two thresholds in `pyproject.toml`,
`max-complexity-allowed` in `[tool.complexipy]` and `fail_under` in `[tool.coverage.report]`,
and `max-lines` in `file-length.toml`. Run `uv run pytest`, then
`uv run python scripts/metrics_ratchet.py`. It reads three values: the highest function
complexity in complexipy's JSON report, the total in `coverage json` (from the `.coverage`
file pytest just wrote, rounded down to a whole percent), and the longest file in
`scripts/check_file_length.py --json`.

- It only tightens: the complexity and file-length limits only go down and `fail_under` only
  goes up. A value
  equal to the measured one, or already stricter, stays byte-for-byte as it is.
- It prints `pyproject.toml: key old -> new` (or `file-length.toml: max-lines old -> new`) per
  change, or "nothing changed".
- When a measurement is missing or unparseable (complexipy not installed, no `.coverage`
  data), it exits 2 with a message naming that measurement and leaves `pyproject.toml` and
  `file-length.toml` unchanged. A missing key is skipped with a warning.
- It is manual. Run it after a change that improved a metric, or in the audit (`SKILL.md`),
  and commit its change on its own. It is not a hook and not in `verify.yml`, so CI never
  rewrites a threshold.
- It ignores targets recorded in comments, and leaves Ruff's limits (`max-complexity`,
  `PLR091x`) to the audit. It needs Python 3.11+ (`tomllib`).
- The complexity limit has no lower bound. When every function measures 0 (no branching, as
  in a young codebase), the limit becomes 0 and the next function with an `if` fails the
  gate. If that is stricter than the repo wants, do not commit that change; run the ratchet
  again once the code has real logic.
- It reads both values even when the code breaks the current thresholds (complexipy exits 1,
  coverage is under `fail_under`); that case is a regression, and the value stays as it is.

## Pull request size (CI only)

A large pull request cannot be reviewed, and an agent writes one easily. On a pull request,
the `pr-size` job in `verify.yml` runs `python3 scripts/check_pr_size.py --base <base sha>`,
which counts the lines the pull request adds plus the lines it deletes
(`git diff --numstat -M <base>...HEAD`) and fails above `max-lines` in `pr-size.toml` (500 by
default). A pull request exactly at the limit passes.

- Lockfiles never count, in any folder (`uv.lock`, `poetry.lock`, `Pipfile.lock`, `pdm.lock`
  and the others in `LOCKFILES` in the script). Neither does a path that matches an `exclude`
  glob in `pr-size.toml`: by default migrations, protobuf stubs, `_generated`, `generated` and
  `.agents` / `.claude`. Globs take `*`, `**`, `?` and `{a,b}`, relative to the repo root
  (the syntax of `file-length.toml`). List generated paths only.
- A pure rename counts 0, and a binary file counts 0.
- On failure it prints `pr-size: N changed lines in M file(s), over the limit of 500.
  Largest:` and up to ten `path: count lines` lines, then exits 1. Split the change.
- The override is the `large-pr` label. **Only a person adds it**, for a change that cannot be
  split (a vendored library, a mechanical rename across the repo); the job then passes and
  prints the size as a `::warning::`. The workflow reruns on `labeled` and `unlabeled`.
- The threshold check reads `max-lines` as a cap, so a pull request that raises it also needs
  the `loosen-threshold` label.
- First adoption passes: when `pr-size.toml` is absent on the base, the job prints a notice
  and exits 0, so the pull request that adds the gates is not refused for its size.
- A config, base ref or `git diff` it cannot read exits 2. The job checks out with
  `fetch-depth: 0` and installs nothing: the script uses the standard library only, and the
  runner's `python3` (3.11+ for `tomllib`) runs it.
- In a subdirectory project, give the step `working-directory: backend` so it reads
  `backend/pr-size.toml`; the diff still covers the whole repo, and the globs stay relative to
  the repo root. Next to TypeScript, keep only the TypeScript `pr-size` job (see "Both
  languages in one repo" in `SKILL.md`).
- To check a branch before opening the pull request:
  `python3 scripts/check_pr_size.py --base origin/main`.

## New dependencies (CI only)

Agents add packages that do not exist (a hallucinated name, a typo of a real one) and loose
ranges. On a pull request, the `New dependencies` step in `verify.yml` runs
`python3 scripts/check_new_deps.py --base <base sha>` before `uv sync`.

- It lists every `pyproject.toml` the pull request adds or changes (outside `.venv`,
  `node_modules`, `.agents` and `.claude`) and compares `[project] dependencies`,
  `[project.optional-dependencies]`, `[dependency-groups]` and `[tool.uv] dev-dependencies`
  with the merge base. Names are compared PEP 503 normalised (`Typing_Extensions` is
  `typing-extensions`). A name that was not there is added; a changed version of an existing
  dependency is not checked. A uv workspace member (`{ workspace = true }` in
  `[tool.uv.sources]`) is left out.
- Each added dependency must be pinned with `==x.y.z` (or `===`), as the templates pin
  import-linter, pip-audit and diff-cover. `uv add` writes `>=` by default, so add new ones
  with `uv add "name==x.y.z"`. `>=`, `~=`, `==1.*`, no version, a direct URL
  (`name @ git+https://...`) and any other `[tool.uv.sources]` entry fail. Markers
  (`; python_version < "3.12"`) and extras are allowed.
- It looks each one up on PyPI's simple index (`https://pypi.org/simple`, or
  `--index-url <url>` for a private PEP 691 index) and fails when the package does not exist
  or its pinned version was never published.
- It prints a table (Package, Spec, Manifest, Section, Registry, Pinned, Result) and writes it
  to the job summary. With no dependency added it prints one line,
  `new-deps: no dependencies added.`, and makes no request.
- First adoption passes: when `scripts/check_new_deps.py` is absent on the base, it prints a
  notice and exits 0 (the pull request that adds the gates adds the tools with `uv add`).
  A base ref, `pyproject.toml` or index it cannot read exits 2; rerun the job when PyPI was
  down. It uses the standard library only, so the runner's `python3` (3.11+) runs it.
- To check a branch before opening the pull request:
  `python3 scripts/check_new_deps.py --base origin/main`.

## Loosened thresholds (CI)

On a pull request, the `Thresholds not loosened` step in `verify.yml` runs
`uv run python scripts/check_thresholds.py --base <base sha>`. It reads each threshold below
from the working tree and from the pull request's base commit (`git show <base>:<file>`, which
is why the checkout keeps `fetch-depth: 0`), so a change cannot raise a limit in the same pull
request that breaks it.

| File | Key | Direction |
| --- | --- | --- |
| `pyproject.toml` | `[tool.complexipy]` `max-complexity-allowed` | cap |
| `pyproject.toml` | `[tool.ruff.lint.mccabe]` `max-complexity` | cap |
| `pyproject.toml` | `[tool.coverage.report]` `fail_under` | floor |
| `pyproject.toml` | `[tool.vulture]` `min_confidence` | cap |
| `file-length.toml` | `max-lines` | cap |
| `pr-size.toml` | `max-lines` | cap |
| `.github/workflows/verify.yml` | `--fail-under` of each `diff-cover` command: `diff-cover.fail-under`, then `diff-cover#2.fail-under` (a second job) | floor |

vulture reports only findings at or above `min_confidence`, so raising it hides dead code: it
is a cap.

- Tightening is always allowed: a cap may go down and a floor up. An equal value passes.
- A raised cap, a lowered floor, or a key (or file) on the base that is gone from the working
  tree prints `file key: base -> head` per change and exits 1.
- First adoption passes: a config file absent on the base is skipped with a notice.
- A config it cannot parse prints `file: unparseable` and exits 1; so does a base ref it
  cannot read. It never passes silently. It needs Python 3.11+ (`tomllib`).
- The override is the `loosen-threshold` label on the pull request. **Only a person adds it**,
  after agreeing to the loosening; an agent never adds or asks a tool to add it. With the label
  the step passes and prints `::warning::file key: base -> head` per change, so the loosening
  stays visible in the run. The workflow reruns on `labeled` and `unlabeled`, so adding or
  removing the label updates the check.
- In a subdirectory project, give the step `working-directory: backend`: the script reads
  the configs relative to where it runs, at the base too (`git show <base>:./<file>`).

## Framework notes

**FastAPI.** Route handlers are called by the framework: add the decorators,
`ignore_decorators = ["@pytest.fixture", "@app.*", "@router.*"]`. Fields of Pydantic models
that only serialization reads (response models) show up as unused variables: keep the models
in schema modules and add them to `exclude` in `[tool.vulture]` (`exclude =
["*/schemas.py", "*/schemas/*"]`). Add `plugins = ["pydantic.mypy"]` to `[tool.mypy]`.

**Django.** Install `django-stubs[compatible-mypy]` and set `plugins =
["mypy_django_plugin.main"]` with `[tool.django-stubs] django_settings_module = "..."`. Add
`migrations` to vulture's `exclude` and to complexipy's `exclude`. Views, admin classes and
model fields are found by reflection: generate a whitelist with `uv run vulture
--make-whitelist > vulture_whitelist.py`, review it, and add the file to vulture's `paths`
and to Ruff's `per-file-ignores` (`"vulture_whitelist.py" = ["B018", "F821"]`).

**Flask, Typer, Click.** Add the decorators that register handlers or commands to
`ignore_decorators` (`"@app.route"`, `"@bp.*"`, `"@cli.command"`).

## Python in a subdirectory, or next to TypeScript

pre-commit reads `.pre-commit-config.yaml` from the repo root and runs each hook from the root.
With the project in `backend/`:

- Ruff hooks: `entry: uv run --project backend ruff check --fix --show-fixes` (and `ruff format`) plus
  `files: ^backend/`. `--project` keeps the root as the working directory, so the staged paths
  pre-commit passes still resolve, and Ruff finds `backend/pyproject.toml` from each file.
- Repo-wide hooks: `entry: uv run --directory backend mypy` (and the same for pytest,
  complexipy, vulture, deptry, `python scripts/check_test_skips.py`,
  `python scripts/check_test_assertions.py`,
  `python scripts/check_todos.py` and `python scripts/check_file_length.py`), so each tool runs
  inside the project and reads its config.
- When a root `package.json` uses husky, `.husky/pre-commit` ends with
  `uv run --project backend pre-commit run`, and `pre-commit install` is not run. The root
  `.jscpd.json` covers both languages; drop the `jscpd` hook. See "Both languages in one repo"
  in `SKILL.md`.
- In CI: `working-directory: backend` for `uv sync --locked`, then
  `uv run --project backend pre-commit run --all-files` from the root. The pytest hook then
  writes `backend/coverage.xml`: give the `Diff coverage` step `working-directory: backend`
  too.

## Without uv

Replace `uv run` with the project's runner in every hook entry and in the workflow:
`poetry run` (Poetry), `pdm run` (PDM), or `hatch run` (Hatch). With plain pip and a
virtualenv, use the tool names alone and activate the virtualenv first; in CI, install with
`pip install -e ".[dev]"` (or the requirements file) instead of `uv sync --locked`, and use
`actions/setup-python` instead of `astral-sh/setup-uv`.

For the dependency audit, export the locked production dependencies with the project's tool
(`poetry export --only main -f requirements.txt`, `pdm export --prod`), or use the pinned
requirements file, and run
`pipx run --spec pip-audit==2.10.1 pip-audit --strict --disable-pip -r <file>`.
`--disable-pip` needs hashes; without them, use `--no-deps` on a fully pinned file.

## Existing tools

- **Black, isort, flake8, pyupgrade, autoflake.** Ruff covers all of them. Ask before
  replacing; to migrate, carry the line length and any per-file ignores into `[tool.ruff]`,
  remove the old hooks and dependencies, and run `uv run ruff format` once in its own commit.
- **pyright or basedpyright instead of mypy.** Keep it when the repo already uses it: set
  `typeCheckingMode = "strict"` in `[tool.pyright]` and use `uv run pyright` as the hook
  entry. (pyright's PyPI package needs Node and downloads one when it is missing;
  basedpyright bundles it.)
- **pylint.** Ruff implements most of its checks; keep pylint only for checks the user relies
  on that Ruff lacks.
- **An existing `.pre-commit-config.yaml`.** Merge the hooks above into it and keep the
  repo's own hooks (YAML checks, end-of-file fixers). An existing gitleaks hook from the
  upstream repo (`repo: https://github.com/gitleaks/gitleaks`) can stay instead of the local
  one if its `rev` is a commit SHA; keep the verify.yml scan either way. Ask before replacing
  another secret scanner (detect-secrets, trufflehog).

## prek

prek is a faster, drop-in reimplementation of pre-commit that reads the same
`.pre-commit-config.yaml`. To use it, `uv add --dev prek` instead of `pre-commit`, and
replace `pre-commit` with `prek` in the install command, the workflow and `quality-gates.md`.

## Hooks too slow

When the repo-wide hooks take over a minute, move pytest (and mypy if needed) to pre-push:
add `stages: [pre-push]` to those hooks and `default_install_hook_types: [pre-commit,
pre-push]` at the top of the config, then run `uv run pre-commit install` again. In CI and
in the one command, add `--hook-stage pre-push`: hooks without `stages` run in every stage, so
`uv run pre-commit run --all-files --hook-stage pre-push` runs all of them.

## Claude Code hook (optional)

Not a default gate. Offer it when the user works with Claude Code, and install it only after a
yes; never silently. Without it, the agent learns about a lint failure at commit time, after
many edits. With it, Claude Code runs `scripts/claude_post_edit.py` after each `Edit`,
`MultiEdit` or `Write`, and the agent sees the finding on the edit that caused it. It covers the
formatter and linter only. The git hooks and CI stay the gate; this only shortens the loop.

- It runs `ruff check --fix` and `ruff format` on an edited `.py` file through
  `uv run --no-project`, with the repo's `[tool.ruff]` and the Ruff in its `.venv`. An edit never
  syncs, changes `uv.lock`, or creates a `.venv` or a Ruff cache.
- It reports an unused import (`F401`) and does not delete it: agents add an import in one edit
  and use it in the next, and a deletion in between breaks the second edit. The commit hook
  still removes it.
- It exits 0 when the file is clean or was fixed, 2 with the remaining findings on stderr
  (Claude Code passes them to the agent), and 1 when it cannot read the payload (shown to the
  person, blocks nothing).
- When `uv` or `ruff` is not installed (no `uv sync` yet) or cannot start, it exits 0 with one
  stderr line that names the tool.
- Any other file type, a deleted path, a path outside the project and a file
  `extend-exclude` covers exit 0 untouched.

To install it:

1. Copy `scripts/claude_post_edit.py` to `scripts/`.
2. Merge `claude/settings-fragment.json` into `.claude/settings.json` at the repo root (the
   whole team gets the hook), or into `.claude/settings.local.json` (only this person does).
   With no such file, copy the fragment as is. When the file already has `hooks.PostToolUse`,
   append the fragment's entry to that array. Keep every entry that is there, even one with the
   same matcher: Claude Code runs all that match.

   ```json
   {
     "hooks": {
       "PostToolUse": [
         { "matcher": "Bash", "hooks": [{ "type": "command", "command": "./log-command.sh" }] },
         {
           "matcher": "Edit|MultiEdit|Write",
           "hooks": [
             {
               "type": "command",
               "command": "python3 \"$CLAUDE_PROJECT_DIR\"/scripts/claude_post_edit.py",
               "timeout": 60
             }
           ]
         }
       ]
     }
   }
   ```

3. Check it: `/hooks` in Claude Code lists the entry, and an edit that uses an undefined name
   comes back to the agent with `F821`.

The script needs `python3` 3.9+ on `PATH` and only the standard library. With the project in a
subdirectory, copy it to `backend/scripts/` and point the command at
`\"$CLAUDE_PROJECT_DIR\"/backend/scripts/claude_post_edit.py`; it works on the project it sits
in. Without uv, replace the `uv run` part of `RUFF` in the script with the project's runner (see
"Without uv"), and `uv` in `broken_tool` with that runner.

To remove it, delete that entry from `hooks.PostToolUse` (and the `PostToolUse` or `hooks` key
when nothing else is left in it) and delete `scripts/claude_post_edit.py`. Leave the other
entries alone.

## Mutation testing (optional)

Not a default gate. Skip it unless the user asks for it, or the repo has tests with
meaningful coverage (`fail_under` is met in the logic layers). Coverage shows that a line
ran, not that a test would notice it changing: mutmut changes the code in small ways (a `>`
becomes `>=`, a constant changes) and reruns the tests, and a mutant no test catches is a
gap. It is slow, so it never runs in a pre-commit hook or `verify.yml`. `mutation.yml` runs
it every Monday and on demand, on the source files changed since a base (the last 7 days by
default), and fails when their score is under `min-score`.

Install the pinned version into its own dependency group, so `uv sync` and the hooks never
install it (this writes the `[dependency-groups]` entry of `mutmut-fragment.toml`):

```sh
uv add --group mutation mutmut==3.10.0
```

Then:

- Merge `[tool.mutmut]` and `[tool.mutation-score]` from `mutmut-fragment.toml` into
  `pyproject.toml`. `source_paths` is the code to mutate: the same logic layers as
  `[tool.coverage.run] source`.
- Copy `scripts/check_mutation_score.py` and `github/workflows/mutation.yml` (to
  `.github/workflows/`).
- Add `mutants/` to `.gitignore` and `"**/mutants/**"` to `ignore` in `.jscpd.json`: mutmut
  copies the code there, and jscpd does not read `.gitignore`.
- Measure the starting score and set `min-score` (`calibration.md`, §5), with the target in a
  comment when it is under the template's 60 (`min-score = 45  # target 60`).

The script reads `[tool.mutmut] source_paths`, lists the `.py` files under it that changed
between the base and `HEAD` (test files skipped), and runs `mutmut run` on their mutants
only. The score is the share of detected mutants (killed or timed out) among those plus
`survived` and `no tests` ones; skipped and suspicious mutants are left out. Below
`min-score` it exits 1 and lists each undetected mutant; `uv run --group mutation mutmut show
<name>` prints its diff. It exits 0 when no source file changed, or when the changed files
hold no mutable code (mutmut then prints a `Filtered for specific mutants, but nothing
matches` traceback first). It exits 2 when git, mutmut or the config fails, or a mutant in
scope was left unchecked.

Run it locally with `uv run --group mutation python scripts/check_mutation_score.py --base
origin/main`, or `--all` for every file. mutmut forks a worker per mutant, so it runs on
Linux and macOS; on Windows it falls back to the much slower `spawn`.

An equivalent mutant (one that changes no behaviour) cannot be killed: exclude its line in
place with the reason, `# pragma: no mutate  (same result at the bound)`. The threshold check
in `verify.yml` does not read `min-score`, so a lowered minimum is caught in review only.

## Other CI providers

The threshold check needs the base commit and the label: run
`python scripts/check_thresholds.py --base <target branch sha>` on merge requests, and add
`--allow-loosen` only when the provider's equivalent of the `loosen-threshold` label is set by
a person. The size check is the same: `python3 scripts/check_pr_size.py --base <target branch
sha>`, with `--allow-large` only for the provider's equivalent of a person's `large-pr` label.

The job is: checkout with full history, install the pinned gitleaks and check its checksum,
`gitleaks git --log-opts="<base>..<head>"` over the new commits, install uv, `uv sync --locked`,
`uv run pre-commit run --all-files`, the pip-audit step above, and on pull requests
`npx jscpd . --baseline-from-ref origin/main --fail-on-new-clones` and the diff-cover command
above with the target branch in place of `origin/$BASE_REF`. Set `GIT_DEPTH: 0`
(GitLab) so `origin/main` exists for the jscpd baseline.
