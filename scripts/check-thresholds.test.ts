/**
 * Tests for the Python template's check_thresholds.py. It runs under python3 as a child
 * process in a temp git repo whose first commit holds the template's pyproject fragment,
 * file-length.toml and pr-size.toml; each test edits the working tree and checks against that
 * commit.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, test } from "node:test";

const templateDir = join(
	import.meta.dirname,
	"../skills/quality-gates/templates/python",
);
const WORKFLOW = ".github/workflows/verify.yml";
const TEMPLATE: Record<string, string> = {
	[WORKFLOW]: readFileSync(
		join(templateDir, "github/workflows/verify.yml"),
		"utf8",
	),
	"pyproject.toml": readFileSync(
		join(templateDir, "pyproject-fragment.toml"),
		"utf8",
	),
	"file-length.toml": readFileSync(
		join(templateDir, "file-length.toml"),
		"utf8",
	),
	"pr-size.toml": readFileSync(join(templateDir, "pr-size.toml"), "utf8"),
};
const SECOND_JOB =
	'  python:\n    runs-on: ubuntu-latest\n    steps:\n      - name: Diff coverage\n        working-directory: backend\n        run: |\n          uvx --from diff-cover==12.0.0 diff-cover coverage.xml \\\n            --compare-branch="origin/$BASE_REF" --fail-under=80\n';
const TWO_JOBS = {
	...TEMPLATE,
	[WORKFLOW]: (TEMPLATE[WORKFLOW] ?? "") + SECOND_JOB,
};
const roots: string[] = [];

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function git(root: string, ...args: string[]): void {
	const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
}

/** A repo whose base commit holds `base` (file -> text; default: both template configs). */
function repo(base: Record<string, string> = TEMPLATE): string {
	const root = mkdtempSync(join(tmpdir(), "check-thresholds-test-"));
	roots.push(root);
	git(root, "init", "-q", "-b", "main");
	git(root, "config", "user.email", "test@example.com");
	git(root, "config", "user.name", "Test");
	mkdirSync(join(root, "scripts"));
	copyFileSync(
		join(templateDir, "scripts/check_thresholds.py"),
		join(root, "scripts/check_thresholds.py"),
	);
	for (const [file, text] of Object.entries(base)) write(root, file, text);
	git(root, "add", "-A");
	git(root, "commit", "-q", "-m", "base");
	return root;
}

function write(root: string, file: string, text: string): void {
	mkdirSync(dirname(join(root, file)), { recursive: true });
	writeFileSync(join(root, file), text);
}

function edit(root: string, file: string, change: (text: string) => string) {
	const path = join(root, file);
	writeFileSync(path, change(readFileSync(path, "utf8")));
}

function run(root: string, ...args: string[]) {
	return spawnSync(
		"python3",
		[
			"scripts/check_thresholds.py",
			...(args.length ? args : ["--base", "main"]),
		],
		{ cwd: root, encoding: "utf8" },
	);
}

describe("loosened thresholds fail", () => {
	const cases: Array<[string, string, string, string]> = [
		[
			"pyproject.toml",
			"max-complexity-allowed = 15",
			"max-complexity-allowed = 16",
			"pyproject.toml tool.complexipy.max-complexity-allowed: 15 -> 16",
		],
		[
			"pyproject.toml",
			"max-complexity = 15",
			"max-complexity = 30",
			"pyproject.toml tool.ruff.lint.mccabe.max-complexity: 15 -> 30",
		],
		[
			"pyproject.toml",
			"fail_under = 85",
			"fail_under = 84.5",
			"pyproject.toml tool.coverage.report.fail_under: 85 -> 84.5",
		],
		[
			"pyproject.toml",
			"min_confidence = 60",
			"min_confidence = 80",
			"pyproject.toml tool.vulture.min_confidence: 60 -> 80",
		],
		[
			"file-length.toml",
			"max-lines = 400",
			"max-lines = 401",
			"file-length.toml max-lines: 400 -> 401",
		],
		[
			"pr-size.toml",
			"max-lines = 500",
			"max-lines = 1000",
			"pr-size.toml max-lines: 500 -> 1000",
		],
		[
			WORKFLOW,
			"--fail-under=80",
			"--fail-under=79.5",
			`${WORKFLOW} diff-cover.fail-under: 80 -> 79.5`,
		],
	];
	for (const [file, from, to, line] of cases) {
		test(line, () => {
			const root = repo();
			edit(root, file, (text) => text.replace(from, to));
			const result = run(root);
			assert.equal(result.status, 1, result.stderr);
			assert.equal(result.stdout.trim(), line);
			assert.match(result.stderr, /loosen-threshold label/);
		});
	}
});

describe("tightened or unchanged thresholds pass", () => {
	test("an unchanged tree passes", () => {
		const result = run(repo());
		assert.equal(result.status, 0, result.stdout + result.stderr);
		assert.match(result.stdout, /no threshold is looser than on main/);
	});

	test("lower caps and higher floors pass", () => {
		const root = repo();
		edit(root, "pyproject.toml", (text) =>
			text
				.replace("max-complexity-allowed = 15", "max-complexity-allowed = 9")
				.replace("max-complexity = 15", "max-complexity = 10")
				.replace("fail_under = 85", "fail_under = 91")
				.replace("min_confidence = 60", "min_confidence = 50"),
		);
		edit(root, "file-length.toml", (text) =>
			text.replace("max-lines = 400", "max-lines = 287  # target 250"),
		);
		edit(root, WORKFLOW, (text) =>
			text.replace("--fail-under=80", "--fail-under 95"),
		);
		const result = run(root);
		assert.equal(result.status, 0, result.stdout + result.stderr);
	});
});

