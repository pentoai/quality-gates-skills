# TypeScript

The templates in `templates/typescript/` assume pnpm, Node 24, a single package at the repo
root, and GitHub Actions. The variants below cover the rest. Change only what the repo needs.

## Install

Pin exact versions (`-E`) so every machine and CI run the same tool versions:

```sh
printf 'allowBuilds:\n  "@swc/core": false\n' >> pnpm-workspace.yaml
pnpm add -D -E @biomejs/biome typescript vitest @vitest/coverage-v8 \
  fta-cli jscpd knip dependency-cruiser@18.9.0 @swc/core@1.16.22 husky lint-staged \
  @types/node
pnpm exec biome migrate --write   # aligns biome.json's $schema with the installed version
```

`@swc/core` is there because dependency-cruiser cannot read TypeScript 7 through `typescript`.
It needs no install script, and pnpm stops on unreviewed build scripts, so the first line
declines it (`allowBuilds` in `pnpm-workspace.yaml`; append to the file when it exists, and
run it before the `pnpm add`). knip lists it in `ignoreDependencies` because only
dependency-cruiser loads it.

In a repo that already has `typescript`, keep its major version unless the user asks to
upgrade. Add `vite` if Vitest warns it is missing. Set `.nvmrc` to `24` when the repo has none:
the cccc scripts run as `node scripts/*.ts`, which needs Node's built-in type stripping (Node
22.18+ or 24).

## Copy the templates

| Template | Destination | Adapt |
| --- | --- | --- |
| `biome.json` | `biome.json` | ignore list (generated dirs), Next/React domains, Tailwind rules, filename case |
| `vitest.config.ts` | `vitest.config.ts` (merge if one exists) | `coverage.include` and `thresholds` to the repo's logic layers; test environment |
| `fta.json` | `fta.json` | `exclude_directories` |
| `.jscpd.json` | `.jscpd.json` | `ignore` |
| `cccc.toml` | `cccc.toml` | `exclude` |
| `knip.json` | `knip.json` | `entry` for files only a runtime loads (workers, CLIs) |
| `.dependency-cruiser.cjs` | `.dependency-cruiser.cjs` | fill `LAYERS` (top layer first) from the repo's folders; `src` in `metrics:deps` to the source folder; `tsConfig.fileName` for a monorepo package or a tsconfig not named `tsconfig.json` |
| `file-length.json` | `file-length.json` | `exclude` for test or generated folders the defaults miss; `include` when the repo has other source extensions |
| `pr-size.json` | `pr-size.json` | `exclude` for generated paths the defaults miss (API clients, snapshots); never source |
| `scripts/cccc-install.ts`, `scripts/cccc-check.ts`, `scripts/metrics-ratchet.ts`, `scripts/file-length.ts`, `scripts/globs.ts`, `scripts/pr-size.ts`, `scripts/new-deps.ts`, `scripts/ts-directives.ts`, `scripts/todo-check.ts`, `scripts/thresholds-check.ts`, `scripts/thresholds-configs.ts` | `scripts/` | nothing |
| `husky/pre-commit`, `husky/pre-push` | `.husky/` | package manager; keep the gitleaks block first |
| `github/workflows/verify.yml` | `.github/workflows/verify.yml` | package manager, build step, default branch |
| `package-fragment.json` | merge into `package.json` | `typecheck` per framework; keep existing scripts that do other jobs |
| `quality-gates.md` | append to `AGENTS.md` / `CLAUDE.md` | commands per package manager |
| `stryker.config.json` | `stryker.config.json` (optional, see "Mutation testing (optional)") | `mutate` to the logic layers `coverage.include` gates; `thresholds.break` to the measured score |
| `mutation-package-fragment.json` | merge into `package.json` (optional) | nothing; never add `mutation` to `verify` |
| `github/workflows/mutation.yml` | `.github/workflows/mutation.yml` (optional) | `SOURCE_DIR` and the test filters to match `mutate`; the cron day |
| `scripts/claude-post-edit.ts` | `scripts/` (optional, only when the user agrees, see "Claude Code hook (optional)") | nothing; add it to `ignore` in `knip.json` |
| `claude/settings-fragment.json` | merge into `.claude/settings.json` (optional, with the script) | nothing |

Then:

- Add `.cccc.cache` and `/coverage` to `.gitignore`.
- `pnpm/action-setup` in `verify.yml` reads the pnpm version from `package.json`: add
  `"packageManager": "pnpm@<version>"` (from `pnpm --version`) when it is missing, then run
  `pnpm install` so the lockfile agrees. Without it the CI job fails at its first step.
- Run `pnpm run prepare` once. It installs the git hooks (husky) and the cccc binary. A plain
  `pnpm install` on an already installed tree can skip `prepare`; a fresh clone runs it.
