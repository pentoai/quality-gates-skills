/**
 * Tests for the Python template's check_mutation_score.py. It runs under python3 in a temp git
 * project holding the template's mutmut fragment, with a fake `mutmut` first on PATH: `run`
 * logs its arguments and exits with a chosen code, `results` prints chosen lines.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, describe, test } from "node:test";

const templateDir = join(
	import.meta.dirname,
	"../skills/quality-gates/templates/python",
);
const FRAGMENT = readFileSync(
	join(templateDir, "mutmut-fragment.toml"),
	"utf8",
);
const MIN_SCORE = Number(/^min-score = (\d+)$/m.exec(FRAGMENT)?.[1]);
const roots: string[] = [];

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const FAKE_MUTMUT = `#!/usr/bin/env python3
import os, sys
here = os.path.dirname(os.path.abspath(__file__))
if sys.argv[1] == "run":
    with open(os.path.join(here, "run.log"), "a") as log:
        log.write(" ".join(sys.argv[2:]) + "\\n")
    sys.exit(int(os.environ.get("FAKE_RUN_EXIT", "0")))
if sys.argv[1] == "results":
    sys.stdout.write(open(os.path.join(here, "results.txt")).read())
    sys.exit(0)
sys.exit(3)
`;

type Setup = {
	/** Files to change after the base commit, path -> content. */
	change?: Record<string, string>;
	/** `mutmut results --all true` output, one `name: status` per entry. */
	results?: Record<string, string>;
	runExit?: number;
	pyproject?: string;
};

function git(cwd: string, ...args: string[]): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
	return result.stdout.trim();
}

function write(root: string, path: string, content: string): void {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), content);
}

