import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "..");

/** Run the check in a scratch repo that shares the docs and templates with this one. */
function runCheck(
	files: Record<string, string | null>,
	edits: Record<string, (text: string) => string> = {},
) {
	const dir = mkdtempSync(join(tmpdir(), "consistency-"));
	try {
		if (Object.keys(edits).length > 0) {
			cpSync(join(root, "skills"), join(dir, "skills"), { recursive: true });
		} else {
			symlinkSync(join(root, "skills"), join(dir, "skills"));
		}
		cpSync(join(root, "README.md"), join(dir, "README.md"));
		for (const [name, edit] of Object.entries(edits)) {
			writeFileSync(
				join(dir, name),
				edit(readFileSync(join(root, name), "utf8")),
			);
		}
		mkdirSync(join(dir, ".claude-plugin"));
		for (const [name, content] of Object.entries(files)) {
			if (content !== null) writeFileSync(join(dir, name), content);
		}
		return spawnSync(
			process.execPath,
			[join(root, "scripts/check-consistency.ts")],
			{ cwd: dir, encoding: "utf8" },
		);
	} finally {
		rmSync(dir, { recursive: true });
	}
}

const manifest = (version?: string) =>
	JSON.stringify(version === undefined ? {} : { version });

test("passes when the version has a changelog heading", () => {
	const result = runCheck({
		".claude-plugin/plugin.json": manifest("1.2.3"),
		"CHANGELOG.md": "# Changelog\n\n## [1.2.3] - 2026-01-02\n\n- Added.\n",
	});
	assert.equal(result.status, 0, result.stderr);
});