- Merge these into `tsconfig.json` `compilerOptions` (on an existing codebase, check each with
  `calibration.md`): `"strict": true, "noUncheckedIndexedAccess": true,
  "noFallthroughCasesInSwitch": true, "noImplicitOverride": true, "isolatedModules": true,
  "verbatimModuleSyntax": true, "skipLibCheck": true`.
- If `tsconfig.json` has no `include`, make sure it does not pick up `node_modules`, build
  output or agent folders (`.claude`, `.agents`).
- Install the pinned gitleaks binary (see "Secrets (gitleaks)" below), or the first commit
  fails with the install command.
- Run `pnpm lint:fix` once, then `pnpm verify`.

cccc is a release binary for macOS and Linux. On Windows the install and the check skip with a
warning, and CI still runs it.

## Secrets (gitleaks)

gitleaks is a Go binary, not an npm package. `.husky/pre-commit` pins it
(`GITLEAKS_VERSION=8.30.1`), scans the staged changes first, and fails with the install
command when gitleaks is missing or is another version. Install it once per machine:

```sh
mkdir -p ~/.local/bin && curl -sSfL https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz | tar -xz -C ~/.local/bin gitleaks
```

(swap `linux_x64` for `darwin_arm64`, `darwin_x64` or `linux_arm64`, and make sure
`~/.local/bin` is on `PATH`). `verify.yml` downloads the same version, checks it against
`GITLEAKS_SHA256`, and scans the pull request's commits (or the pushed commits on `main`), so a
commit made with `--no-verify` is still caught. To move to a new version, change
`GITLEAKS_VERSION` in `.husky/pre-commit` and `verify.yml` and `GITLEAKS_SHA256` from the
release's `checksums.txt`, in one commit.

A real secret is never allowed: remove it, rotate it, and read it from the environment. A
false positive (a test fixture, a public identifier that looks like a key) is allowed in one
of two ways, and the reason is always written down where the allow is:

- One line: end it with a `gitleaks:allow` comment that says why, for example
  `const sample = "..."; // gitleaks:allow fake key for the parser test, not a credential`.
- A file or pattern: a `.gitleaks.toml` at the repo root that keeps the default rules and adds
  an allowlist whose `description` is the reason:

  ```toml
  [extend]
  useDefault = true

  [[allowlists]]
  description = "Recorded HTTP fixtures with fake tokens; nothing in them is a credential"
  paths = ['''^test/fixtures/http/''']
  ```

Say why in the commit message too. Never widen an allowlist to land a change.

## Dependency audit (CI only)

`verify.yml` runs `pnpm audit --prod --audit-level=high` after the build. It checks the
production dependencies in `pnpm-lock.yaml`: `dependencies` and `optionalDependencies`,
direct and transitive. `devDependencies` are left out, because they do not ship. A high or
critical advisory fails the step. It is never in a hook: it needs the network, and a new
advisory can fail it with no code change, so a hook would refuse commits that did not cause the
failure.

