#!/usr/bin/env bash
# End-to-end check of SKILL.md step 5: apply the templates to a fixture repo the way the
# references describe, run the one command, and prove a bad commit is refused.
#
# Usage: scripts/test-fixtures.sh [typescript|python|mixed ...]   (default: all three)
# Each fixture is copied to a temp dir, so fixtures/ itself is never modified. KEEP=1 keeps
# the temp dirs. Needs network (npm, PyPI, and the GitHub release that cccc-install.ts reads),
# Node 24, pnpm, uv, and gitleaks at the version pinned in the hook templates.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TPL="$ROOT/skills/quality-gates/templates"
WORK="$(mktemp -d)"
trap '[ -n "${KEEP:-}" ] && echo "kept $WORK" || rm -rf "$WORK"' EXIT

step() { printf '\n==> %s\n' "$*"; }
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }

new_repo() { # <fixture> -> prints the repo dir
	local dir="$WORK/$1"
	cp -r "$ROOT/fixtures/$1" "$dir"
	git -C "$dir" init -q -b main
	git -C "$dir" config user.email fixture@example.com
	git -C "$dir" config user.name Fixture
	echo "$dir"
}

# references/typescript.md
apply_typescript() { # <dir>
	cd "$1"
	cp "$TPL"/typescript/{.dependency-cruiser.cjs,biome.json,fta.json,file-length.json,pr-size.json,.jscpd.json,cccc.toml,knip.json,vitest.config.ts} .
	cp -r "$TPL/typescript/scripts" scripts
	rm scripts/claude-post-edit.ts # optional; assert_claude_hook opts in
	mkdir -p .husky .github/workflows
	cp "$TPL"/typescript/husky/* .husky/
	cp "$TPL/typescript/github/workflows/verify.yml" .github/workflows/
	echo 24 > .nvmrc
	printf '.cccc.cache\n/coverage\n' >> .gitignore
	node -e '
		const fs = require("node:fs");
		const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
		const frag = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
		Object.assign(pkg, { ...frag, scripts: { ...pkg.scripts, ...frag.scripts } });
		fs.writeFileSync("package.json", JSON.stringify(pkg, null, "\t") + "\n");
	' "$TPL/typescript/package-fragment.json"
	cat "$TPL/typescript/quality-gates.md" >> AGENTS.md
	printf 'allowBuilds:\n  "@swc/core": false\n' > pnpm-workspace.yaml
	pnpm add -D -E @biomejs/biome typescript vitest @vitest/coverage-v8 \
		fta-cli jscpd knip dependency-cruiser@18.9.0 @swc/core@1.16.22 husky lint-staged @types/node
	pnpm exec biome migrate --write
	pnpm run prepare
	pnpm lint:fix
}

# references/python.md; <package> is the import package, <dir> the project directory
apply_python() { # <repo> <project dir> <package>
	local repo="$1" proj="$2" pkg="$3"
	cd "$proj"
	uv add --dev ruff mypy pytest pytest-cov complexipy vulture deptry import-linter==2.17 pre-commit
	{ echo; sed "s/your_package/$pkg/g" "$TPL/python/pyproject-fragment.toml"; } >> pyproject.toml
	printf '.coverage\nhtmlcov/\ncoverage.xml\n' >> "$repo/.gitignore"
	cp "$TPL/python/.pre-commit-config.yaml" "$repo/"
	cp "$TPL/python/.jscpd.json" "$repo/"
	cp "$TPL/python/file-length.toml" "$TPL/python/pr-size.toml" .
	cp -r "$TPL/python/scripts" scripts
	rm scripts/claude_post_edit.py # optional; assert_claude_hook opts in
	cat "$TPL/python/quality-gates.md" >> "$repo/AGENTS.md"
	uv run ruff check --fix
	uv run ruff format
}

# SKILL.md "Both languages in one repo": husky owns the hook, jscpd runs once from the root,
# and every hook entry points into backend/ (references/python.md, "subdirectory").
merge_mixed_config() { # <repo>
	cd "$1"
	sed -E -i \
		-e 's|entry: uv run ruff|entry: uv run --project backend ruff|' \
		-e 's|entry: uv run (mypy\|pytest\|complexipy\|vulture\|deptry\|lint-imports\|python)|entry: uv run --directory backend \1|' \
		-e 's|^( +)types_or: \[python, pyi\]|&\n\1files: ^backend/|' \
		-e '/# gitleaks is a Go binary/,/^$/d' \
		-e '/- id: jscpd/,$d' .pre-commit-config.yaml
	! grep -q 'id: gitleaks' .pre-commit-config.yaml || fail "gitleaks hook still in .pre-commit-config.yaml"
	echo 'uv run --project backend pre-commit run' >> .husky/pre-commit
	cat > .jscpd.json <<'JSON'
{
	"threshold": 5,
	"minTokens": 50,
	"reporters": ["console"],
	"ignore": [
		"**/node_modules/**",
		"**/.venv/**",
		"**/__pycache__/**",
		"**/dist/**",
		"**/build/**",
		"**/coverage/**",
		"**/htmlcov/**",
		"**/*.test.ts",
		"backend/tests/**",
		".agents/**",
		".claude/**",
		"pnpm-lock.yaml",
		"uv.lock"
	],
	"format": ["typescript", "tsx", "javascript", "jsx", "python"]
}
JSON
	# Biome also formats the Markdown and YAML that the Python templates just added.
	pnpm lint:fix
}

# Anti-slop rules (biome.json): one bad file per rule, and one clean file that uses the
# allowed alternatives. Each must name its rule in the hook output.
SLOP_ANY='export function parse(input: string): any {
	return JSON.parse(input);
}'
SLOP_NONNULL='export function first(items: string[]): string {
	return items[0]!;
}'
SLOP_EMPTY='export function noop(): void {}'
SLOP_CLEAN='export function parse(input: string): unknown {
	return JSON.parse(input);
}

export function first(items: string[]): string {
	const item = items[0];
	if (item === undefined) throw new Error("empty list");
	return item;
}

export function noop(): void {
	// intentionally empty: callers pass this as a default callback
}'

