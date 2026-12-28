## Quality gates

Every commit runs the gates below through husky; CI (`.github/workflows/verify.yml`) runs
`pnpm verify` on every pull request and every push to `main`. Run `pnpm verify` before you
say a change is done.

| Gate | Command | Fails when |
| --- | --- | --- |
| Secrets | gitleaks (pinned in `.husky/pre-commit`; CI scans the new commits) | a staged change or a new commit adds a key, token or password |
| Format, lint, import order | `pnpm lint` (Biome; `pnpm lint:fix` writes fixes) | any Biome error |
| Focused and skipped tests | `pnpm lint` (Biome `noFocusedTests`, `noSkippedTests`) | a test has `.only`, `.skip`, `.fixme`, `xit` or `xdescribe` |
| Tests without assertions | `pnpm test` (Vitest `expect.requireAssertions` in `vitest.config.ts`) | a test finishes without running an `expect(...)` matcher: `expected any number of assertion, but got none` |
| Suppressions | `pnpm lint` (Biome `noTsIgnore`) and `pnpm metrics:ts-directives` (in `metrics:check`) | a `@ts-ignore` or `@ts-nocheck`, or a `@ts-expect-error` with no description; it prints `path:line` |
| TODO comments | `pnpm metrics:todo-check` (`scripts/todo-check.ts`, in `metrics:check`) | a `TODO`, `FIXME`, `XXX` or `HACK` comment, test files included, has no `#123` or `http(s)://` link on the same line; it prints `path:line` |
| Types | `pnpm typecheck` | any `tsc` error |
| Tests and coverage | `pnpm test` (Vitest, v8 coverage) | a test fails, or coverage drops below the floors in `vitest.config.ts` |
| Diff coverage | diff-cover on `coverage/lcov.info` in `verify.yml` (pull requests only, CI only) | under 80% of the lines the pull request changes are covered; it lists each file and its missing lines. Files excluded from coverage are skipped |
| Pull request size | `node scripts/pr-size.ts --base origin/main` (`pr-size.json`; the `pr-size` job in `verify.yml`, pull requests only) | the pull request adds plus deletes more than `maxLines` lines; lockfiles and generated paths in `exclude` do not count |
| New dependencies | `node scripts/new-deps.ts --base origin/main` (the `New dependencies` step in `verify.yml`, pull requests only) | a dependency the pull request adds to a `package.json` is not on npm, its version was never published, or it is not pinned to an exact `x.y.z` |
| File maintainability | `pnpm metrics:fta` (`fta.json`) | a file's FTA score is above `score_cap` |
| File length | `pnpm metrics:file-length` (`file-length.json`: `maxLines`, `include`, `exclude`; tests, generated files and lockfiles are excluded) | a source file has more lines than `maxLines`; it prints each path, its line count and the limit |
| Duplication | `pnpm metrics:jscpd` (`.jscpd.json`) | duplication is above `threshold` % |
| Function complexity | `pnpm metrics:cccc` (`cccc.toml`); Biome cognitive complexity and function length | a function is above a limit |
| Import boundaries | `pnpm metrics:deps` (dependency-cruiser, `.dependency-cruiser.cjs`) | a circular import, or an import from a layer above (layers listed in `LAYERS`; empty by default, so only cycles fail) |
| Dead code and dependencies | `pnpm lint:unused` (knip) | an unused file, export or dependency |
| Build | `pnpm build` (pre-push) | the build fails |
| Dependency audit | `pnpm audit --prod --audit-level=high` (CI only) | a production dependency (`dependencies`, `optionalDependencies`) has a high or critical advisory, or the advisory service is unreachable |

When a gate fails, fix the code, not the gate. The fix and the forbidden shortcut for each gate
are in "Fixing a failing gate" in `references/calibration.md` of the quality-gates skill:

- Complexity, FTA or function length: split the function or file along its responsibilities;
  extract named helpers and replace branch ladders with lookup tables or early returns.
- File length: split the file by responsibility into modules and import them back. Never raise
  `maxLines`, add the file to `exclude` or join lines to get under the limit.
- Duplication: extract the shared logic once, or accept the copy only when the two copies are
  expected to diverge.