When the advisory service (the npm registry's bulk advisory endpoint) cannot be reached,
pnpm retries and then fails the step. It does not warn and pass, so the template does not pass
`--ignore-registry-errors`. A red audit step that says `fetch failed` or names an HTTP error
from `/-/npm/v1/security/advisories/bulk` is an outage, not a finding: rerun the job (GitHub →
the run → Re-run jobs → Re-run failed jobs, or `gh run rerun <run-id> --failed`) once the
registry is back. Locally, `pnpm audit --prod --audit-level=high` reproduces the step.

Fix a finding by upgrading the dependency to the patched version the report prints
(`pnpm update <pkg>`; for a transitive one, upgrade the direct dependency that pulls it in, or
add an `overrides` entry in `pnpm-workspace.yaml`). Only when no patched version exists, or the
vulnerable code is unreachable, allow-list the advisory in `pnpm-workspace.yaml` with the
reason in a comment directly above the entry:

```yaml
audit:
  ignore:
    # GHSA-xxxx-xxxx-xxxx (pkg <= 1.2.3): no patched release yet; we never pass untrusted
    # input to pkg.parse. Revisit when 1.2.4 ships. Allowed by <name>, 2026-12-05.
    - GHSA-xxxx-xxxx-xxxx
```

pnpm 11 matches advisories by GHSA ID (the "More info" link in the report). `audit.ignore`
needs pnpm 11.16 or later; before that the key was `auditConfig.ignoreGhsas`, which still works
but is deprecated and goes away in the next major. pnpm 10 and earlier used
`auditConfig.ignoreCves` with CVE IDs, in `pnpm-workspace.yaml` or under `"pnpm"` in
`package.json`; pnpm 11 no longer reads it, so move each entry to `audit.ignore` with its GHSA
ID. With npm, yarn or bun, see "Package manager" below.

## Diff coverage (CI only)

The floors in `vitest.config.ts` gate the total, so a change can add untested code as long as
the total stays above them. On a pull request, the `Diff coverage` step in `verify.yml` gates
the lines the change adds or edits instead: at least 80% of them must be covered. It runs
[diff-cover](https://github.com/Bachmann1234/diff_cover), pinned, through `uvx` after
`pnpm verify` (an `astral-sh/setup-uv` step, pinned by SHA, installs uv first):

```sh
uvx --from diff-cover==12.0.0 diff-cover coverage/lcov.info --compare-branch="origin/$BASE_REF" --fail-under=80
```

- It reads `coverage/lcov.info`, which the `lcov` reporter in `vitest.config.ts` writes on
  `pnpm test`. When merging into an existing config, add `"lcov"` to `coverage.reporter` and
  keep the reporters already there. A missing report fails the step with
  `::error::coverage/lcov.info is missing`.
- It diffs `origin/<base branch>...HEAD`; `fetch-depth: 0` on the checkout fetches the base.
- Only files in the report count. Files outside `coverage.include`, or in its `exclude` (tests,
  UI, `EXTERNAL_SERVICE_DRIVERS`), are skipped, so a pull request that changes no covered file
  passes with `No lines with coverage information in this diff.`
- On failure it prints `Failure. Coverage is below 80%.` and each file with its uncovered
  lines: `src/lib/billing.ts (25.0%): Missing lines 5-7`. Add tests that run those lines.
- CI only, never a hook: a commit has no pull request base to diff against. To reproduce it,
  run `pnpm test`, then the command above with `origin/main` in place of `origin/$BASE_REF`.
- 80 is the default. Lower it only when the repo owner asks, in its own commit with the reason;
  the threshold check reads `--fail-under` as a floor, so that pull request also needs a
  person's `loosen-threshold` label. Raising it is always allowed. Keep the number on the
  diff-cover command line, where the threshold check reads it.

## File length

`pnpm metrics:file-length` runs `scripts/file-length.ts`, which fails when a source file has
more lines than `maxLines` in `file-length.json` (400 by default). A file exactly at the limit
passes. It is part of `metrics:check`, so `pnpm verify`, the pre-commit hook and CI run it.
Biome limits a function's length and FTA a file's maintainability score, but neither stops a
file of many small functions from growing; agents append to the file they have open, so this
gate makes them split it.

`file-length.json` has three keys: `maxLines`, `include` (globs of files to check; default
every `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs` and `.cjs` file) and `exclude`.
The script checks the files git knows (tracked, plus untracked files that are not ignored), so
`node_modules` and gitignored build output never count. `exclude` lists, by default, test files
(`*.test.*`, `*.spec.*`, `__tests__`), generated files and declarations (`_generated`,
`generated`, `*.generated.*`, `*.gen.*`, `*.d.ts`), build output (`dist`, `build`, `.next`,
`coverage`), lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `bun.lock`) and
`.agents` / `.claude`. Globs take `*`, `**`, `?` and `{a,b}`; a path is relative to the
repo root. The `$comment` key in the file says the same; JSON holds no comments.

On failure it prints `file-length: N file(s) over the limit of 400 lines:` and one
`path: count lines (limit 400)` line per file, then exits 1. `--json` prints `longest` and
every checked file with its count, longest first, and exits 0; `pnpm metrics:ratchet` reads
it and lowers `maxLines` when the longest file shrinks, never raising it. On an existing
codebase, set the limit as in `calibration.md` §3.

## Pull request size (CI only)

A large pull request cannot be reviewed, and an agent writes one easily. On a pull request,
the `pr-size` job in `verify.yml` runs `node scripts/pr-size.ts --base <base sha>`, which
counts the lines the pull request adds plus the lines it deletes
(`git diff --numstat -M <base>...HEAD`) and fails above `maxLines` in `pr-size.json` (500 by
default). A pull request exactly at the limit passes.

- Lockfiles never count, in any folder (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`,
  `bun.lock`, `uv.lock` and the others in `LOCKFILES` in the script). Neither does a path that
  matches an `exclude` glob in `pr-size.json`: by default generated code (`_generated`,
  `generated`, `*.generated.*`, `*.gen.*`), snapshots (`__snapshots__`) and `.agents` /
  `.claude`. Globs take `*`, `**`, `?` and `{a,b}`, relative to the repo root (the same
  matcher as `file-length.json`, in `scripts/globs.ts`). List generated paths only.
- A pure rename counts 0, and a binary file counts 0.
- On failure it prints `pr-size: N changed lines in M file(s), over the limit of 500.
  Largest:` and up to ten `path: count lines` lines, then exits 1. Split the change.
- The override is the `large-pr` label. **Only a person adds it**, for a change that cannot be
  split (a vendored library, a mechanical rename across the repo); the job then passes and
  prints the size as a `::warning::`. The workflow reruns on `labeled` and `unlabeled`.
- The threshold check reads `maxLines` as a cap, so a pull request that raises it also needs
  the `loosen-threshold` label.
- First adoption passes: when `pr-size.json` is absent on the base, the job prints a notice
  and exits 0, so the pull request that adds the gates is not refused for its size.
- A config, base ref or `git diff` it cannot read exits 2. The job checks out with
  `fetch-depth: 0` and installs nothing: Node runs the script directly.
- To check a branch before opening the pull request:
  `node scripts/pr-size.ts --base origin/main`.

## New dependencies (CI only)

Agents add packages that do not exist (a hallucinated name, a typo of a real one) and loose
ranges. On a pull request, the `New dependencies` step in `verify.yml` runs
`node scripts/new-deps.ts --base <base sha>` before `pnpm install`.

- It lists every `package.json` the pull request adds or changes (outside `node_modules`,
  `.agents` and `.claude`) and compares its `dependencies`, `devDependencies` and
  `optionalDependencies` with the merge base. A name that was not there is added; a changed
  version of an existing dependency is not checked. `peerDependencies` are ranges by design
  and are left out, and so is a `workspace:` package.
- Each added dependency must be pinned exactly, as `pnpm add -E` writes it: `1.2.3` (a
  prerelease such as `1.2.3-rc.1` too), or `npm:name@1.2.3` for an alias. `^`, `~`, `*`,
  `latest`, `>=` and other ranges or tags fail, and so does a git, `github:`, `file:`,
  `link:` or URL dependency.
- It looks each one up on the registry (`https://registry.npmjs.org`, or `--registry <url>`
  for a private one) and fails when the package does not exist or its pinned version was
  never published.
- It prints a table (Package, Spec, Manifest, Section, Registry, Pinned, Result) and writes
  it to the job summary. With no dependency added it prints one line,
  `new-deps: no dependencies added.`, and makes no request.
- First adoption passes: when `scripts/new-deps.ts` is absent on the base, it prints a notice
  and exits 0. A base ref, `package.json` or registry it cannot read exits 2; rerun the job
  when the registry was down.
- To check a branch before opening the pull request:
  `node scripts/new-deps.ts --base origin/main`.

## Loosened thresholds (CI)

On a pull request, the `Thresholds not loosened` step in `verify.yml` runs
`node scripts/thresholds-check.ts --base <base sha>`. It reads each threshold below from the
working tree and from the pull request's base commit (`git show <base>:<file>`, which is why
the checkout keeps `fetch-depth: 0`), so a change cannot raise a limit in the same pull
request that breaks it.