# File length (file-length.json, file-length.toml): with the limit set to 300, a 301-line
# source file is refused with its path, line count and limit named, and a 300-line file
# commits. The lines are comments, so no other gate (coverage, duplication) has a say.
long_file() { # <lines> <comment marker> [first line]
	local i=1
	if [ -n "${3:-}" ]; then echo "$3"; i=2; fi
	for (( ; i <= $1; i++)); do echo "$2 line $i of a file at the length limit"; done
}
assert_file_length() { # <repo> <config> <file> <comment marker> [first line]
	local repo="$1" config="$2" file="$3" marker="$4" first="${5:-}"
	cd "$repo"
	sed -E -i 's/("maxLines": |^max-lines = )[0-9]+/\1300/' "$config"
	grep -Eq '("maxLines": |^max-lines = )300' "$config" || fail "could not set the limit in $config"
	git add "$config"
	git commit -q -m "Set the file-length limit to 300" || fail "the commit that sets the limit was refused"
	assert_bad_commit_refused "$repo" "$file" "$(long_file 301 "$marker" "$first")" "$file: 301 lines (limit 300)"
	cd "$repo"
	long_file 300 "$marker" "$first" > "$file"
	[ "$(wc -l < "$file")" -eq 300 ] || fail "$file does not have 300 lines"
	git add "$file"
	git commit -q -m "Add a file exactly at the file-length limit" || fail "the 300-line $file was refused"
	echo "accepted as expected: $file at 300 lines"
}

# A commit with an unused import and a debug print must be refused and leave HEAD alone.
# An optional <rule> must also appear in the hook output.
assert_bad_commit_refused() { # <repo> <file> <content> [rule]
	local repo="$1" file="$2" rule="${4:-}" before
	cd "$repo"
	before="$(git rev-parse HEAD)"
	printf '%s\n' "$3" > "$file"
	git add "$file"
	if git commit -q -m "Add a file with an unused import and a debug print" > "$WORK/bad-commit.log" 2>&1; then
		cat "$WORK/bad-commit.log"
		fail "git commit accepted $file (unused import and debug print)"
	fi
	[ "$(git rev-parse HEAD)" = "$before" ] || fail "HEAD moved after the refused commit"
	if [ -n "$rule" ]; then
		grep -q "$rule" "$WORK/bad-commit.log" || { cat "$WORK/bad-commit.log"; fail "output has no $rule for $file"; }
	fi
	echo "refused as expected: $file"
	git reset -q HEAD "$file"
	rm "$file"
}

TS_BAD='import { readFileSync } from "node:fs";

export function noisy(): void {
	console.log("debug");
}'
PY_BAD='import os


def noisy() -> None:
    print("debug")'

# gitleaks: a staged fake AWS access key is refused with its rule named, and the same file
# without the key commits. The key is split in two so this script holds no key-shaped string.
FAKE_AWS_KEY="AKIA""QYLPMN5HHHFPZAM2"
assert_secret_refused() { # <repo>
	local repo="$1"
	assert_bad_commit_refused "$repo" .env.example "AWS_ACCESS_KEY_ID=$FAKE_AWS_KEY" aws-access-token
	cd "$repo"
	printf 'AWS_ACCESS_KEY_ID=\n' > .env.example
	git add .env.example
	git commit -q -m "Add an env example without the key" || fail "the commit without the key was refused"
	echo "accepted as expected: .env.example without the key"
}

# With another gitleaks version on PATH the hook must refuse the commit and print the install
# command, never pass. A missing binary takes the same branch (found: none).
assert_wrong_gitleaks_refused() { # <repo>
	local repo="$1" before
	mkdir -p "$WORK/fake-gitleaks"
	printf '#!/bin/sh\necho 8.0.0\n' > "$WORK/fake-gitleaks/gitleaks"
	chmod +x "$WORK/fake-gitleaks/gitleaks"
	cd "$repo"
	before="$(git rev-parse HEAD)"
	printf 'AWS_REGION=eu-west-1\n' >> .env.example
	git add .env.example
	if PATH="$WORK/fake-gitleaks:$PATH" git commit -q -m "Commit with the wrong gitleaks" > "$WORK/gitleaks.log" 2>&1; then
		cat "$WORK/gitleaks.log"
		fail "the hook passed with gitleaks 8.0.0 instead of the pinned version"
	fi
	[ "$(git rev-parse HEAD)" = "$before" ] || fail "HEAD moved after the refused commit"
	grep -q "is required, found: 8.0.0" "$WORK/gitleaks.log" && grep -q "curl -sSfL https://github.com/gitleaks" "$WORK/gitleaks.log" \
		|| { cat "$WORK/gitleaks.log"; fail "the hook did not print the gitleaks install command"; }
	echo "refused as expected: wrong gitleaks version, install command printed"
	git checkout -q HEAD -- .env.example
}

# Focused and skipped tests (biome.json noFocusedTests, noSkippedTests): a committed `it.only`
# or `it.skip` must be refused with its rule named. Biome's fix for both is unsafe, so
# lint-staged's `biome check --write` cannot quietly rewrite them.
TS_FOCUSED='import { expect, it } from "vitest";
import { greet } from "./greet.js";

it.only("greet names the person", () => {
	expect(greet("Ada")).toBe("Hello, Ada!");
});'
TS_SKIPPED="${TS_FOCUSED/it.only/it.skip}"

# Tests without assertions (vitest.config.ts expect.requireAssertions; the test-assertions hook,
# scripts/check_test_assertions.py): a test that only runs the code is refused with the tool's
# message, and the same test with an assertion commits.
TS_NO_ASSERTION='import { it } from "vitest";
import { greet } from "./greet.js";

it("greet runs", () => {
	greet("Ada");
});'
TS_WITH_ASSERTION='import { expect, it } from "vitest";
import { greet } from "./greet.js";

it("greet runs", () => {
	expect(greet("Ada")).toContain("Ada");
});'
assert_test_assertions() { # <repo> <test file> <text without> <text with> <message>
	local repo="$1" file="$2" with="$4" message="$5"
	assert_bad_commit_refused "$repo" "$file" "$3" "$message"
	cd "$repo"
	printf '%s\n' "$with" > "$file"
	git add "$file"
	git commit -q -m "Add a test that asserts" || fail "the test with an assertion was refused in $file"
	echo "accepted as expected: a test with an assertion in $file"
}

