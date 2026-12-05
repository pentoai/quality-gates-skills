/**
 * Tests for the Python template's metrics_ratchet.py. It runs under python3 as a child process
 * in a temp project holding the template's pyproject fragment, with fake `complexipy` and
 * `coverage` executables first on PATH.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, describe, test } from "node:test";

const templateDir = join(
	import.meta.dirname,
	"../skills/quality-gates/templates/python",
);
const PYPROJECT = readFileSync(
	join(templateDir, "pyproject-fragment.toml"),
	"utf8",
);
const roots: string[] = [];

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** Tool stdout; a number becomes a report with that value, a string is printed as is. */
type Measured = { complexity?: number | string; coverage?: number | string };

function fake(root: string, tool: string, stdout: string): void {
	const bin = join(root, "bin", tool);
	writeFileSync(`${bin}.out`, stdout);
	writeFileSync(bin, `#!/bin/sh\ncat "${bin}.out"\n`);
	chmodSync(bin, 0o755);
}

function complexipyReport(max: number): string {
	return JSON.stringify([
		{ complexity: 2, function_name: "a", path: "src/p/a.py" },
		{ complexity: max, function_name: "b", path: "src/p/b.py" },
	]);
}

/** A project whose measured values default to the template's thresholds (nothing improved). */
function project(measured: Measured = {}, pyproject = PYPROJECT): string {
	const root = mkdtempSync(join(tmpdir(), "py-ratchet-test-"));
	roots.push(root);
	mkdirSync(join(root, "scripts"));
	mkdirSync(join(root, "bin"));
	copyFileSync(
		join(templateDir, "scripts/metrics_ratchet.py"),
		join(root, "scripts/metrics_ratchet.py"),
	);
	writeFileSync(join(root, "pyproject.toml"), pyproject);
	const { complexity = 15, coverage = 85.4 } = measured;
	fake(
		root,
		"complexipy",
		typeof complexity === "number" ? complexipyReport(complexity) : complexity,
	);
	fake(
		root,
		"coverage",
		typeof coverage === "number"
			? JSON.stringify({ totals: { percent_covered: coverage } })
			: coverage,
	);
	return root;
}

function run(root: string) {
	return spawnSync("python3", ["scripts/metrics_ratchet.py"], {
		cwd: root,
		encoding: "utf8",
		env: {
			...process.env,
			PATH: `${join(root, "bin")}${delimiter}${process.env.PATH}`,
		},
	});
}

function pyproject(root: string): string {
	return readFileSync(join(root, "pyproject.toml"), "utf8");
}

describe("tightening", () => {
	test("lowers max-complexity-allowed to the measured max", () => {
		const root = project({ complexity: 9 });
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.match(
			result.stdout,
			/^pyproject\.toml: max-complexity-allowed 15 -> 9$/m,
		);
		assert.equal(
			pyproject(root),
			PYPROJECT.replace(
				"max-complexity-allowed = 15",
				"max-complexity-allowed = 9",
			),
		);
	});

	test("raises fail_under to the measured coverage rounded down", () => {
		const root = project({ coverage: 91.8 });
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /^pyproject\.toml: fail_under 85 -> 91$/m);
		assert.equal(
			pyproject(root),
			PYPROJECT.replace("fail_under = 85", "fail_under = 91"),
		);
	});

	test("keeps comments and CRLF line endings around a rewritten value", () => {
		const text =
			"[tool.complexipy]\r\nmax-complexity-allowed = 30  # target 15\r\n\r\n" +
			"[tool.coverage.report]\r\nfail_under = 60  # target 85\r\n";
		const root = project({ complexity: 22, coverage: 70.2 }, text);
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(
			pyproject(root),
			text
				.replace("allowed = 30", "allowed = 22")
				.replace("fail_under = 60", "fail_under = 70"),
		);
	});
});

describe("never loosens", () => {
	test("leaves a complexity limit below the measured max unchanged", () => {
		const root = project({ complexity: 21 });
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /nothing changed/);
		assert.equal(pyproject(root), PYPROJECT);
	});

	test("leaves a coverage floor above the measured coverage unchanged", () => {
		const root = project({ coverage: 72.5 });
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /nothing changed/);
		assert.equal(pyproject(root), PYPROJECT);
	});

	test("leaves values equal to the measured ones byte-for-byte unchanged", () => {
		// 85.9 rounds down to 85, the configured floor; written as 85.0 so a rewrite shows.
		const text = PYPROJECT.replace(
			"fail_under = 85",
			"fail_under = 85.0",
		).replace("max-complexity-allowed = 15", "max-complexity-allowed = 15.0");
		const root = project({ complexity: 15, coverage: 85.9 }, text);
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /nothing changed/);
		assert.equal(pyproject(root), text);
	});
});

describe("failures change nothing", () => {
	test("a missing complexipy report names the max complexity and exits 2", () => {
		const root = project({ complexity: "", coverage: 95 });
		const result = run(root);
		assert.equal(result.status, 2);
		assert.match(
			result.stderr,
			/measured max complexity \(complexipy report\): missing or not JSON/,
		);
		assert.equal(pyproject(root), PYPROJECT);
	});

	test("missing coverage data names the coverage and exits 2", () => {
		const root = project({ complexity: 5, coverage: "No data to report.\n" });
		const result = run(root);
		assert.equal(result.status, 2);
		assert.match(result.stderr, /measured coverage \(coverage report\)/);
		assert.match(result.stderr, /No data to report/);
		assert.equal(pyproject(root), PYPROJECT);
	});

	test("a report with no function complexities exits 2", () => {
		const root = project({ complexity: "[]", coverage: 95 });
		const result = run(root);
		assert.equal(result.status, 2);
		assert.match(result.stderr, /has no function complexities/);
		assert.equal(pyproject(root), PYPROJECT);
	});

	test("a coverage report without totals.percent_covered exits 2", () => {
		const root = project({ complexity: 5, coverage: '{"totals": {}}' });
		const result = run(root);
		assert.equal(result.status, 2);
		assert.match(result.stderr, /has no totals\.percent_covered/);
		assert.equal(pyproject(root), PYPROJECT);
	});

	test("an unparseable pyproject.toml exits 2", () => {
		const text = `${PYPROJECT}\n[broken\n`;
		const root = project({ complexity: 5, coverage: 95 }, text);
		const result = run(root);
		assert.equal(result.status, 2);
		assert.match(result.stderr, /pyproject\.toml: cannot be read as TOML/);
		assert.equal(pyproject(root), text);
	});
});