test("fails naming the version and CHANGELOG.md when the heading is missing", () => {
	const result = runCheck({
		".claude-plugin/plugin.json": manifest("1.2.3"),
		"CHANGELOG.md": "# Changelog\n\n## [1.2.2] - 2026-01-01\n",
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /CHANGELOG\.md.*1\.2\.3/);
});

test("fails naming plugin.json when the file is missing", () => {
	const result = runCheck({ "CHANGELOG.md": "## [1.2.3] - 2026-01-02\n" });
	assert.equal(result.status, 1);
	assert.match(result.stderr, /\.claude-plugin\/plugin\.json/);
});

test("fails naming plugin.json when it has no version field", () => {
	const result = runCheck({
		".claude-plugin/plugin.json": manifest(),
		"CHANGELOG.md": "## [1.2.3] - 2026-01-02\n",
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /\.claude-plugin\/plugin\.json.*version/);
});

const calibration = "skills/quality-gates/references/calibration.md";
const validFiles = {
	".claude-plugin/plugin.json": manifest("1.2.3"),
	"CHANGELOG.md": "## [1.2.3] - 2026-01-02\n",
};

test("fails naming the gate when a README gate has no remediation row", () => {
	const result = runCheck(validFiles, {
		[calibration]: (text) =>
			text.replace(/^\| Duplication \| (?=Typical|jscpd finds).*\n/m, ""),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /gate "Duplication" has no row/);
});

test("fails naming the gate when a README gate is added without a row", () => {
	const result = runCheck(validFiles, {
		"README.md": (text) =>
			text.replace(
				"| Git hooks |",
				"| Mutation testing | Stryker | mutmut | 0 survivors |\n| Git hooks |",
			),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /gate "Mutation testing" has no row/);
});

test("fails naming the row when it names a gate not in the README table", () => {
	const result = runCheck(validFiles, {
		[calibration]: (text) => `${text}| Telepathy | a | b | c |\n`,
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /row "Telepathy" names a gate/);
});

test("fails naming the gate and column when a remediation cell is empty", () => {
	const result = runCheck(validFiles, {
		[calibration]: (text) =>
			text.replace(/^(\| Types \| [^|]*\| [^|]*\|)[^|]*\|/m, "$1  |"),
	});
	assert.equal(result.status, 1);
	assert.match(
		result.stderr,
		/gate "Types" has an empty "Forbidden shortcut" cell/,
	);
});

test("fails naming Secrets when the gitleaks remediation row is missing", () => {
	const result = runCheck(validFiles, {
		[calibration]: (text) => text.replace(/^\| Secrets \| gitleaks .*\n/m, ""),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /gate "Secrets" has no row/);
});

for (const gate of ["Focused tests", "Skipped tests"]) {
	test(`fails naming ${gate} when its remediation row is missing`, () => {
		const result = runCheck(validFiles, {
			[calibration]: (text) =>
				text.replace(new RegExp(`^\\| ${gate} \\| Biome .*\\n`, "m"), ""),
		});
		assert.equal(result.status, 1);
		assert.match(result.stderr, new RegExp(`gate "${gate}" has no row`));
	});
}

test("fails naming Tests without assertions when its remediation row is missing", () => {
	const result = runCheck(validFiles, {
		[calibration]: (text) =>
			text.replace(/^\| Tests without assertions \| Vitest: .*\n/m, ""),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /gate "Tests without assertions" has no row/);
});

test("fails when vitest.config.ts turns requireAssertions off", () => {
	const result = runCheck(validFiles, {
		"skills/quality-gates/templates/typescript/vitest.config.ts": (text) =>
			text.replace("requireAssertions: true", "requireAssertions: false"),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /typescript\.md: documents requireAssertions/);
});

test("fails when the test-assertions hook does not run its script", () => {
	const result = runCheck(validFiles, {
		"skills/quality-gates/templates/python/.pre-commit-config.yaml": (text) =>
			text.replace("scripts/check_test_assertions.py", "scripts/other.py"),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /python\.md: documents test-assertions/);
});

const tsVerify =
	"skills/quality-gates/templates/typescript/github/workflows/verify.yml";

test("fails when the gitleaks pins differ", () => {
	const result = runCheck(validFiles, {
		"skills/quality-gates/templates/python/.pre-commit-config.yaml": (text) =>
			text.replace(/GITLEAKS_VERSION=\d+\.\d+\.\d+/, "GITLEAKS_VERSION=8.0.0"),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /gitleaks pins differ: .*8\.0\.0/);
});

test("fails when a gitleaks pin is a tag instead of an exact version", () => {
	const result = runCheck(validFiles, {
		[tsVerify]: (text) =>
			text.replace(
				/GITLEAKS_VERSION: \d+\.\d+\.\d+/,
				"GITLEAKS_VERSION: latest",
			),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /verify\.yml: no exact GITLEAKS_VERSION pin/);
});

test("fails when verify.yml downloads gitleaks without a checksum", () => {
	const result = runCheck(validFiles, {
		[tsVerify]: (text) => text.replace(/^ *GITLEAKS_SHA256: .*\n/m, ""),
	});
	assert.equal(result.status, 1);
	assert.match(
		result.stderr,
		/verify\.yml: gitleaks download has no GITLEAKS_SHA256/,
	);
});

test("fails naming Dependency audit when its remediation row is missing", () => {
	const result = runCheck(validFiles, {
		[calibration]: (text) =>
			text.replace(/^\| Dependency audit \| `pnpm audit` .*\n/m, ""),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /gate "Dependency audit" has no row/);
});

test("fails when a doc names another pip-audit version than verify.yml", () => {
	const result = runCheck(validFiles, {
		"skills/quality-gates/references/python.md": (text) =>
			text.replace(/pip-audit==\d+\.\d+\.\d+/, "pip-audit==2.0.0"),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /python\.md: pip-audit 2\.0\.0 differs/);
});

test("fails naming File length when its remediation row is missing", () => {
	const result = runCheck(validFiles, {
		[calibration]: (text) =>
			text.replace(/^\| File length \| `file-length: .*\n/m, ""),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /gate "File length" has no row/);
});

test("fails when a file-length template limit differs from the SKILL.md default", () => {
	const result = runCheck(validFiles, {
		"skills/quality-gates/templates/python/file-length.toml": (text) =>
			text.replace(/^max-lines = \d+/m, "max-lines = 900"),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /file-length\.toml max-lines: found 900/);
});

const pyproject =
	"skills/quality-gates/templates/python/pyproject-fragment.toml";
const pythonReference = "skills/quality-gates/references/python.md";

test("fails when a suppression code is dropped from the template but still documented", () => {
	const result = runCheck(validFiles, {
		[pyproject]: (text) => text.replace(/^\t"PGH004",.*\n/m, ""),
	});
	assert.equal(result.status, 1);
	assert.match(
		result.stderr,
		/python\.md: documents PGH004, which the template does not enable/,
	);
	assert.match(result.stderr, /README\.md: documents PGH004/);
});

for (const code of ["PGH003", "PGH004", "RUF100"]) {
	test(`fails when the template selects ${code} but python.md does not name it`, () => {
		const result = runCheck(validFiles, {
			[pythonReference]: (text) => text.replaceAll(code, "a rule"),
		});
		assert.equal(result.status, 1);
		assert.match(
			result.stderr,
			new RegExp(
				`python\\.md: does not document ${code}, which the template enables`,
			),
		);
	});
}

test("fails when biome.json no longer refuses @ts-ignore but the docs say it does", () => {
	const result = runCheck(validFiles, {
		"skills/quality-gates/templates/typescript/biome.json": (text) =>
			text.replace(/"noTsIgnore": \{[^}]*\},\n\s*/, ""),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /typescript\.md: documents noTsIgnore/);
});

test("fails when metrics:check no longer runs ts-directives but the docs say it does", () => {
	const result = runCheck(validFiles, {
		"skills/quality-gates/templates/typescript/package-fragment.json": (text) =>
			text.replace(" && pnpm metrics:ts-directives", ""),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /quality-gates\.md: documents ts-directives/);
});

test("fails naming Suppressions when its remediation row is missing", () => {
	const result = runCheck(validFiles, {
		[calibration]: (text) => text.replace(/^\| Suppressions \| Ruff .*\n/m, ""),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /gate "Suppressions" has no row/);
});

const pyVerify =
	"skills/quality-gates/templates/python/github/workflows/verify.yml";

test("passes with the diff coverage default in every place", () => {
	const result = runCheck(validFiles);
	assert.equal(result.status, 0, result.stderr);
});

for (const workflow of [tsVerify, pyVerify]) {
	test(`fails when ${workflow} has another diff-cover --fail-under than SKILL.md`, () => {
		const result = runCheck(validFiles, {
			[workflow]: (text) => text.replace("--fail-under=80", "--fail-under=70"),
		});
		assert.equal(result.status, 1);
		assert.ok(
			result.stderr.includes(
				`${workflow}: --fail-under=70 differs from the SKILL.md diff coverage default (80)`,
			),
			result.stderr,
		);
	});

	test(`fails when ${workflow} has no diff-cover --fail-under`, () => {
		const result = runCheck(validFiles, {
			[workflow]: (text) => text.replace(" --fail-under=80", ""),
		});
		assert.equal(result.status, 1);
		assert.ok(
			result.stderr.includes(`${workflow}: no diff-cover --fail-under=N`),
			result.stderr,
		);
	});
}

test("fails when the SKILL.md diff coverage default changes alone", () => {
	const result = runCheck(validFiles, {
		"skills/quality-gates/SKILL.md": (text) =>
			text.replace("| 80% of the changed lines", "| 75% of the changed lines"),
	});
	assert.equal(result.status, 1);
	assert.match(
		result.stderr,
		/README diff coverage default: found 80, expected 75/,
	);
	assert.match(result.stderr, /verify\.yml: --fail-under=80 differs .*\(75\)/);
});

test("fails when calibration.md names another diff coverage default", () => {
	const result = runCheck(validFiles, {
		[calibration]: (text) =>
			text.replace(
				"coverage.xml --compare-branch=origin/main --fail-under=80",
				"coverage.xml --compare-branch=origin/main --fail-under=60",
			),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /calibration\.md: --fail-under=60 differs/);
});

test("fails naming Diff coverage when its remediation row is missing", () => {
	const result = runCheck(validFiles, {
		[calibration]: (text) =>
			text.replace(/^\| Diff coverage \| The `Diff coverage` step.*\n/m, ""),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /gate "Diff coverage" has no row/);
});

test("fails when a doc names another diff-cover version than verify.yml", () => {
	const result = runCheck(validFiles, {
		"skills/quality-gates/references/typescript.md": (text) =>
			text.replace(/diff-cover==\d+\.\d+\.\d+/, "diff-cover==9.0.0"),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /typescript\.md: diff-cover 9\.0\.0 differs/);
});

const tsTodoCheck =
	"skills/quality-gates/templates/typescript/scripts/todo-check.ts";
const pyTodoCheck =
	"skills/quality-gates/templates/python/scripts/check_todos.py";

test("fails when a script checks a TODO tag the docs do not list", () => {
	const result = runCheck(validFiles, {
		[tsTodoCheck]: (text) =>
			text.replace('"XXX", "HACK"]', '"XXX", "HACK", "BUG"]'),
	});
	assert.equal(result.status, 1);
	assert.match(
		result.stderr,
		/typescript\.md: lists the TODO tags TODO, FIXME, XXX, HACK, but .*todo-check\.ts checks TODO, FIXME, XXX, HACK, BUG/,
	);
	assert.match(result.stderr, /README\.md: lists the TODO tags/);
});

test("fails when a script drops a TODO tag the docs still list", () => {
	const result = runCheck(validFiles, {
		[pyTodoCheck]: (text) => text.replace(', "HACK")', ")"),
	});
	assert.equal(result.status, 1);
	assert.match(
		result.stderr,
		/python\.md: lists the TODO tags TODO, FIXME, XXX, HACK, but .*check_todos\.py checks TODO, FIXME, XXX$/m,
	);
});

test("fails when a doc's TODO tag list differs from the scripts", () => {
	const result = runCheck(validFiles, {
		"skills/quality-gates/templates/python/quality-gates.md": (text) =>
			text.replace("`XXX` or `HACK`", "`XXX`, `HACK` or `BUG`"),
	});
	assert.equal(result.status, 1);
	assert.match(
		result.stderr,
		/python\/quality-gates\.md: lists the TODO tags TODO, FIXME, XXX, HACK, BUG/,
	);
});

test("fails when a script has no TAGS list", () => {
	const result = runCheck(validFiles, {
		[tsTodoCheck]: (text) => text.replace("const TAGS = ", "const LABELS = "),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /todo-check\.ts: no TAGS list found/);
});

test("fails naming TODO comments when its remediation row is missing", () => {
	const result = runCheck(validFiles, {
		[calibration]: (text) =>
			text.replace(/^\| TODO comments \| `todo-check: .*\n/m, ""),
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /gate "TODO comments" has no row/);
});

const pythonRef = "skills/quality-gates/references/python.md";
const typescriptRef = "skills/quality-gates/references/typescript.md";

test("fails when a doc names a mutmut version the fragment does not pin", () => {
	const result = runCheck(validFiles, {
		[pythonRef]: (text) => text.replace("mutmut==3.10.0", "mutmut==3.9.0"),
	});
	assert.equal(result.status, 1);
	assert.match(
		result.stderr,
		/python\.md: mutmut 3\.9\.0 differs from .*mutmut-fragment\.toml \(3\.10\.0\)/,
	);
});

test("fails when a doc names a Stryker version the fragment does not pin", () => {
	const result = runCheck(validFiles, {
		[typescriptRef]: (text) =>
			text.replace(
				"@stryker-mutator/vitest-runner@10.1.1",
				"@stryker-mutator/vitest-runner@10.0.0",
			),
	});
	assert.equal(result.status, 1);
	assert.match(
		result.stderr,
		/typescript\.md: @stryker-mutator\/vitest-runner@10\.0\.0 differs from .*mutation-package-fragment\.json \(10\.1\.1\)/,
	);
});

test("fails when stryker.config.json stops ignoring the agent folders", () => {
	const result = runCheck(validFiles, {
		"skills/quality-gates/templates/typescript/stryker.config.json": (text) =>
			text.replace('".agents",', ""),
	});
	assert.equal(result.status, 1);
	assert.match(
		result.stderr,
		/stryker\.config\.json ignorePatterns does not list \.agents/,
	);
});