# Type-checker suppressions: `@ts-ignore` is refused by Biome (noTsIgnore, with its fix off so
# lint-staged cannot rewrite it), `@ts-nocheck` and a bare `@ts-expect-error` by
# scripts/ts-directives.ts in `metrics:check`, which names path:line. A described
# `@ts-expect-error` commits. Each case is a test file, so coverage has no say.
TS_EXPECT_REASON="the test proves a string survives where the type says number"
TS_DIRECTIVE_OK="import { expect, it } from \"vitest\";

it(\"keeps the runtime value under a wrong type\", () => {
	// @ts-expect-error $TS_EXPECT_REASON
	const width: number = \"wide\";
	expect(width).toBe(\"wide\");
});"
TS_IGNORE="${TS_DIRECTIVE_OK/@ts-expect-error $TS_EXPECT_REASON/@ts-ignore}"
TS_EXPECT_BARE="${TS_DIRECTIVE_OK/@ts-expect-error $TS_EXPECT_REASON/@ts-expect-error}"
TS_NOCHECK="// @ts-nocheck
${TS_DIRECTIVE_OK/	\/\/ @ts-expect-error $TS_EXPECT_REASON
/}"
assert_ts_directives() { # <repo>
	local repo="$1"
	assert_bad_commit_refused "$repo" src/lib/ignored.test.ts "$TS_IGNORE" noTsIgnore
	assert_bad_commit_refused "$repo" src/lib/nocheck.test.ts "$TS_NOCHECK" \
		"src/lib/nocheck.test.ts:1: @ts-nocheck"
	assert_bad_commit_refused "$repo" src/lib/expect-bare.test.ts "$TS_EXPECT_BARE" \
		"src/lib/expect-bare.test.ts:4: @ts-expect-error has no description"
	cd "$repo"
	printf '%s\n' "$TS_DIRECTIVE_OK" > src/lib/directives.test.ts
	git add src/lib/directives.test.ts
	git commit -q -m "Add a described @ts-expect-error" || fail "the described @ts-expect-error was refused"
	echo "accepted as expected: @ts-expect-error with a description"
}

# Python skips (scripts/check_test_skips.py, the test-skips hook): a bare
# `@pytest.mark.skip` is refused, the same test with `reason=` commits.
assert_py_skips() { # <repo>
	local repo="$1"
	assert_bad_commit_refused "$repo" tests/test_skipped.py \
		"$(cat "$PY_VIOLATIONS_DIR/skips/test_skip_bare.py")" "pytest.mark.skip has no reason="
	cd "$repo"
	cp "$PY_VIOLATIONS_DIR/skips/test_skip_with_reason.py" tests/test_skipped.py
	git add tests/test_skipped.py
	git commit -q -m "Skip a test with a reason" || fail "the skip with reason= was refused"
	echo "accepted as expected: @pytest.mark.skip with reason="
}

# Suppressions (PGH003, PGH004, RUF100 in pyproject-fragment.toml): a bare `# noqa`, a bare
# `# type: ignore` and an unused `# noqa: E501` are each refused at commit with the rule named
# (`ruff check --fix --show-fixes` names RUF100 when it removes the unused one), and the code
# must be in the template's extend-select. A test file with `# noqa: E722  reason` and
# `# type: ignore[attr-defined]`, both suppressing a real finding, commits.
assert_py_suppressions() { # <repo>
	local repo="$1" file code
	for pair in noqa_bare.py:PGH004 type_ignore_bare.py:PGH003 noqa_unused.py:RUF100; do
		file="${pair%%:*}" code="${pair##*:}"
		assert_selected "$repo" "$code"
		assert_bad_commit_refused "$repo" "src/demo_app/$file" \
			"$(cat "$PY_VIOLATIONS_DIR/suppressions/$file")" "$code"
	done
	cd "$repo"
	cp "$PY_VIOLATIONS_DIR/suppressions/test_coded_suppressions.py" tests/
	git add tests/test_coded_suppressions.py
	git commit -q -m "Suppress with rule codes and a reason" || fail "the coded suppressions were refused"
	echo "accepted as expected: # noqa: E722 with a reason and # type: ignore[attr-defined]"
}

# TODO comments (scripts/todo-check.ts in `metrics:check`, scripts/check_todos.py in the
# todo-check hook): a TODO, FIXME, XXX or HACK comment with no issue reference on its line
# is refused with `path:line` named, and `TODO(#123):` and a same-line URL commit. Each case
# is a test file, so tests are proven to be checked and coverage has no say.
TS_TODO_TEST='import { expect, it } from "vitest";

it("adds two numbers", () => {
	@COMMENT@
	expect(1 + 1).toBe(2);
});'
PY_TODO_TEST='def test_adds_two_numbers() -> None:
    @COMMENT@
    assert sum([1, 1]) == 2'
assert_todo_comments() { # <repo> <test file> <comment marker> <template> <comment line>
	local repo="$1" file="$2" c="$3" template="$4" line="$5" tag
	for tag in TODO FIXME XXX HACK; do
		assert_bad_commit_refused "$repo" "$file" "${template/@COMMENT@/$c $tag: handle errors}" \
			"$file:$line: $c $tag: handle errors"
	done
	cd "$repo"
	printf '%s\n' "${template/@COMMENT@/$c TODO(#123): handle errors}" > "$file"
	git add "$file"
	git commit -q -m "Add a TODO that names its issue" || fail "TODO(#123): was refused in $file"
	echo "accepted as expected: TODO(#123): in $file"
	printf '%s\n' "${template/@COMMENT@/$c FIXME see https://github.com/org/repo/issues/9}" > "$file"
	git add "$file"
	git commit -q -m "Point a FIXME at its issue URL" || fail "a FIXME with a same-line URL was refused in $file"
	echo "accepted as expected: a FIXME with a same-line URL in $file"
}

commit_clean() { # <repo>: a good commit must pass the hooks
	cd "$1"
	git add -A
	git commit -q -m "Apply the quality gates"
}