describe("removed keys fail", () => {
	test("a key dropped from a table", () => {
		const root = repo();
		edit(root, "pyproject.toml", (text) =>
			text.replace("fail_under = 85\n", ""),
		);
		const result = run(root);
		assert.equal(result.status, 1);
		assert.equal(
			result.stdout.trim(),
			"pyproject.toml tool.coverage.report.fail_under: 85 -> (removed)",
		);
	});

	test("each diff-cover command is its own floor (one job per language)", () => {
		const root = repo(TWO_JOBS);
		edit(root, WORKFLOW, (text) =>
			text.replace(/--fail-under=80(?![\s\S]*--fail-under)/, "--fail-under=70"),
		);
		const result = run(root);
		assert.equal(result.status, 1);
		assert.equal(
			result.stdout.trim(),
			`${WORKFLOW} diff-cover#2.fail-under: 80 -> 70`,
		);
	});

	test("the second job's diff coverage step dropped", () => {
		const root = repo(TWO_JOBS);
		edit(root, WORKFLOW, (text) =>
			text.slice(0, text.indexOf("  python:\n    runs-on")),
		);
		const result = run(root);
		assert.equal(result.status, 1);
		assert.equal(
			result.stdout.trim(),
			`${WORKFLOW} diff-cover#2.fail-under: 80 -> (removed)`,
		);
	});

	test("the diff coverage step dropped from verify.yml", () => {
		const root = repo();
		edit(root, WORKFLOW, (text) =>
			text.replace(/^ *uvx --from diff-cover.*\n/m, ""),
		);
		const result = run(root);
		assert.equal(result.status, 1);
		assert.equal(
			result.stdout.trim(),
			`${WORKFLOW} diff-cover.fail-under: 80 -> (removed)`,
		);
	});

	test("a deleted config file", () => {
		const root = repo();
		rmSync(join(root, "file-length.toml"));
		const result = run(root);
		assert.equal(result.status, 1);
		assert.equal(
			result.stdout.trim(),
			"file-length.toml max-lines: 400 -> (removed)",
		);
	});
});

describe("unparseable configs fail", () => {
	test("broken TOML in the working tree", () => {
		const root = repo();
		edit(root, "pyproject.toml", (text) => `${text}\n[tool.broken\n`);
		const result = run(root);
		assert.equal(result.status, 1);
		assert.match(
			result.stderr,
			/^check_thresholds: pyproject\.toml: unparseable \(working tree/m,
		);
	});

	test("a threshold that is not a number", () => {
		const root = repo();
		edit(root, "file-length.toml", (text) =>
			text.replace("max-lines = 400", 'max-lines = "400"'),
		);
		const result = run(root);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /file-length\.toml: unparseable/);
	});

	test("a diff-cover floor read from a variable", () => {
		const root = repo();
		edit(root, WORKFLOW, (text) =>
			text.replace("--fail-under=80", '--fail-under="$FLOOR"'),
		);
		const result = run(root);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /verify\.yml: unparseable \(working tree/);
	});

	test("a config that was broken on the base", () => {
		const root = repo({ "file-length.toml": "max-lines = = 400\n" });
		writeFileSync(join(root, "file-length.toml"), "max-lines = 400\n");
		const result = run(root);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /file-length\.toml: unparseable \(main:/);
	});
});

describe("first adoption and the base ref", () => {
	test("a config missing on the base passes with a notice", () => {
		const root = repo({ "README.md": "x\n" });
		for (const [file, text] of Object.entries(TEMPLATE))
			write(root, file, text);
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.match(
			result.stdout,
			/pyproject\.toml is not on main; first adoption/,
		);
		assert.match(
			result.stdout,
			/file-length\.toml is not on main; first adoption/,
		);
	});

	test("a key added after the base passes", () => {
		const root = repo({ "pyproject.toml": "[tool.ruff]\n" });
		writeFileSync(
			join(root, "pyproject.toml"),
			TEMPLATE["pyproject.toml"] ?? "",
		);
		const result = run(root);
		assert.equal(result.status, 0, result.stdout + result.stderr);
	});

	test("a base ref that cannot be read fails", () => {
		const result = run(repo(), "--base", "origin/nope");
		assert.equal(result.status, 1);
		assert.match(result.stderr, /base ref origin\/nope cannot be read/);
	});

	test("no base ref fails", () => {
		const result = run(repo(), "--allow-loosen");
		assert.equal(result.status, 1);
		assert.match(result.stderr, /no base ref/);
	});
});

describe("--allow-loosen (the loosen-threshold label)", () => {
	test("passes and warns once per loosened key", () => {
		const root = repo();
		edit(root, "pyproject.toml", (text) =>
			text.replace("fail_under = 85", "fail_under = 70"),
		);
		edit(root, "file-length.toml", (text) =>
			text.replace("max-lines = 400", "max-lines = 600"),
		);
		const result = run(root, "--base", "main", "--allow-loosen");
		assert.equal(result.status, 0, result.stderr);
		assert.match(
			result.stdout,
			/^::warning::pyproject\.toml tool\.coverage\.report\.fail_under: 85 -> 70$/m,
		);
		assert.match(
			result.stdout,
			/^::warning::file-length\.toml max-lines: 400 -> 600$/m,
		);
	});

	test("still fails on an unparseable config", () => {
		const root = repo();
		edit(root, "file-length.toml", () => "max-lines =\n");
		const result = run(root, "--base", "main", "--allow-loosen");
		assert.equal(result.status, 1);
	});
});