| File | Key | Direction |
| --- | --- | --- |
| `fta.json` | `score_cap` | cap |
| `cccc.toml` | `max-cognitive`, `max-cyclomatic` | cap |
| `file-length.json` | `maxLines` | cap |
| `pr-size.json` | `maxLines` | cap |
| `biome.json` | `noExcessiveCognitiveComplexity` `maxAllowedComplexity` | cap |
| `biome.json` | `noExcessiveLinesPerFunction` `maxLines` | cap |
| `vitest.config.ts` | each `lines`, `functions`, `branches`, `statements` under `coverage.thresholds` | floor |
| `.github/workflows/verify.yml` | `--fail-under` of each `diff-cover` command: `diff-cover.fail-under`, then `diff-cover#2.fail-under` (a second job) | floor |

- Tightening is always allowed: a cap may go down and a floor up. An equal value passes.
- A raised cap, a lowered floor, or a key (or file) on the base that is gone from the working
  tree prints `file key: base -> head` per change and exits 1.
- First adoption passes: a config file absent on the base is skipped with a notice.
- A config it cannot parse prints `file: unparseable` and exits 1; so does a base ref it
  cannot read. It never passes silently. It reads `vitest.config.ts` as text, so a threshold
  set from a variable counts as unparseable: write the number.
- The override is the `loosen-threshold` label on the pull request. **Only a person adds it**,
  after agreeing to the loosening; an agent never adds or asks a tool to add it. With the label
  the step passes and prints `::warning::file key: base -> head` per change, so the loosening
  stays visible in the run. The workflow reruns on `labeled` and `unlabeled`, so adding or
  removing the label updates the check.
- A renamed config (`biome.jsonc`, `vitest.config.mts`) reads as removed: keep the template's
  names, or edit the `CONFIGS` list in `scripts/thresholds-configs.ts`, which
  `thresholds-check.ts` imports. When the repo's `tsconfig.json` covers `scripts/`, that
  `.ts` import needs `"allowImportingTsExtensions": true` (with `tsc --noEmit`).

## Existing violations of the anti-slop rules