check_typescript_gates() { # <repo>
	cd "$1"
	step "pnpm verify"; pnpm verify
	step "pnpm build"; pnpm build
	[ "$(git config core.hooksPath)" = ".husky/_" ] || fail "core.hooksPath is not .husky/_"
}

check_python_gates() { # <repo> <project dir>
	cd "$1"
	git add -A
	step "pre-commit run --all-files"; uv run --project "$2" pre-commit run --all-files
}

# The violation files sit outside src/ so the clean fixture passes; copy them in, expect
# dependency-cruiser to refuse them with the named rule, and remove them again.
assert_boundary_refused() { # <repo> <rule> <fixture dir> <layers>
	local repo="$1" rule="$2" set="$3" layers="$4"
	cd "$repo"
	cp -r "$VIOLATIONS_DIR/$set"/. src/
	cp .dependency-cruiser.cjs "$WORK/depcruise.bak"
	sed -i "s|^const LAYERS = \[\];|const LAYERS = [$layers];|" .dependency-cruiser.cjs
	if pnpm metrics:deps > "$WORK/deps.log" 2>&1; then
		cat "$WORK/deps.log"
		fail "dependency-cruiser accepted the $set violation"
	fi
	grep -q "$rule" "$WORK/deps.log" || { cat "$WORK/deps.log"; fail "output has no $rule for $set"; }
	echo "refused as expected: $set ($rule)"
	cp "$WORK/depcruise.bak" .dependency-cruiser.cjs
	git clean -fdq src
}

# Mutation check: with the `no-circular` rule deleted the cycle is accepted, so the cycle
# assertion must fail. Proves the step tests the rule and not just any non-zero exit.
assert_cycle_step_needs_rule() { # <repo>
	local repo="$1"
	cd "$repo"
	cp .dependency-cruiser.cjs "$WORK/depcruise.orig"
	perl -0pi -e 's/\t\t\{\n\t\t\tname: "no-circular".*?\n\t\t\},\n//s' .dependency-cruiser.cjs
	! grep -q '"no-circular"' .dependency-cruiser.cjs || fail "could not remove no-circular"
	if (assert_boundary_refused "$repo" no-circular cycle '') > "$WORK/mutation.log" 2>&1; then
		cat "$WORK/mutation.log"
		fail "the cycle step still passed with no-circular removed"
	fi
	grep -q "accepted the cycle violation" "$WORK/mutation.log" || { cat "$WORK/mutation.log"; fail "cycle step failed for another reason"; }
	echo "cycle step fails without no-circular, as expected"
	cp "$WORK/depcruise.orig" .dependency-cruiser.cjs
	git clean -fdq src
}

# references/python.md "Ratchet the thresholds": the fixture's code is simpler and better
# covered than the template defaults, so the first run must lower or raise a threshold and a
# second run must change nothing. pyproject.toml is then restored from the index.
assert_py_ratchet() { # <repo>
	cd "$1"
	uv run pytest -q > /dev/null
	uv run python scripts/metrics_ratchet.py | tee "$WORK/ratchet.log"
	grep -Eq '^pyproject.toml: (max-complexity-allowed|fail_under) ' "$WORK/ratchet.log" \
		|| fail "metrics_ratchet changed no threshold"
	uv run python scripts/metrics_ratchet.py | grep -q "nothing changed" \
		|| fail "a second metrics_ratchet run changed a threshold"
	git diff --quiet -- pyproject.toml && fail "metrics_ratchet did not write pyproject.toml"
	git checkout -q -- pyproject.toml file-length.toml
}

# Python twin of assert_boundary_refused: copy a violation set into the package, expect
# `uv run lint-imports` to exit non-zero naming the broken contract, and remove it again.
assert_py_boundary_refused() { # <repo> <contract name> <fixture dir> <layers>
	local repo="$1" contract="$2" set="$3" layers="$4"
	cd "$repo"
	cp -r "$PY_VIOLATIONS_DIR/$set"/. src/demo_app/
	cp pyproject.toml "$WORK/pyproject.bak"
	sed -i "s|^layers = \[\]|layers = [$layers]|" pyproject.toml
	if uv run lint-imports > "$WORK/imports.log" 2>&1; then
		cat "$WORK/imports.log"
		fail "import-linter accepted the $set violation"
	fi
	grep -q "$contract BROKEN" "$WORK/imports.log" || { cat "$WORK/imports.log"; fail "output has no broken '$contract' for $set"; }
	echo "refused as expected: $set ($contract)"
	cp "$WORK/pyproject.bak" pyproject.toml
	git clean -fdq src
}

# The applied pyproject.toml lists <rule code> in [tool.ruff.lint] extend-select.
assert_selected() { # <repo> <rule code>
	cd "$1"
	python3 -I - "$2" <<'PY' || fail "$2 is not in [tool.ruff.lint] extend-select of the applied template"
import sys, tomllib
with open("pyproject.toml", "rb") as f:
    selected = tomllib.load(f)["tool"]["ruff"]["lint"]["extend-select"]
sys.exit(0 if sys.argv[1] in selected else 1)
PY
}

# Anti-slop rules. Ruff's defaults and other selectors can already fire E722 and friends, so a
# refusal alone does not prove the template selects the code. Each bad file must therefore pass
# three checks: the code is in the project's `extend-select` (read from the applied
# pyproject.toml), `ruff --isolated --select <code>` alone refuses the file with that code in
# its output, and the pre-commit hook exits non-zero. Removing a code from the template fails
# the first check.
assert_slop_refused() { # <repo> <fixture file> <rule code>
	local repo="$1" file="$2" code="$3"
	assert_selected "$repo" "$code"
	cp "$PY_VIOLATIONS_DIR/slop/$file" "src/demo_app/$file"
	if uv run ruff check --isolated --no-fix --select "$code" "src/demo_app/$file" > "$WORK/slop.log" 2>&1; then
		cat "$WORK/slop.log"
		fail "ruff --select $code accepted $file"
	fi
	grep -q "$code" "$WORK/slop.log" || { cat "$WORK/slop.log"; fail "output has no $code for $file"; }
	if uv run pre-commit run ruff-check --files "src/demo_app/$file" > "$WORK/slop.log" 2>&1; then
		cat "$WORK/slop.log"
		fail "the ruff-check hook accepted $file (expected $code)"
	fi
	grep -q "$code" "$WORK/slop.log" || { cat "$WORK/slop.log"; fail "hook output has no $code for $file"; }
	echo "refused as expected: $file ($code)"
	rm "src/demo_app/$file"
}

