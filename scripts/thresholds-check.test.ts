/**
 * Tests for the TypeScript template's thresholds-check.ts. Each test builds a temp git repo
 * whose first commit holds the template's threshold configs, edits the working tree, and runs
 * the script as a child process against that commit.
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
	"../skills/quality-gates/templates/typescript",
);
const WORKFLOW = ".github/workflows/verify.yml";
const CONFIGS = [
	"fta.json",
	"cccc.toml",
	"file-length.json",
	"pr-size.json",
	"biome.json",
	"vitest.config.ts",
	WORKFLOW,
];

/** The template a config is copied from: `github/` becomes `.github/` in the target. */
const SECOND_JOB =
	'  python:\n    runs-on: ubuntu-latest\n    steps:\n      - name: Diff coverage\n        working-directory: backend\n        run: |\n          uvx --from diff-cover==12.0.0 diff-cover coverage.xml \\\n            --compare-branch="origin/$BASE_REF" --fail-under=80\n';

/** Every template config, with a second (Python) job's diff coverage step in verify.yml. */
function twoJobs(): Record<string, string> {
	return Object.fromEntries(
		CONFIGS.map((file) => {
			const text = readFileSync(template(file), "utf8");
			return [file, file === WORKFLOW ? text + SECOND_JOB : text];
		}),
	);
}

