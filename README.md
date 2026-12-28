<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.png">
  <img alt="quality-gates: pre-commit hooks and CI checks for TypeScript and Python, set up by your coding agent" src="assets/banner-light.png">
</picture>

# quality-gates

An agent skill that adds quality gates to a TypeScript or Python repository: the same checks
run on every commit and in CI, so a change that breaks formatting, types, tests, complexity,
duplication or dead-code rules, or that adds a secret, never lands. CI also audits the
production dependencies for known vulnerabilities.

Your coding agent does the setup. It surveys the repo, installs the tools, adapts the configs,
measures the code as it is today, sets each threshold so nothing can get worse, and proves
every hook blocks a bad commit before it reports back.

## Set it up: paste this to your agent

Open your coding agent (Claude Code, Codex, Cursor, or any agent that can run shell commands)
in the repository and paste:

```text
Set up quality gates in this repository with the quality-gates skill from pentoai/quality-gates-skills.

1. Install the skill into this project:
   npx skills add pentoai/quality-gates-skills --skill quality-gates --yes
   If you cannot run npx, clone https://github.com/pentoai/quality-gates-skills into a
   temporary folder and use skills/quality-gates from there.
2. Read the skill's SKILL.md and follow its workflow end to end: survey the repo, install
   the tools, copy and adapt the templates, calibrate the thresholds to the code as it is
   today, and prove that the hooks and the CI workflow work.
3. Ask me before you replace an existing linter, formatter, type checker or test runner.
   Use the skill's defaults for everything else.
4. Finish with a short report: what you added, every threshold that differs from the
   defaults and why, every suppression, and what I still need to do on GitHub.
```

The skill stays in the project, so the next agent session knows how to fix a failing gate
instead of loosening it.

## What it sets up