assert_slop_clean_passes() { # <repo>
	cd "$1"
	grep -q '"tests/\*\*" = \[.*"S101"' pyproject.toml || fail "tests/** is not exempt from S101 in pyproject.toml"
	cp "$PY_VIOLATIONS_DIR/slop/clean.py" src/demo_app/slop_clean.py
	cp "$PY_VIOLATIONS_DIR/slop/test_assert_in_tests.py" tests/test_slop_clean.py
	uv run pre-commit run ruff-check --files src/demo_app/slop_clean.py tests/test_slop_clean.py \
		|| fail "ruff refused the clean slop case or an assert under tests/"
	echo "accepted as expected: clean case and assert in tests/"
	rm src/demo_app/slop_clean.py tests/test_slop_clean.py
}

# Anti-slop rules: each bad file is refused with its rule named, the clean file commits.
assert_slop_rules() { # <repo>
	local repo="$1"
	assert_bad_commit_refused "$repo" src/lib/any.ts "$SLOP_ANY" noExplicitAny
	assert_bad_commit_refused "$repo" src/lib/nonnull.ts "$SLOP_NONNULL" noNonNullAssertion
	assert_bad_commit_refused "$repo" src/lib/empty.ts "$SLOP_EMPTY" noEmptyBlockStatements
	cd "$repo"
	printf '%s\n' "$SLOP_CLEAN" > src/clean.ts
	git add src/clean.ts
	git commit -q -m "Add a file that uses the allowed alternatives" || { git status --short; fail "clean slop-free file was refused"; }
	echo "accepted as expected: src/clean.ts"
}

# references/<lang>.md "Loosened thresholds (CI)": against the commit just made, the unchanged
# tree passes, a loosened threshold fails with its `file key: base -> head` line, and the
# `loosen-threshold` override (--allow-loosen) turns it into a warning. The config is restored.
assert_thresholds_check() { # <dir> <file> <from> <to> <expected line> <command...>
	local dir="$1" file="$2" from="$3" to="$4" expected="$5"
	shift 5
	cd "$dir"
	"$@" --base HEAD || fail "the threshold check failed on an unchanged tree"
	sed -i "s|$from|$to|" "$file"
	if "$@" --base HEAD > "$WORK/thresholds.log" 2>&1; then
		cat "$WORK/thresholds.log"
		fail "the threshold check accepted $from -> $to in $file"
	fi
	grep -qxF "$expected" "$WORK/thresholds.log" || { cat "$WORK/thresholds.log"; fail "output has no '$expected'"; }
	"$@" --base HEAD --allow-loosen | grep -qxF "::warning::$expected" \
		|| fail "--allow-loosen did not pass with a warning"
	echo "refused as expected: $expected"
	git checkout -q -- "$file"
}

# verify.yml "Diff coverage" (CI only, pull requests): the step's own script, read from the
# workflow template, runs on a branch against a local `origin` as CI would run it. A change
# whose lines are under 80% covered fails and names the file with its missing lines, a missing
# report fails with the step's message, and a change to no covered source file passes.
step_script() { # <step name> <verify.yml>: prints the `run` of the step with that name
	# awk, not a YAML parser: the fixtures workflow installs nothing at the repo root. The
	# block scalar is every line after `run: |` indented deeper than `run:`.
	awk -v name="$1" '
		$0 ~ "^ *- name: " name " *$" { step = 1; next }
		step && /^ *- / && !inrun { exit }
		step && !inrun && /^ *run: \| *$/ { inrun = 1; indent = index($0, "run:"); next }
		inrun {
			if ($0 ~ /^ *$/) { print ""; next }
			match($0, /^ */)
			if (RLENGTH < indent) exit
			print substr($0, depth ? depth + 1 : (depth = RLENGTH) + 1)
			found = 1
		}
		END { exit !found }
	' "$2"
}
run_diff_cover() { # <log>: the step as GitHub Actions runs it (bash -eo pipefail)
	BASE_REF=main bash --noprofile --norc -eo pipefail "$WORK/diff-cover.sh" > "$1" 2>&1
}
DC_TS_SRC='export function double(n: number): number {
	return n * 2;
}

export function sign(n: number): string {
	if (n < 0) {
		return "negative";
	}
	if (n === 0) {
		return "zero";
	}
	return "positive";
}'
DC_TS_TEST='import { expect, it } from "vitest";
import { double } from "./sign.js";

it("doubles", () => {
	expect(double(2)).toBe(4);
});'
DC_PY_SRC='def double(n: int) -> int:
    return n * 2


def sign(n: int) -> str:
    if n < 0:
        return "negative"
    if n == 0:
        return "zero"
    return "positive"'
DC_PY_TEST='from demo_app.sign import double


def test_double() -> None:
    assert double(2) == 4'