`biome.json` makes `noExplicitAny`, `noNonNullAssertion` and `noEmptyBlockStatements` errors.
A repo that already breaks them fixes what a safe fix covers, then suppresses the rest in
place with a reason, as in `references/calibration.md` §3 (for example
`// biome-ignore lint/suspicious/noExplicitAny: legacy payload, typed in #123`). Do not turn
the rules off.

## Focused and skipped tests

`biome.json` makes `noFocusedTests` and `noSkippedTests` errors. The first refuses `.only`
(`it.only`, `describe.only`, `test.only`): a focused test left in a commit makes the runner
skip the rest of the suite, so CI goes green while testing one file. The second refuses every
disabled test (`.skip`, `.fixme`, `xit`, `xdescribe`, `xtest`). An agent that cannot make a
test pass is tempted to skip it, and the suite then silently stops testing that behaviour.
The fix is to make the test pass or delete it, never to skip it.

TypeScript refuses every skip, while the Python template allows a skip that carries a
`reason=`. The asymmetry is on purpose: `it.skip` takes no reason the runner keeps or reports,
and Biome's rule has no option to require one, so a TypeScript skip is always unexplained.
pytest's `skip`, `skipif` and `xfail` markers take a `reason` that pytest prints with every
run, so a Python skip can say why in the place where it is read. A test that cannot run in
some environment uses Vitest's `it.skipIf(condition)` or `it.runIf(condition)` with a real
runtime condition (`process.platform === "win32"`); Biome does not flag those, and
`skipIf(true)` is a skip like any other.

Biome's fix for both rules is unsafe, so `pnpm lint:fix` and lint-staged leave them for a
person to resolve. On an existing codebase, follow `references/calibration.md` §3.

## Tests without assertions

Agents write tests that run the code and assert nothing: coverage goes up and no behaviour is
checked. `vitest.config.ts` sets `test.expect.requireAssertions`, a Vitest option, so a test
that finishes without running an `expect` matcher fails with
`expected any number of assertion, but got none`. It is part of `pnpm test`, and so of
`verify`, the pre-commit hook and CI. The fix is a real assertion on what the code returns,
throws or changes, or deleting the test.

The check is on the run, not the text: an `expect` inside a helper counts, and one in a branch
that did not run does not. Biome's `useExpect` is not used, because it reads only the test's
own body and refuses a test that asserts through a helper. What to know:

- Only Vitest's `expect` counts. Replace `node:assert` and chai's `assert` with it.
- `expectTypeOf` and `assertType` check nothing at run time. Move a test that holds only those
  to a `*.test-d.ts` file and run it with `vitest --typecheck`.
- `expect(value)` with no matcher passes, and so does a matcher that cannot fail. Mutation
  testing (below) finds those.
- With `test.projects`, set the option in each project, or give the project `extends: true`.
- With Jest, call `expect.hasAssertions()` in a `beforeEach` in a `setupFilesAfterEnv` file.

On an existing codebase, follow `references/calibration.md` §3.

## Suppressions

An agent that cannot fix a type error is tempted to silence it. `biome.json` makes
`noTsIgnore` an error, so `// @ts-ignore` is refused: it hides any error on the next line, now
and later, and says nothing when the error goes away. Biome's fix for the rule rewrites it to
a bare `@ts-expect-error`, so the template sets `"fix": "none"` and lint-staged cannot
quietly rewrite one into the other. Biome has no rule for the other two directives, so
`scripts/ts-directives.ts` (`pnpm metrics:ts-directives`, part of `metrics:check` and so of
`verify`, the pre-commit hook and CI) refuses:

- `// @ts-nocheck`, which turns type checking off for the whole file;
- `// @ts-expect-error` with no description: fewer than 3 characters after the directive,
  not counting a leading `:` or `-`.

It reads the TypeScript files git knows (`.ts`, `.tsx`, `.mts`, `.cts`), skips `.agents`,
`.claude` and `_generated` folders, and looks at `//` and `/*` comments that start a line. For
each offence it prints `path:line` and the reason
(`src/lib/a.test.ts:4: @ts-expect-error has no description; say why the error is expected`),
then exits 1; it exits 2 when git cannot be read.

`// @ts-expect-error <description>` is accepted
(`// @ts-expect-error the test passes a string where the API takes a number`): `tsc` fails it
once the error is gone, and the description says why the error is expected. On an existing
codebase, list the directives with `references/calibration.md` §2, then fix or describe each
one; do not exclude the files or turn the rule off.

## TODO comments

Agents leave `// TODO: handle errors` stubs that nobody tracks. `scripts/todo-check.ts`
(`pnpm metrics:todo-check`, part of `metrics:check` and so of `verify`, the pre-commit hook and
CI) refuses a comment that contains `TODO`, `FIXME`, `XXX` or `HACK` (upper case, as a whole
word) unless the same line names the issue that tracks it: `#` followed by a number
(`// TODO(#123): retry on timeout`) or an `http://` or `https://` link
(`// FIXME https://github.com/org/repo/issues/9`). A reference on the next line does not
count.