/** A project with a base commit, the changes committed on top, and the fake mutmut. */
function project(setup: Setup): { root: string; bin: string; base: string } {
	const root = mkdtempSync(join(tmpdir(), "mutation-score-"));
	roots.push(root);
	git(root, "init", "-q");
	git(root, "config", "user.email", "test@example.com");
	git(root, "config", "user.name", "test");
	write(root, "pyproject.toml", setup.pyproject ?? FRAGMENT);
	write(root, "src/pkg/__init__.py", "");
	write(root, "src/pkg/a.py", "def f(x):\n    return x + 1\n");
	write(root, "tests/test_a.py", "def test_f():\n    pass\n");
	mkdirSync(join(root, "scripts"));
	copyFileSync(
		join(templateDir, "scripts/check_mutation_score.py"),
		join(root, "scripts/check_mutation_score.py"),
	);
	git(root, "add", "-A");
	git(root, "commit", "-qm", "base");
	const base = git(root, "rev-parse", "HEAD");
	for (const [path, content] of Object.entries(setup.change ?? {}))
		write(root, path, content);
	git(root, "add", "-A");
	git(root, "commit", "-qm", "change", "--allow-empty");

	const bin = join(root, "bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "mutmut"), FAKE_MUTMUT);
	chmodSync(join(bin, "mutmut"), 0o755);
	const lines = Object.entries(setup.results ?? {}).map(
		([name, status]) => `    ${name}: ${status}\n`,
	);
	writeFileSync(join(bin, "results.txt"), lines.join(""));
	return { root, bin, base };
}

function run(setup: Setup, args?: string[]) {
	const { root, bin, base } = project(setup);
	const result = spawnSync(
		"python3",
		["scripts/check_mutation_score.py", ...(args ?? ["--base", base])],
		{
			cwd: root,
			encoding: "utf8",
			env: {
				...process.env,
				PATH: `${bin}${delimiter}${process.env.PATH}`,
				FAKE_RUN_EXIT: String(setup.runExit ?? 0),
			},
		},
	);
	const log = join(bin, "run.log");
	const runs = existsSync(log)
		? readFileSync(log, "utf8").trim().split("\n")
		: [];
	return { ...result, runs };
}

/** `killed` killed and `survived` survived mutants of `pkg.a.f`. */
function mutants(killed: number, survived: number): Record<string, string> {
	const out: Record<string, string> = {};
	for (let i = 1; i <= killed + survived; i++)
		out[`pkg.a.x_f__mutmut_${i}`] = i <= killed ? "killed" : "survived";
	return out;
}

const changeA = { "src/pkg/a.py": "def f(x):\n    return x + 2\n" };

describe("check_mutation_score.py", () => {
	test("the template's min-score is a number", () => {
		assert.ok(Number.isFinite(MIN_SCORE), "min-score not found in fragment");
	});

	test("fails under min-score and lists each undetected mutant", () => {
		const results = {
			...mutants(1, 2),
			"pkg.a.xǁCǁm__mutmut_1": "no tests",
		};
		const result = run({ change: changeA, results });
		assert.equal(result.status, 1, result.stderr);
		assert.match(
			result.stderr,
			new RegExp(
				`mutation score 25\\.0% \\(1 of 4 detected\\), min-score ${MIN_SCORE}`,
			),
		);
		assert.match(result.stderr, /pkg\.a\.x_f__mutmut_2: survived/);
		assert.match(result.stderr, /pkg\.a\.xǁCǁm__mutmut_1: no tests/);
		assert.doesNotMatch(result.stderr, /mutmut_1: killed/);
	});

	test("runs mutmut on the changed file's mutants only, named without src.", () => {
		const result = run({
			change: changeA,
			results: { ...mutants(1, 0), "pkg.b.x_g__mutmut_1": "survived" },
		});
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(result.runs, ["pkg.a.x_* pkg.a.xǁ*"]);
		assert.match(result.stdout, /mutation score 100\.0% \(1 of 1 detected\)/);
	});

	test("a score equal to min-score passes", () => {
		const pyproject = FRAGMENT.replace(/^min-score = \d+$/m, "min-score = 50");
		const result = run({ change: changeA, results: mutants(2, 2), pyproject });
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /mutation score 50\.0%/);
	});

	test("timeouts count as detected; skipped and suspicious are left out", () => {
		const results = {
			"pkg.a.x_f__mutmut_1": "timeout",
			"pkg.a.x_f__mutmut_2": "survived",
			"pkg.a.x_f__mutmut_3": "skipped",
			"pkg.a.x_f__mutmut_4": "suspicious",
		};
		const pyproject = FRAGMENT.replace(/^min-score = \d+$/m, "min-score = 50");
		const result = run({ change: changeA, results, pyproject });
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /50\.0% \(1 of 2 detected\)/);
	});

	test("an __init__.py maps to the package's own mutants", () => {
		const result = run({
			change: { "src/pkg/__init__.py": "def h():\n    return 1\n" },
			results: { "pkg.x_h__mutmut_1": "killed" },
		});
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(result.runs, ["pkg.x_* pkg.xǁ*"]);
	});

	test("passes without running mutmut when only tests changed", () => {
		const result = run({
			change: { "tests/test_a.py": "def test_f():\n    assert True\n" },
		});
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(result.runs, []);
		assert.match(result.stdout, /No source file under src\/ changed/);
	});

	test("passes when the changed files hold no mutant (mutmut exits 1)", () => {
		const result = run({
			change: { "src/pkg/consts.py": "X = 1\n" },
			results: mutants(1, 0),
			runExit: 1,
		});
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /No mutants in the changed files/);
	});

	test("exits 2 when mutmut fails before generating mutants", () => {
		const result = run({ change: changeA, results: {}, runExit: 1 });
		assert.equal(result.status, 2);
		assert.match(
			result.stderr,
			/mutmut run exited 1 before generating mutants/,
		);
	});

	test("exits 2 when mutmut fails after generating the changed file's mutants", () => {
		const result = run({ change: changeA, results: mutants(3, 0), runExit: 1 });
		assert.equal(result.status, 2);
		assert.match(result.stderr, /mutmut run exited 1$/m);
	});

	test("exits 2 when a mutant in scope was not checked", () => {
		const results = { ...mutants(3, 0), "pkg.a.x_f__mutmut_9": "not checked" };
		const result = run({ change: changeA, results });
		assert.equal(result.status, 2);
		assert.match(result.stderr, /1 mutant\(s\) were not checked/);
	});

	test("exits 2 when min-score is missing", () => {
		const pyproject = FRAGMENT.replace(/^min-score = \d+$/m, "");
		const result = run({ change: changeA, results: mutants(1, 0), pyproject });
		assert.equal(result.status, 2);
		assert.match(result.stderr, /min-score is missing or not a number/);
		assert.deepEqual(result.runs, []);
	});

	test("exits 2 when the base ref does not exist", () => {
		const result = run({ change: changeA }, ["--base", "no-such-ref"]);
		assert.equal(result.status, 2);
		assert.match(result.stderr, /git diff against no-such-ref failed/);
	});

	test("--all runs every mutant and scores them all", () => {
		const results = { ...mutants(2, 2), "pkg.b.x_g__mutmut_1": "survived" };
		const result = run({ results }, ["--all"]);
		assert.equal(result.status, 1);
		assert.deepEqual(result.runs, [""]);
		assert.match(result.stderr, /40\.0% \(2 of 5 detected\)/);
	});
});