# <project dir> is the step's working-directory, relative to the repo ("." at the root); the
# file paths are relative to it, and diff-cover prints them relative to the repo root.
assert_diff_coverage() { # <repo> <project dir> <verify.yml> <report> <src> <src text> <test> <test text> <uncovered file> <comment marker> <test cmd...>
	local repo="$1" dir="$2" workflow="$3" report="$4" src="$5" src_text="$6" test="$7" test_text="$8" other="$9" marker="${10}"
	shift 10
	local prefix="${dir#.}"
	prefix="${prefix:+$prefix/}"
	step_script "Diff coverage" "$workflow" > "$WORK/diff-cover.sh" || fail "no Diff coverage step in $workflow"
	grep -q -- "diff-cover .*--fail-under=80" "$WORK/diff-cover.sh" || { cat "$WORK/diff-cover.sh"; fail "the Diff coverage step does not run diff-cover with --fail-under=80"; }
	cd "$repo"
	git remote add origin "$repo"
	git fetch -q origin
	git checkout -q -b diff-coverage
	cd "$dir"

	# The hooks run the whole suite and its global floor; the case is about the CI step, so
	# the branch commits skip them.
	printf '%s\n' "$src_text" > "$src"
	printf '%s\n' "$test_text" > "$test"
	git add "$src" "$test"
	git commit -q --no-verify -m "Add sign() without a test"
	"$@" > "$WORK/diff-tests.log" 2>&1 || true
	[ -f "$report" ] || { cat "$WORK/diff-tests.log"; fail "the tests did not write $report"; }
	if run_diff_cover "$WORK/diff-cover.log"; then
		cat "$WORK/diff-cover.log"
		fail "diff coverage passed a change whose new lines are under 80% covered"
	fi
	grep -q "Coverage is below 80%" "$WORK/diff-cover.log" && grep -Eq "^$prefix$src \([0-9.]+%\): Missing lines [0-9]" "$WORK/diff-cover.log" \
		|| { cat "$WORK/diff-cover.log"; fail "diff coverage did not list $prefix$src with its missing lines"; }
	echo "refused as expected: $(grep -E "^$prefix$src " "$WORK/diff-cover.log")"

	rm -f "$report"
	if run_diff_cover "$WORK/diff-cover.log"; then
		cat "$WORK/diff-cover.log"
		fail "diff coverage passed without $report"
	fi
	grep -q "::error::$report is missing" "$WORK/diff-cover.log" || { cat "$WORK/diff-cover.log"; fail "no message for the missing $report"; }
	echo "refused as expected: $report missing"

	git reset -q --hard main
	echo "$marker a change outside the coverage report" >> "$other"
	git add "$other"
	git commit -q --no-verify -m "Change a file outside the coverage report"
	"$@" > "$WORK/diff-tests.log" 2>&1 || { cat "$WORK/diff-tests.log"; fail "the tests failed on a change to $other"; }
	run_diff_cover "$WORK/diff-cover.log" || { cat "$WORK/diff-cover.log"; fail "diff coverage failed a change to no covered file ($other)"; }
	grep -q "No lines with coverage information in this diff" "$WORK/diff-cover.log" \
		|| { cat "$WORK/diff-cover.log"; fail "diff coverage did not skip $other"; }
	echo "accepted as expected: a change to $other only"

	cd "$repo"
	git checkout -q main
	git branch -q -D diff-coverage
	git remote remove origin
}

# verify.yml "Pull request size" (the pr-size job, CI only, pull requests): the step's own script,
# read from the workflow template, runs on a branch against `main` as CI would run it. A branch
# over the limit fails and names its largest file, the `large-pr` label turns that into a
# warning, a lockfile change does not count, and a small change passes. <dir> is where the
# step runs (the config's folder); the files are written relative to the repo root.
assert_pr_size() { # <repo> <dir> <verify.yml> <source file> <lockfile>
	local repo="$1" dir="$2" workflow="$3" src="$4" lock="$5"
	step_script "Pull request size" "$workflow" > "$WORK/pr-size.sh" || fail "no Pull request size step in $workflow"
	cd "$repo"
	git checkout -q -b pr-size
	run_pr_size() { # <label> <log>
		(cd "$dir" && BASE_SHA=main LARGE_LABEL="$1" bash --noprofile --norc -eo pipefail "$WORK/pr-size.sh") > "$2" 2>&1
	}

	mkdir -p "$(dirname "$src")"
	seq 1 600 | sed 's/^/# line /' > "$src"
	git add "$src"
	git commit -q --no-verify -m "Add a 600-line change"
	if run_pr_size false "$WORK/pr-size.log"; then
		cat "$WORK/pr-size.log"
		fail "pr-size passed a 600-line change"
	fi
	grep -q "over the limit of 500" "$WORK/pr-size.log" && grep -qF "  $src: 600 lines" "$WORK/pr-size.log" \
		|| { cat "$WORK/pr-size.log"; fail "pr-size did not name $src with its size"; }
	echo "refused as expected: $(head -1 "$WORK/pr-size.log")"
	run_pr_size true "$WORK/pr-size.log" || { cat "$WORK/pr-size.log"; fail "the large-pr label did not let the change through"; }
	grep -q "^::warning::pr-size: 600 changed lines" "$WORK/pr-size.log" \
		|| { cat "$WORK/pr-size.log"; fail "the large-pr label printed no warning"; }
	echo "allowed with a warning: the large-pr label"

	git reset -q --hard main
	seq 1 5000 >> "$lock"
	mkdir -p "$(dirname "$src")"
	seq 1 40 | sed 's/^/# line /' > "$src"
	git add "$lock" "$src"
	git commit -q --no-verify -m "Add a small change and lockfile churn"
	run_pr_size false "$WORK/pr-size.log" || { cat "$WORK/pr-size.log"; fail "pr-size refused a 40-line change"; }
	grep -q "pr-size: 40 changed lines in 1 file(s) (1 excluded)" "$WORK/pr-size.log" \
		|| { cat "$WORK/pr-size.log"; fail "pr-size did not exclude $lock"; }
	echo "accepted as expected: $(cat "$WORK/pr-size.log")"

	git checkout -q main
	git branch -q -D pr-size
}