function template(file: string): string {
	return join(templateDir, file.replace(/^\.github\//, "github/"));
}

function write(root: string, file: string, text: string): void {
	mkdirSync(dirname(join(root, file)), { recursive: true });
	writeFileSync(join(root, file), text);
}
const roots: string[] = [];

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function git(root: string, ...args: string[]): void {
	const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
}

/** A repo whose base commit holds `base` (file -> text; default: every template config). */
function repo(base?: Record<string, string>): string {
	const root = mkdtempSync(join(tmpdir(), "thresholds-check-test-"));
	roots.push(root);
	git(root, "init", "-q", "-b", "main");
	git(root, "config", "user.email", "test@example.com");
	git(root, "config", "user.name", "Test");
	mkdirSync(join(root, "scripts"));
	for (const script of ["thresholds-check.ts", "thresholds-configs.ts"])
		copyFileSync(
			join(templateDir, "scripts", script),
			join(root, "scripts", script),
		);
	const files =
		base ??
		Object.fromEntries(
			CONFIGS.map((file) => [file, readFileSync(template(file), "utf8")]),
		);
	for (const [file, text] of Object.entries(files)) write(root, file, text);
	git(root, "add", "-A");
	git(root, "commit", "-q", "-m", "base");
	return root;
}

function edit(root: string, file: string, change: (text: string) => string) {
	const path = join(root, file);
	writeFileSync(path, change(readFileSync(path, "utf8")));
}

function run(root: string, ...args: string[]) {
	return spawnSync(
		process.execPath,
		[
			"scripts/thresholds-check.ts",
			...(args.length ? args : ["--base", "main"]),
		],
		{ cwd: root, encoding: "utf8" },
	);
}

describe("loosened thresholds fail", () => {
	const cases: Array<[string, string, string, string]> = [
		[
			"fta.json",
			'"score_cap": 60',
			'"score_cap": 61',
			"fta.json score_cap: 60 -> 61",
		],
		[
			"cccc.toml",
			"max-cognitive = 40",
			"max-cognitive = 45",
			"cccc.toml max-cognitive: 40 -> 45",
		],
		[
			"cccc.toml",
			"max-cyclomatic = 40",
			"max-cyclomatic = 41  # why",
			"cccc.toml max-cyclomatic: 40 -> 41",
		],
		[
			"file-length.json",
			'"maxLines": 400',
			'"maxLines": 500',
			"file-length.json maxLines: 400 -> 500",
		],
		[
			"pr-size.json",
			'"maxLines": 500',
			'"maxLines": 501',
			"pr-size.json maxLines: 500 -> 501",
		],
		[
			"biome.json",
			'"maxAllowedComplexity": 15',
			'"maxAllowedComplexity": 20',
			"biome.json noExcessiveCognitiveComplexity.maxAllowedComplexity: 15 -> 20",
		],
		[
			"biome.json",
			'"maxLines": 120',
			'"maxLines": 200',
			"biome.json noExcessiveLinesPerFunction.maxLines: 120 -> 200",
		],
		[
			"vitest.config.ts",
			"lines: 85",
			"lines: 80",
			'vitest.config.ts thresholds."src/lib/**".lines: 85 -> 80',
		],
		[
			WORKFLOW,
			"--fail-under=80",
			"--fail-under=70",
			`${WORKFLOW} diff-cover.fail-under: 80 -> 70`,
		],
	];
	for (const [file, from, to, line] of cases) {
		test(`${line}`, () => {
			const root = repo();
			edit(root, file, (text) => text.replace(from, to));
			const result = run(root);
			assert.equal(result.status, 1, result.stderr);
			assert.equal(result.stdout.trim(), line);
			assert.match(result.stderr, /loosen-threshold label/);
		});
	}

	test("lists every loosened key at once", () => {
		const root = repo();
		edit(root, "fta.json", (text) => text.replace("60", "70"));
		edit(root, "vitest.config.ts", (text) =>
			text.replace("functions: 85", "functions: 50"),
		);
		const result = run(root);
		assert.equal(result.status, 1);
		assert.deepEqual(result.stdout.trim().split("\n"), [
			"fta.json score_cap: 60 -> 70",
			'vitest.config.ts thresholds."src/lib/**".functions: 85 -> 50',
		]);
	});
});

describe("tightened or unchanged thresholds pass", () => {
	test("an unchanged tree passes", () => {
		const result = run(repo());
		assert.equal(result.status, 0, result.stdout + result.stderr);
		assert.match(result.stdout, /no threshold is looser than on main/);
	});

	test("lower caps and higher floors pass", () => {
		const root = repo();
		edit(root, "fta.json", (text) => text.replace("60", "40"));
		edit(root, "cccc.toml", (text) =>
			text.replace("max-cognitive = 40", "max-cognitive = 12"),
		);
		edit(root, "file-length.json", (text) => text.replace("400", "300"));
		edit(root, "biome.json", (text) => text.replace("15", "10"));
		edit(root, "vitest.config.ts", (text) =>
			text.replace("lines: 85, functions: 85", "lines: 90, functions: 92"),
		);
		edit(root, WORKFLOW, (text) =>
			text.replace("--fail-under=80", "--fail-under 90"),
		);
		const result = run(root);
		assert.equal(result.status, 0, result.stdout + result.stderr);
	});

	test("a reformatted config with comments and the same values passes", () => {
		const root = repo();
		edit(
			root,
			"biome.json",
			(text) => `// formatted\n${text.replace(/\t/g, "  ")}`,
		);
		edit(root, "vitest.config.ts", (text) =>
			text.replace("lines: 85,", "// floor\n\t\t\t\t\tlines: 85,"),
		);
		const result = run(root);
		assert.equal(result.status, 0, result.stdout + result.stderr);
	});
});

describe("removed keys fail", () => {
	test("a key dropped from a config", () => {
		const root = repo();
		edit(root, "cccc.toml", (text) =>
			text.replace("max-cyclomatic = 40\n", ""),
		);
		const result = run(root);
		assert.equal(result.status, 1);
		assert.equal(
			result.stdout.trim(),
			"cccc.toml max-cyclomatic: 40 -> (removed)",
		);
	});

	test("a deleted config file", () => {
		const root = repo();
		rmSync(join(root, "file-length.json"));
		const result = run(root);
		assert.equal(result.status, 1);
		assert.equal(
			result.stdout.trim(),
			"file-length.json maxLines: 400 -> (removed)",
		);
	});

	test("each diff-cover command is its own floor (one job per language)", () => {
		const root = repo(twoJobs());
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
		const root = repo(twoJobs());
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

	test("a coverage glob renamed away", () => {
		const root = repo();
		edit(root, "vitest.config.ts", (text) =>
			text.replace('"src/lib/**"', '"src/none/**"'),
		);
		const result = run(root);
		assert.equal(result.status, 1);
		assert.match(result.stdout, /"src\/lib\/\*\*"\.lines: 85 -> \(removed\)/);
	});
});

describe("unparseable configs fail", () => {
	test("broken JSON in the working tree", () => {
		const root = repo();
		edit(root, "fta.json", (text) => text.replace("{", "{{"));
		const result = run(root);
		assert.equal(result.status, 1);
		assert.match(
			result.stderr,
			/^thresholds-check: fta\.json: unparseable \(working tree/m,
		);
	});

	test("a TOML threshold that is not a number", () => {
		const root = repo();
		edit(root, "cccc.toml", (text) =>
			text.replace("max-cognitive = 40", 'max-cognitive = "40"'),
		);
		const result = run(root);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /cccc\.toml: unparseable/);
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

	test("a coverage threshold read from a variable", () => {
		const root = repo();
		edit(root, "vitest.config.ts", (text) =>
			text.replace("lines: 85", "lines: FLOOR"),
		);
		const result = run(root);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /vitest\.config\.ts: unparseable/);
	});

	test("a config that was broken on the base", () => {
		const root = repo({ "fta.json": "{ not json" });
		writeFileSync(join(root, "fta.json"), '{"score_cap": 60}');
		const result = run(root);
		assert.equal(result.status, 1);
		assert.match(result.stderr, /fta\.json: unparseable \(main:/);
	});
});

describe("first adoption and the base ref", () => {
	test("a config missing on the base passes with a notice", () => {
		const root = repo({ "README.md": "x\n" });
		for (const file of CONFIGS)
			write(root, file, readFileSync(template(file), "utf8"));
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /fta\.json is not on main; first adoption/);
		assert.match(
			result.stdout,
			/vitest\.config\.ts is not on main; first adoption/,
		);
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
		edit(root, "fta.json", (text) => text.replace("60", "70"));
		edit(root, "cccc.toml", (text) =>
			text.replace("max-cyclomatic = 40\n", ""),
		);
		const result = run(root, "--base", "main", "--allow-loosen");
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /^::warning::fta\.json score_cap: 60 -> 70$/m);
		assert.match(
			result.stdout,
			/^::warning::cccc\.toml max-cyclomatic: 40 -> \(removed\)$/m,
		);
	});

	test("still fails on an unparseable config", () => {
		const root = repo();
		edit(root, "fta.json", () => "{");
		const result = run(root, "--base", "main", "--allow-loosen");
		assert.equal(result.status, 1);
	});
});