It reads the JS and TS files git knows (`.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`,
`.cjs`), test files included, and skips the same generated and build paths as the file-length
gate: `.agents`, `.claude`, `_generated`, `generated`, `node_modules`, `dist`, `build`,
`.next`, `coverage`, declarations (`*.d.ts`) and `*.generated.*` / `*.gen.*` files. It checks
`//` and `/* */` comments, so a bare tag inside a string (`"TODO"`) does not count. It tells a
regex literal from a division, but it cannot tell JSX text from code, so text inside a string,
template or regex literal is checked from a `//` or `/*` on: a backtick in JSX text or a regex
can never hide a later comment, and a literal that holds `// TODO` text needs a reference too.
For each offence it prints `path:line` and the comment on stderr
(`src/lib/a.ts:12: // TODO: handle errors`), then exits 1; it exits 2 when git cannot be
read. A path it cannot read is skipped with a warning, and the other files are still checked.
It has no config, baseline or exclude list. The Python
template ships `scripts/check_todos.py` with the same behaviour, so both languages accept the
same comments (Ruff's `TD` rules look for the link on the next line and reject `FIXME` and
`XXX` as tags).

On an existing codebase, list the comments with `node scripts/todo-check.ts`, then link each
one to an issue (open one when none exists) or do the work and delete the comment.

## Package manager

| | pnpm | npm | yarn (berry) | bun |
| --- | --- | --- | --- | --- |
| Add dev deps | `pnpm add -D` | `npm i -D` | `yarn add -D` | `bun add -d` |
| Run a script inside a script | `pnpm x` | `npm run x` | `yarn x` | `bun run x` |
| Run a bin | `pnpm exec x` | `npx x` | `yarn x` | `bunx x` |
| CI install | `pnpm install --frozen-lockfile` | `npm ci` | `yarn install --immutable` | `bun install --frozen-lockfile` |
| `setup-node` cache | `pnpm` | `npm` | `yarn` | none (use `oven-sh/setup-bun`) |
| Dependency audit | `pnpm audit --prod --audit-level=high` | `npm audit --omit=dev --audit-level=high` | `yarn npm audit --environment production --severity high --recursive` | `bun audit --prod --audit-level=high` |
| Allow-list an advisory | `audit.ignore` in `pnpm-workspace.yaml` | none built in: upgrade through `overrides` | `npmAuditIgnoreAdvisories` in `.yarnrc.yml` | `--ignore <CVE>` in the step |

Rewrite every `pnpm` in `package.json` scripts, `.husky/*` and `verify.yml`. For npm, yarn
and bun, drop the `pnpm/action-setup` step from `verify.yml`. Whatever the manager, write the
reason for each allow-listed advisory in a comment next to it.

pnpm 10 and later skip dependency build scripts by default. Biome ships its binary as an
optional dependency, so it needs no build script, but if `pnpm install` warns about ignored
builds for a tool you need, add it to `onlyBuiltDependencies` in `pnpm-workspace.yaml`.

## Framework

**Next.js.** `"typecheck": "next typegen && tsc --noEmit"` (Next 15.5 or later generates
route types; older versions: `tsc --noEmit`). Add `"!.next"` to Biome's ignore list (the
template has it) and enable the domains:

```json
"linter": { "domains": { "next": "recommended", "react": "recommended" } }
```

`next build` may need env vars. In CI, provide them as secrets, or drop the CI build step
when Vercel builds every pull request anyway.

**Vite (React, Vue, Svelte).** With project references (`tsconfig.app.json` +
`tsconfig.node.json`), use `"typecheck": "tsc -b"`; the Vite templates already set `noEmit`.
Vue: `"typecheck": "vue-tsc -b"`. Svelte: `"typecheck": "svelte-check --tsconfig ./tsconfig.json"`.
Biome lints `.vue`, `.svelte` and `.astro` only partly (script blocks); keep the framework's own
checker as the typecheck.

**Vitest environment.** Component tests need a DOM: add `happy-dom` (or `jsdom`) and set
`environment: "happy-dom"` in a per-file `// @vitest-environment happy-dom` comment or a
second Vitest project, so logic tests stay on the fast `node` environment.

**Vite older than 8 / Vitest older than 4.** `resolve.tsconfigPaths` does not exist there:
install `vite-tsconfig-paths` and use `plugins: [tsconfigPaths()]`.

**Tailwind.** Turn on class sorting and the Tailwind CSS parser:

```json
"css": { "parser": { "tailwindDirectives": true } },
"linter": { "rules": { "nursery": {
  "useSortedClasses": { "level": "error", "fix": "safe", "options": { "functions": ["cn", "cva", "clsx"] } }
} } }
```