# references/<lang>.md "Claude Code hook (optional)": merge the settings fragment into a
# .claude/settings.json that already has a PostToolUse entry, then run the merged command as
# Claude Code does. A messy file is fixed (exit 0) and a finding exits 2 with its rule on
# stderr. The opted-in tree must still commit through every hook.
assert_claude_hook() { # <repo> <project dir> <lang> <script> <file> <messy text> <failing text> <rule>
	local repo="$1" dir="$2" lang="$3" script="$4" file="$5" messy="$6" failing="$7" rule="$8" status
	cd "$repo"
	cp "$TPL/$lang/scripts/$script" "$dir/scripts/"
	mkdir -p .claude
	[ -f .claude/settings.json ] || echo '{"hooks":{"PostToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"true"}]}]}}' > .claude/settings.json
	node -e '
		const fs = require("node:fs");
		const [fragment, dir] = process.argv.slice(1);
		const settings = JSON.parse(fs.readFileSync(".claude/settings.json", "utf8"));
		const entries = JSON.parse(fs.readFileSync(fragment, "utf8")).hooks.PostToolUse;
		const hook = entries[0].hooks[0];
		if (dir !== ".") hook.command = hook.command.replace("/scripts/", `/${dir}/scripts/`);
		settings.hooks.PostToolUse.push(...entries);
		fs.writeFileSync(".claude/settings.json", JSON.stringify(settings, null, "\t") + "\n");
		fs.writeFileSync(process.argv[3], hook.command);
	' "$TPL/$lang/claude/settings-fragment.json" "$dir" "$WORK/claude-hook.sh"
	run_claude_hook() { # <text>: write the file, then send the payload of that Write
		printf '%s\n' "$1" > "$repo/$file"
		printf '{"hook_event_name":"PostToolUse","tool_name":"Write","tool_input":{"file_path":"%s"}}' "$repo/$file" \
			| (cd "$WORK" && CLAUDE_PROJECT_DIR="$repo" sh "$WORK/claude-hook.sh") > "$WORK/claude-hook.log" 2>&1
	}
	run_claude_hook "$messy" || { cat "$WORK/claude-hook.log"; fail "the $lang Claude Code hook did not fix $file"; }
	[ "$(cat "$file")" != "$messy" ] || fail "the $lang Claude Code hook left $file unformatted"
	status=0; run_claude_hook "$failing" || status=$?
	[ "$status" -eq 2 ] && grep -q "$rule" "$WORK/claude-hook.log" \
		|| { cat "$WORK/claude-hook.log"; fail "the $lang Claude Code hook exited $status without $rule, expected 2"; }
	echo "reported as expected: $file ($rule, exit 2)"
	rm "$file"
	if [ "$lang" = typescript ]; then
		# Read the report, not the exit code: earlier steps leave unused files of their own.
		pnpm lint:unused > "$WORK/knip.log" 2>&1 || true
		grep -q "scripts/$script" "$WORK/knip.log" || fail "knip accepts the hook script without the ignore entry; drop that step from the reference"
		sed -i 's|"{.agents,.claude}/\*\*"|&, "scripts/claude-post-edit.ts"|' knip.json
		pnpm lint:unused > "$WORK/knip.log" 2>&1 || true
		! grep "scripts/$script" "$WORK/knip.log" || fail "knip refused the opted-in hook script"
		echo "accepted as expected: scripts/$script in knip.json ignore"
	fi
	git add -A
	git commit -q -m "Opt in to the $lang Claude Code hook" || fail "the opted-in $lang hook does not pass the gates"
}
TS_MESSY='export const total   =  1'
PY_MESSY='total   =  1'
PY_UNDEFINED='total = missing_name'

test_typescript() {
	local repo; repo="$(new_repo typescript)"
	VIOLATIONS_DIR="$WORK/violations"
	mv "$repo/violations" "$VIOLATIONS_DIR"
	step "typescript: apply templates"; (apply_typescript "$repo")
	check_typescript_gates "$repo"
	step "typescript: good commit passes, bad commit is refused"
	commit_clean "$repo"
	step "typescript: a raised score_cap fails the threshold check"
	assert_thresholds_check "$repo" fta.json '"score_cap": 60' '"score_cap": 61' \
		"fta.json score_cap: 60 -> 61" node scripts/thresholds-check.ts
	step "typescript: clean fixture passes the boundary gate"
	(cd "$repo" && pnpm metrics:deps)
	step "typescript: import cycle and layer violation are refused"
	assert_boundary_refused "$repo" no-circular cycle ''
	assert_boundary_refused "$repo" layer-violation layers '"^src/ui", "^src/lib"'
	step "typescript: without no-circular the cycle step fails"
	assert_cycle_step_needs_rule "$repo"
	assert_bad_commit_refused "$repo" src/lib/noisy.ts "$TS_BAD"
	step "typescript: any, non-null assertion and empty block are refused"
	assert_slop_rules "$repo"
	step "typescript: with a 300-line limit, a 301-line file is refused and a 300-line one commits"
	assert_file_length "$repo" file-length.json src/lib/long.ts // "export {};"
	step "typescript: a committed it.only and it.skip are refused"
	assert_bad_commit_refused "$repo" src/lib/focused.test.ts "$TS_FOCUSED" noFocusedTests
	assert_bad_commit_refused "$repo" src/lib/skipped.test.ts "$TS_SKIPPED" noSkippedTests
	step "typescript: a test with no assertion is refused, one with an assertion commits"
	assert_test_assertions "$repo" src/lib/assertions.test.ts "$TS_NO_ASSERTION" "$TS_WITH_ASSERTION" \
		"expected any number of assertion, but got none"
	step "typescript: @ts-ignore, @ts-nocheck and a bare @ts-expect-error are refused, a described one commits"
	assert_ts_directives "$repo"
	step "typescript: TODO, FIXME, XXX and HACK without an issue reference are refused, TODO(#123): and a URL commit"
	assert_todo_comments "$repo" src/lib/todo.test.ts // "$TS_TODO_TEST" 4
	step "typescript: a fake AWS key is refused by gitleaks, the file without it commits"
	assert_secret_refused "$repo"
	assert_wrong_gitleaks_refused "$repo"
	step "typescript: diff coverage refuses under-covered changed lines and a missing report, skips uncovered files"
	assert_diff_coverage "$repo" . .github/workflows/verify.yml coverage/lcov.info \
		src/lib/sign.ts "$DC_TS_SRC" src/lib/sign.test.ts "$DC_TS_TEST" src/index.ts // pnpm test
	step "typescript: the optional Claude Code hook fixes a messy file, reports a finding, and passes the gates"
	assert_claude_hook "$repo" . typescript claude-post-edit.ts src/lib/edited.ts "$TS_MESSY" "$SLOP_ANY" noExplicitAny
	step "typescript: pull request size refuses a 600-line branch, passes a small one, skips the lockfile"
	assert_pr_size "$repo" . "$repo/.github/workflows/verify.yml" docs/big.md pnpm-lock.yaml
}