- knip: delete the unused export, file or dependency; add an entry or `ignore` to `knip.json`
  only for a real entry point knip cannot see.
- Import boundaries: break the cycle by moving the shared code into a lower module; invert or
  move the import that points up a layer. Do not add a rule exception to pass.
- Coverage: add tests for the code you changed, or list a file in `EXTERNAL_SERVICE_DRIVERS`
  in `vitest.config.ts` only when it does nothing but drive an external service.

Focused or skipped test: make the test pass or delete it, never skip it. `.only` makes the
runner drop the rest of the suite; a skipped test silently stops testing. TypeScript refuses
every skip because `it.skip` cannot carry a reason; the Python template accepts a skip only
with `reason=`, which pytest prints. For a test that cannot run on some platform, use
`it.skipIf(<real runtime condition>)`.

Test without an assertion: assert what the code returns or changes, or delete the test. A test
that only runs the code raises coverage and proves nothing. Only Vitest's `expect` counts, also
inside a helper the test calls. Never pass with `expect(true).toBe(true)`, a matcher that cannot
fail, or by turning `requireAssertions` off.

Suppression: fix the type error, never silence it. `@ts-ignore` and `@ts-nocheck` are
refused. Where an error is truly expected (a test that passes a wrong type on purpose, a wrong
upstream type), write `// @ts-expect-error <why>`: `tsc` fails it once the error is gone, and
a bare `@ts-expect-error` is refused. Never exclude the file or turn the rule off to pass.

TODO comment: do the work now and delete the comment, or open an issue and put its number or
link on the same line: `// TODO(#123): retry on timeout`. Never invent a reference, reword the
tag (`ToDo`, `NOTE`) or move the reference to the next line to pass.

gitleaks: when it prints `leaks found`, remove the secret, read it from the environment, and
tell the user to rotate it; it was on disk and may be in a commit already. A false positive (a
fake test value) is allowed only with a `// gitleaks:allow <why>` comment on that line or an
`[[allowlists]]` entry in `.gitleaks.toml` whose `description` says why, never to land a real
secret. When the hook says gitleaks is missing, run the install command it prints.

Dependency audit: when it lists an advisory, upgrade the dependency to the fixed version it
names (for a transitive one, upgrade what pulls it in). Allow-list an advisory only when no
fixed version exists, never to land a change: add its GHSA ID to `audit.ignore` in
`pnpm-workspace.yaml` with the reason in a comment above it. When the step fails because the
advisory service is unreachable, it is an outage, not a finding: rerun the job.

Diff coverage: add tests that run the lines it lists, even when the total is above the
floors. Lower `--fail-under=80` only when the repo owner asks, in its own commit; never move a
file out of `coverage.include` to pass. Reproduce it with `pnpm test`, then `uvx --from
diff-cover==12.0.0 diff-cover coverage/lcov.info --compare-branch=origin/main`.

After a change that improved a metric, run `pnpm test`, then `pnpm metrics:ratchet`. It lowers
the FTA, cccc and file-length limits and raises the coverage floors to what the code measures,
and never loosens one. Commit its change on its own.

Pull request size: a pull request over `maxLines` changed lines fails the `pr-size` job. Split
the change into smaller pull requests that each do one thing (a refactor first, then the
feature; one module at a time) and open them in order. Never raise `maxLines` in `pr-size.json`,
add source paths to `exclude`, or add the `large-pr` label: only a person adds it, for a change
that cannot be split.

New dependencies: add a package only after checking its real name on npmjs.com, and pin it with
`pnpm add -E name@x.y.z`. When the `New dependencies` step fails, fix the name or drop the
package; never switch to a range, a tag, a git or file dependency to pass.

A pull request that loosens a threshold fails CI: the `Thresholds not loosened` step compares
every cap and floor with the base branch and prints `file key: base -> head` for each one
raised, lowered or removed. Tightening is always allowed, and a config new to the repo (first
adoption) passes. The only override is the `loosen-threshold` label, and only a person adds it;
never add it, or ask for it, to land your change.

A threshold changes only on purpose, in its own commit that says why. Never bypass a hook with
`--no-verify` to land a change; it is for emergencies, and CI still runs.