## Existing ESLint or Prettier

Ask before replacing them. To migrate:

```sh
pnpm exec biome migrate eslint --write   # ports rules it can map, reports the rest
pnpm exec biome migrate prettier --write # ports formatter options
```

Then delete the ESLint/Prettier configs, their dependencies, and their scripts, and run
`pnpm lint:fix` once in its own commit (a formatting-only commit is easy to review and to add
to `.git-blame-ignore-revs`).

To keep them instead: skip `biome.json`, point `lint`/`lint:fix` at the existing commands
(`eslint . && prettier --check .`), and point lint-staged at `eslint --fix` and
`prettier --write`. Use `eslint-plugin-sonarjs`'s `cognitive-complexity` and ESLint's
`max-lines-per-function` for the complexity rules Biome would have given.

## Existing Jest

Ask before replacing it. Vitest runs most Jest suites after swapping `jest.fn` for `vi.fn`
and the `jest` globals for imports from `vitest`. To keep Jest, point `test` at
`jest --coverage` and move the coverage floors to `coverageThreshold` in the Jest config. Add
`"lcov"` to `coverageReporters` so `coverage/lcov.info` exists for the `Diff coverage` step. For
tests that assert nothing, see "Tests without assertions" above.

## Monorepo

Put the gates at the root and run them over the whole tree; Biome, FTA, jscpd and cccc scan
from `.`, and knip understands workspaces natively. Keep one `vitest.config.ts` with
`test.projects` pointing at each package, or one per package with the root `test` script
delegating (`pnpm -r test`, `turbo run test`). Run `typecheck` per package (`pnpm -r
typecheck` or `turbo run typecheck`) because each package has its own `tsconfig.json`.
With one coverage report per package, pass them all to diff-cover in the `Diff coverage` step
(`diff-cover packages/a/coverage/lcov.info packages/b/coverage/lcov.info ...`), and give
each its own `[ ! -f ... ]` check in that step.

## Hooks too slow

The template runs typecheck, the whole test suite and the metrics on every commit, which suits
repos where that takes under a minute. When it does not, move `pnpm test` and
`pnpm metrics:check` to `.husky/pre-push` (next to `pnpm build`) and leave `lint-staged` and
`pnpm typecheck` in pre-commit. CI still runs everything.

## End-to-end tests (optional)

For a web app with critical flows, add Playwright: `pnpm create playwright` (choose
`e2e/` as the folder). Add `"test:e2e": "playwright test"`, exclude `e2e/**` from Vitest, and
add a separate CI job that runs `pnpm exec playwright install --with-deps chromium` and
`pnpm test:e2e`. Keep it out of the commit hook.

## Claude Code hook (optional)

Not a default gate. Offer it when the user works with Claude Code, and install it only after a
yes; never silently. Without it, the agent learns about a lint failure at commit time, after
many edits. With it, Claude Code runs `scripts/claude-post-edit.ts` after each `Edit`,
`MultiEdit` or `Write`, and the agent sees the finding on the edit that caused it. It covers the
formatter and linter only. The git hooks and CI stay the gate; this only shortens the loop.

- It runs `biome check --write` on an edited `.ts`, `.tsx`, `.js`, `.jsx`, `.json` or `.css` file,
  with the repo's `biome.json`. Biome reports an unused import and does not delete it, so an
  import added one edit before its first use survives.
- It exits 0 when the file is clean or was fixed, 2 with the remaining findings on stderr
  (Claude Code passes them to the agent), and 1 when it cannot read the payload (shown to the
  person, blocks nothing).