test_python() {
	local repo; repo="$(new_repo python)"
	PY_VIOLATIONS_DIR="$WORK/py-violations"
	mv "$repo/violations" "$PY_VIOLATIONS_DIR"
	step "python: apply templates"; (apply_python "$repo" "$repo" demo_app)
	cd "$repo"
	git add -A
	step "python: pre-commit install"; uv run pre-commit install
	grep -q pre-commit .git/hooks/pre-commit || fail ".git/hooks/pre-commit missing"
	check_python_gates "$repo" .
	step "python: metrics_ratchet tightens pyproject.toml, then finds nothing to change"
	assert_py_ratchet "$repo"
	step "python: good commit passes, bad commit is refused"
	commit_clean "$repo"
	step "python: a lowered fail_under fails the threshold check"
	assert_thresholds_check "$repo" pyproject.toml "fail_under = 85" "fail_under = 80" \
		"pyproject.toml tool.coverage.report.fail_under: 85 -> 80" \
		uv run python scripts/check_thresholds.py
	step "python: clean fixture passes the boundary gate"
	(cd "$repo" && uv run lint-imports)
	step "python: import cycle and layer violation are refused"
	assert_py_boundary_refused "$repo" "No import cycles between sibling modules" cycle ''
	assert_py_boundary_refused "$repo" Layers layers '"ui", "lib"'
	step "python: anti-slop rules refuse bad cases and accept the clean one"
	assert_slop_refused "$repo" bare_except.py E722
	assert_slop_refused "$repo" blind_except.py BLE001
	assert_slop_refused "$repo" commented_code.py ERA001
	assert_slop_refused "$repo" assert_in_src.py S101
	assert_slop_clean_passes "$repo"
	assert_bad_commit_refused "$repo" src/demo_app/noisy.py "$PY_BAD"
	step "python: with a 300-line limit, a 301-line file is refused and a 300-line one commits"
	assert_file_length "$repo" file-length.toml src/demo_app/long.py "#"
	step "python: a skip without reason= is refused, one with reason= commits"
	assert_py_skips "$repo"
	step "python: a test with no assertion is refused, one with an assertion commits"
	assert_test_assertions "$repo" tests/test_assertions.py \
		"$(cat "$PY_VIOLATIONS_DIR/assertions/test_no_assertion.py")" \
		"$(cat "$PY_VIOLATIONS_DIR/assertions/test_with_assertion.py")" \
		"tests/test_assertions.py:4: test_greet_runs has no assertion"
	step "python: bare and unused suppressions are refused, coded ones commit"
	assert_py_suppressions "$repo"
	step "python: TODO, FIXME, XXX and HACK without an issue reference are refused, TODO(#123): and a URL commit"
	assert_todo_comments "$repo" tests/test_todo.py "#" "$PY_TODO_TEST" 2
	step "python: a fake AWS key is refused by gitleaks, the file without it commits"
	assert_secret_refused "$repo"
	assert_wrong_gitleaks_refused "$repo"
	step "python: diff coverage refuses under-covered changed lines and a missing report, skips uncovered files"
	assert_diff_coverage "$repo" . "$TPL/python/github/workflows/verify.yml" coverage.xml \
		src/demo_app/sign.py "$DC_PY_SRC" tests/test_sign.py "$DC_PY_TEST" tests/test_core.py "#" \
		uv run pytest -q
	step "python: the optional Claude Code hook fixes a messy file, reports a finding, and passes the gates"
	assert_claude_hook "$repo" . python claude_post_edit.py src/demo_app/edited.py "$PY_MESSY" "$PY_UNDEFINED" F821
	step "python: pull request size refuses a 600-line branch, passes a small one, skips the lockfile"
	assert_pr_size "$repo" . "$TPL/python/github/workflows/verify.yml" docs/big.md uv.lock
}

test_mixed() {
	local repo; repo="$(new_repo mixed)"
	step "mixed: apply templates"
	(apply_typescript "$repo")
	(apply_python "$repo" "$repo/backend" demo_api)
	(merge_mixed_config "$repo")
	cd "$repo"
	git add -A
	check_typescript_gates "$repo"
	check_python_gates "$repo" backend
	step "mixed: good commit passes, bad TS and bad Python commits are refused"
	commit_clean "$repo"
	step "mixed: each threshold check reads its own project's configs"
	assert_thresholds_check "$repo" cccc.toml "max-cognitive = 40" "max-cognitive = 41" \
		"cccc.toml max-cognitive: 40 -> 41" node scripts/thresholds-check.ts
	assert_thresholds_check "$repo/backend" file-length.toml "max-lines = 400" "max-lines = 401" \
		"file-length.toml max-lines: 400 -> 401" uv run python scripts/check_thresholds.py
	assert_bad_commit_refused "$repo" src/lib/noisy.ts "$TS_BAD"
	assert_bad_commit_refused "$repo" backend/src/demo_api/noisy.py "$PY_BAD"
	step "mixed: the python job's diff coverage step, with working-directory: backend, refuses under-covered lines and skips uncovered files"
	assert_diff_coverage "$repo" backend "$TPL/python/github/workflows/verify.yml" coverage.xml \
		src/demo_api/sign.py "$DC_PY_SRC" tests/test_sign.py "${DC_PY_TEST//demo_app/demo_api}" \
		tests/test_core.py "#" uv run pytest -q
	step "mixed: both optional Claude Code hooks share one settings.json"
	assert_claude_hook "$repo" . typescript claude-post-edit.ts src/lib/edited.ts "$TS_MESSY" "$SLOP_ANY" noExplicitAny
	assert_claude_hook "$repo" backend python claude_post_edit.py backend/src/demo_api/edited.py "$PY_MESSY" "$PY_UNDEFINED" F821
}

TARGETS=("$@")
[ ${#TARGETS[@]} -gt 0 ] || TARGETS=(typescript python mixed)
for t in "${TARGETS[@]}"; do
	case "$t" in
		typescript|python|mixed) "test_$t" ;;
		*) fail "unknown fixture: $t" ;;
	esac
done
printf '\nAll fixtures passed: %s\n' "${TARGETS[*]}"