| Gate | TypeScript | Python | Default |
| --- | --- | --- | --- |
| Format, lint, import order | [Biome](https://biomejs.dev) (also bans `any`, `!` assertions and empty blocks) | [Ruff](https://docs.astral.sh/ruff/) | errors fail |
| Cognitive complexity per function | Biome | [complexipy](https://github.com/rohaquinlop/complexipy) | 15 |
| Cyclomatic complexity and size per function | [cccc](https://github.com/moznion/cccc), Biome | Ruff (`C901`, `PLR091x`) | TS 40, Python 15 |
| Bare `except` | | Ruff (`E722`) | 0 findings |
| Blind `except Exception` | | Ruff (`BLE001`) | 0 findings |
| Commented-out code | | Ruff (`ERA001`) | 0 findings |
| `assert` in production code | | Ruff (`S101`; allowed in `tests/`) | 0 findings |
| Types | `tsc`, strict flags | [mypy](https://mypy-lang.org), strict | 0 errors |
| Tests and coverage | [Vitest](https://vitest.dev) | [pytest](https://pytest.org) + pytest-cov | 85% in logic layers |
| Diff coverage | [diff-cover](https://github.com/Bachmann1234/diff_cover) on `coverage/lcov.info`, on PRs in CI only | diff-cover on `coverage.xml`, the same | 80% of the changed lines; files excluded from coverage are skipped |
| Focused tests | Biome (`noFocusedTests`: `.only`) | | 0 findings |
| Skipped tests | Biome (`noSkippedTests`: every `.skip`, `xit`) | `check_test_skips.py` (skip, skipif, xfail need `reason=`) | 0 findings |
| Tests without assertions | Vitest (`expect.requireAssertions`) | `check_test_assertions.py` (needs `assert`, `pytest.raises` or an `assert_...` call) | 0 tests that assert nothing |
| Suppressions | Biome (`noTsIgnore`: `@ts-ignore` refused), `ts-directives.ts` (`@ts-nocheck` refused; `@ts-expect-error` needs a description) | Ruff (`PGH004`, `PGH003`: bare `noqa` and `type: ignore` refused, coded forms accepted; `RUF100`: unused `noqa` refused) | 0 findings |
| TODO comments | `todo-check.ts` (in `metrics:check`) | `check_todos.py` (the `todo-check` hook) | 0 `TODO`, `FIXME`, `XXX` or `HACK` comments without `#123` or an `http(s)://` link on the same line; test files are checked |
| File maintainability | [FTA](https://ftaproject.dev) | | score 60 |
| File length | `file-length.ts` (`file-length.json`) | `check_file_length.py` (`file-length.toml`) | 400 lines per file; tests, generated files and lockfiles excluded |
| Duplication | [jscpd](https://github.com/kucherenko/jscpd) | jscpd | 5%, plus new clones on PRs |
| Import boundaries | [dependency-cruiser](https://github.com/sverweij/dependency-cruiser) | [import-linter](https://import-linter.readthedocs.io) | 0 cycles, 0 layer violations (layers set per repo) |
| Dead code and dependencies | [knip](https://knip.dev) | [vulture](https://github.com/jendrikseipp/vulture), [deptry](https://deptry.com) | 0 findings |
| Secrets | [gitleaks](https://github.com/gitleaks/gitleaks) on staged changes; CI scans the new commits | gitleaks | 0 findings |
| Dependency audit | `pnpm audit --prod` in CI only | [pip-audit](https://github.com/pypa/pip-audit) on the locked production dependencies, in CI only | TS 0 high or critical, Python 0 known advisories |
| New dependencies | `new-deps.ts` lists the dependencies a PR adds to any `package.json` and looks each up on npm, on PRs in CI only | `check_new_deps.py`, the same for `pyproject.toml` on PyPI | 0 packages the registry does not have; 0 unpinned (TS exact `x.y.z`, Python `==x.y.z`) |
| Loosened thresholds | `thresholds-check.ts` compares every cap and floor with the PR's base | `check_thresholds.py`, the same | 0 raised caps or lowered floors; a person's `loosen-threshold` label turns them into warnings |
| Pull request size | `pr-size.ts` (`pr-size.json`) counts the PR's added plus deleted lines, on PRs in CI only | `check_pr_size.py` (`pr-size.toml`), the same | 500 changed lines; lockfiles and generated files excluded; a person's `large-pr` label turns it into a warning |
| Git hooks | husky + lint-staged | [pre-commit](https://pre-commit.com) | every commit |
| CI | GitHub Actions `verify.yml` | GitHub Actions `verify.yml` | every PR and push to `main` |
| One command for everything | `pnpm verify` | `uv run pre-commit run --all-files` | |

A repo with both languages gets both recipes, with one hook manager and one CI workflow. The
skill also covers npm, yarn and bun, Next.js and Vite, monorepos, FastAPI and Django, Python in
a subdirectory, and repos that already use ESLint, Prettier, Jest, Black or pyright.

Optional, and only when you ask or the tests already have meaningful coverage: mutation
testing ([Stryker](https://stryker-mutator.io) / [mutmut](https://github.com/boxed/mutmut)),
which shows whether the tests catch a change rather than just run the line. It runs from its
own `mutation.yml`, weekly and on demand, on the files changed since a base, and fails under
a minimum score that only goes up. It is never part of the hooks or `verify.yml`.

Also optional, for Claude Code: a `PostToolUse` hook that formats and lints each file right
after the agent edits it and hands back what it could not fix, instead of waiting for the
commit. The skill offers it and never installs it silently.

## Existing codebases

Most codebases do not meet every target on day one. The skill measures each gate first, fixes
what is cheap, suppresses single offenders in place with a reason, and sets any broadly
exceeded threshold to the worst value the code has today, with the target written next to it.
From then on the thresholds only move down. The gates land green, and nothing gets worse.

When a gate fails later, the rule the agent follows is to fix the code, not the gate.

## Other ways to install

**skills.sh** (Claude Code, Codex, Cursor, OpenCode and [many more](https://skills.sh)):

```sh
npx skills add pentoai/quality-gates-skills
```

**Claude Code plugin:**

```text
/plugin marketplace add pentoai/quality-gates-skills
/plugin install quality-gates@pento
```

**By hand:** copy `skills/quality-gates/` into your agent's skills folder (`.claude/skills/`,
`.agents/skills/`, and so on).

Then ask your agent to "set up quality gates in this repo".

## What is in this repository

```text
skills/quality-gates/
  SKILL.md                  the workflow the agent follows
  references/
    typescript.md           install, templates and variants for TypeScript
    python.md               install, templates and variants for Python
    calibration.md          adopting the gates on an existing codebase
  templates/
    typescript/             biome.json, vitest.config.ts, fta.json, cccc.toml, knip.json,
                            .dependency-cruiser.cjs, .jscpd.json, file-length.json,
                            pr-size.json, husky hooks, cccc, file-length, PR size, new
                            dependency, ratchet and threshold-check scripts, verify.yml,
                            AGENTS.md block; optional Stryker config, package fragment
                            and mutation.yml; optional Claude Code hook
    python/                 pyproject.toml fragment (with import-linter contracts),
                            .pre-commit-config.yaml, .jscpd.json, file-length.toml,
                            pr-size.toml, skip, assertion, file-length, PR size, new
                            dependency, ratchet and threshold-check scripts, verify.yml,
                            AGENTS.md block;
                            optional mutmut fragment, mutation score script and
                            mutation.yml; optional Claude Code hook
.claude-plugin/             Claude Code marketplace and plugin manifests
```

## Contributing

Issues and pull requests are welcome. Every template change should be tried on a real
project first: apply it, run the one command for the language, and show a bad commit being
refused.

`pnpm consistency` fails when the defaults in the README, SKILL.md and the templates drift,
when a reference's template table misses a file, or when a pin or ignore list differs. Change
those together.


`scripts/test-fixtures.sh [typescript|python|mixed]` does that against the repos in
`fixtures/`, and the `fixtures` workflow runs it on every pull request. It needs network,
Node 24, pnpm, uv and the gitleaks version pinned in the hook templates. Run it before you
open a pull request; a template change that breaks it is not ready.

`pnpm pins` reports which pins in `skills/quality-gates/templates` and `.github/workflows`
are older than the latest release: npm devDependencies, jscpd, the cccc and gitleaks versions, pip-audit and diff-cover (on PyPI) and
GitHub Actions pinned by SHA. A gitleaks pin that is not an exact version (`latest`, `v8`) shows as `unparsed`. It
prints a table of pin, file:line, pinned version, latest version and status (`ok`,
`outdated`, `unknown` or `unparsed`). It is report-only and is not part of `pnpm check` or
CI. It exits 0 unless you pass `--strict`, which exits 1 when a row is outdated or unknown.
Action lookups need a token: run `GITHUB_TOKEN=$(gh auth token) pnpm pins`, or export any
token that can read public repositories. Without one, or when GitHub rate-limits, action
rows show `unknown (rate-limited/no token)`. For cccc and gitleaks it compares versions only and
does not check the checksum, so update the checksum by hand (gitleaks: `GITLEAKS_SHA256` in
both `verify.yml` templates, from the release's `checksums.txt`). Other Python package pins (ruff,
mypy, pre-commit revs) are out of scope.

The `pins` workflow runs it every Monday at 06:00 UTC (and on manual dispatch) and keeps
one issue titled `Outdated pins` in step: it opens or updates the issue with one line per
outdated pin, reopens it if it was closed while pins are still outdated, and closes it with a
comment once nothing is outdated. If any lookup fails the run goes red and the issue is left
alone. You can run `pnpm pins` by hand at any time.

CI runs `pnpm check` (Biome, `tsc --noEmit`, and a parse of every JSON, YAML and TOML
template) plus actionlint on the `verify.yml` templates. Run `pnpm install && pnpm check`
before you push. It does not replace trying the template on a real project.

To release, bump `version` in `.claude-plugin/plugin.json`, add a `## [x.y.z] - YYYY-MM-DD`
heading for it at the top of `CHANGELOG.md`, and run `pnpm check`. The check fails when the
version has no heading. Merging the bump to main releases it: the `release` workflow tags
`vX.Y.Z` and publishes a GitHub release whose notes are that version's `CHANGELOG.md`
section. It does nothing when the release exists, and it fails before tagging when the
version is not `X.Y.Z` or has no section. Only the current version is tagged; past versions
are not. To release the current version without a bump, run the workflow by hand.

## License

[MIT](LICENSE)

---

<a href="https://pento.ai">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/pento-logo-white.svg">
    <img alt="Pento" src="assets/pento-logo.svg" height="28">
  </picture>
</a>

Built by [Pento](https://pento.ai). The gates are extracted from the setup we run on our own
products. If you want help bringing AI-native engineering practices to your team,
[get in touch](https://pento.ai/contact).