- When Biome is not installed (no `node_modules` yet) or cannot start (`node_modules` from
  another OS, without this platform's binary), it exits 0 with one stderr line that names
  `biome`.
- Any other file type, a deleted path, a path outside the project and a file
  `biome.json` ignores exit 0 untouched.

To install it:

1. Copy `scripts/claude-post-edit.ts` to `scripts/`.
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
               "command": "node --no-warnings \"$CLAUDE_PROJECT_DIR\"/scripts/claude-post-edit.ts",
               "timeout": 60
             }
           ]
         }
       ]
     }
   }
   ```

3. Add `"scripts/claude-post-edit.ts"` to `ignore` in `knip.json`: only `.claude/settings.json`
   names the script, and knip does not read that file, so it reports the script as unused.
4. Check it: `/hooks` in Claude Code lists the entry, and an edit that adds an `any` comes back
   to the agent with `noExplicitAny`.

The command is the same with npm, yarn and bun: it runs Biome from `node_modules` with Node
(22.18+ or 24). Yarn Plug'n'Play has no `node_modules`, so there the hook always skips; set
`nodeLinker: node-modules` or leave it out. Keep `--no-warnings` in the command: in a repo whose
`package.json` has no `"type"`, Node otherwise prints a warning that tells the agent to edit
`package.json`. With `"type": "commonjs"`, Node cannot load this or any other template script.

To remove it, delete that entry from `hooks.PostToolUse` (and the `PostToolUse` or `hooks` key
when nothing else is left in it), delete `scripts/claude-post-edit.ts`, and take it out of
`ignore` in `knip.json`. Leave the other entries alone.

## Mutation testing (optional)

Not a default gate. Skip it unless the user asks for it, or the repo has tests with
meaningful coverage (the vitest floors are met in the logic layers). Coverage shows that a
line ran, not that a test would notice it changing: Stryker changes the code in small ways (a
`>` becomes `>=`, a branch is dropped) and reruns the tests, and a mutant no test catches is
a gap. It is slow, so it never runs in `verify`, a hook or `verify.yml`. `mutation.yml` runs
it every Monday and on demand, on the source files changed since a base (the last 7 days by
default), and fails when their score is under `thresholds.break`.

Install the pinned versions from `mutation-package-fragment.json`:

```sh
pnpm add -D -E @stryker-mutator/core@10.1.1 @stryker-mutator/vitest-runner@10.1.1
```

Then:

- Copy `stryker.config.json` and set `mutate` to the logic layers that `coverage.include`
  gates in `vitest.config.ts`. A file no unit test is meant to cover (UI, service drivers)
  only adds `NoCoverage` mutants.
- Copy `github/workflows/mutation.yml` to `.github/workflows/`. The workflow passes the
  changed files as `--mutate`, which replaces `mutate`, so keep `SOURCE_DIR` and its test and
  declaration filters in step with it.
- Merge `mutation-package-fragment.json`: it adds `pnpm mutation`. Never add it to `verify`,
  `metrics:check` or a hook.
- Add `.stryker-tmp/` and `reports/mutation/` to `.gitignore`. Stryker deletes its sandbox
  after a run, but a killed run leaves `.stryker-tmp/`, a copy of the code that knip, jscpd
  and FTA would scan.
- Measure the starting score and set `thresholds.break` (`calibration.md`, §5). JSON holds no
  comments: write the score and its target in the quality-gates section of the agent
  instructions, with the rule that it only goes up.

Run one file locally with `pnpm mutation --mutate src/lib/billing.ts`, and the whole set with
`pnpm mutation`. The clear-text report lists each surviving mutant with its diff; the HTML
report is `reports/mutation/mutation.html` (CI uploads it as the `mutation-report`
artifact). The score is the share of detected mutants (killed or timed out) among those plus
survived and `NoCoverage` ones.

Why the template looks as it does (Stryker ignores keys ending in `_comment`, which hold
these reasons in the file):

- `tsconfigFile` names a file that does not exist. Stryker rewrites the named tsconfig
  through TypeScript's JavaScript API, which TypeScript 7 does not have, and stops with
  `ts.parseConfigFileTextToJson is not a function`. Vitest strips types, so the mutants still
  run. On TypeScript 5 or 6 whose tsconfig `extends` a file outside the repo root, set it back
  to `tsconfig.json`.
- There is no `@stryker-mutator/typescript-checker` for the same reason. A mutant that would
  not type-check can survive; it is not a test gap, so leave it.
- `plugins` names the Vitest runner: pnpm does not put it next to `@stryker-mutator/core`,
  where Stryker looks, and Stryker otherwise stops with `Cannot find TestRunner plugin
  "vitest"`.

An equivalent mutant (one that changes no behaviour) cannot be killed: disable it in place
with the reason, `// Stryker disable next-line EqualityOperator: same result at the bound`.
The threshold check in `verify.yml` does not read `thresholds.break`, so a lowered break is
caught in review only.

## Other CI providers

The threshold check needs the base commit and the label: run
`node scripts/thresholds-check.ts --base <target branch sha>` on merge requests, and add
`--allow-loosen` only when the provider's equivalent of the `loosen-threshold` label is set by
a person. The size check is the same: `node scripts/pr-size.ts --base <target branch sha>`,
with `--allow-large` only for the provider's equivalent of a person's `large-pr` label.

The job is: checkout with full history, install the pinned gitleaks and check its checksum,
`gitleaks git --log-opts="<base>..<head>"` over the new commits, install Node from `.nvmrc`,
frozen install, `verify`, `build`, `pnpm audit --prod --audit-level=high`, and on pull requests `jscpd . --baseline-from-ref origin/main
--fail-on-new-clones` and the diff-cover command above with the target branch in place of
`origin/$BASE_REF`. GitLab CI and others express the same steps; set `GIT_DEPTH: 0`
(GitLab) so `origin/main` exists for the jscpd baseline.
