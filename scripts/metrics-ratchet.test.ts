/**
 * Tests for the shipped metrics-ratchet script. It runs as a child process in a temp git
 * project holding the four configs, a coverage summary, fake `fta` and `cccc` binaries, and the
 * real `file-length.ts` measuring one source file.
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
import { join } from "node:path";
import { after, describe, test } from "node:test";

const templateDir = join(
	import.meta.dirname,
	"../skills/quality-gates/templates/typescript",
);
const roots: string[] = [];

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

type Measured = {
	fta?: number;
	cognitive?: number;
	cyclomatic?: number;
	longestFile?: number;
	lines?: number;
	functions?: number;
};

const FTA = '{\n\t"score_cap": 60\n}\n';
const CCCC = "max-cognitive = 40  # target 20\nmax-cyclomatic = 30\n";
const FILE_LENGTH =
	'{\n\t"maxLines": 400,\n\t"include": ["src/**"],\n\t"exclude": []\n}\n';
const VITEST = `export default {
	test: {
		coverage: {
			thresholds: {
				"src/lib/**": { lines: 85, functions: 80 },
			},
		},
	},
};
`;
const configs: Record<string, string> = {
	"fta.json": FTA,
	"cccc.toml": CCCC,
	"file-length.json": FILE_LENGTH,
	"vitest.config.ts": VITEST,
};
const files = Object.keys(configs);

function fake(root: string, tool: string, stdout: string): void {
	const bin = join(root, "node_modules/.bin", tool);
	writeFileSync(`${bin}.out`, stdout);
	writeFileSync(bin, `#!/bin/sh\ncat "${bin}.out"\n`);
	chmodSync(bin, 0o755);
}

/** A project whose measured values default to the config values (nothing improved). */
function project(
	measured: Measured = {},
	overrides: Record<string, string> = {},
) {
	const root = mkdtempSync(join(tmpdir(), "ratchet-test-"));
	roots.push(root);
	mkdirSync(join(root, "scripts"));
	mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
	mkdirSync(join(root, "coverage"));
	for (const script of ["metrics-ratchet.ts", "file-length.ts", "globs.ts"]) {
		copyFileSync(
			join(templateDir, "scripts", script),
			join(root, "scripts", script),
		);
	}
	spawnSync("git", ["init", "-q"], { cwd: root });
	mkdirSync(join(root, "src"));
	const { longestFile = 400 } = measured;
	writeFileSync(join(root, "src/long.ts"), "x;\n".repeat(longestFile));
	writeFileSync(join(root, "src/short.ts"), "x;\n");
	for (const [name, text] of Object.entries({ ...configs, ...overrides })) {
		writeFileSync(join(root, name), text);
	}
	const { fta = 60, cognitive = 40, cyclomatic = 30 } = measured;
	fake(root, "fta", JSON.stringify([{ file_name: "a.ts", fta_score: fta }]));
	fake(
		root,
		"cccc",
		JSON.stringify({
			files: [],
			summary: {
				cognitive: { max: cognitive },
				cyclomatic: { max: cyclomatic },
			},
		}),
	);
	const { lines = 85.9, functions = 80 } = measured;
	writeFileSync(
		join(root, "coverage/coverage-summary.json"),
		JSON.stringify({
			total: { lines: { pct: lines }, functions: { pct: functions } },
		}),
	);
	return root;
}

function run(root: string) {
	return spawnSync(process.execPath, ["scripts/metrics-ratchet.ts"], {
		cwd: root,
		encoding: "utf8",
	});
}

function snapshot(root: string): string[] {
	return files.map((name) => readFileSync(join(root, name), "utf8"));
}

describe("tightening", () => {
	test("fta.json: lowers score_cap to the highest score rounded up", () => {
		const root = project({ fta: 41.25 });
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /^fta\.json: score_cap 60 -> 42$/m);
		assert.equal(
			readFileSync(join(root, "fta.json"), "utf8"),
			FTA.replace("60", "42"),
		);
	});

	test("fta.json: an integer score is written as is", () => {
		const root = project({ fta: 41 });
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /^fta\.json: score_cap 60 -> 41$/m);
		assert.equal(
			readFileSync(join(root, "fta.json"), "utf8"),
			FTA.replace("60", "41"),
		);
	});

	test("cccc.toml: lowers both maxima and keeps the comment", () => {
		const root = project({ cognitive: 12, cyclomatic: 9 });
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /^cccc\.toml: max-cognitive 40 -> 12$/m);
		assert.match(result.stdout, /^cccc\.toml: max-cyclomatic 30 -> 9$/m);
		assert.equal(
			readFileSync(join(root, "cccc.toml"), "utf8"),
			"max-cognitive = 12  # target 20\nmax-cyclomatic = 9\n",
		);
	});

	test("file-length.json: lowers maxLines when the longest file shrinks", () => {
		const root = project({ longestFile: 312 });
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /^file-length\.json: maxLines 400 -> 312$/m);
		assert.equal(
			readFileSync(join(root, "file-length.json"), "utf8"),
			FILE_LENGTH.replace("400", "312"),
		);
	});

	test("vitest.config.ts: raises floors, rounding coverage down", () => {
		const root = project({ lines: 91.9, functions: 87.2 });
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /^vitest\.config\.ts: lines 85 -> 91$/m);
		assert.match(result.stdout, /^vitest\.config\.ts: functions 80 -> 87$/m);
		assert.equal(
			readFileSync(join(root, "vitest.config.ts"), "utf8"),
			VITEST.replace("lines: 85", "lines: 91").replace(
				"functions: 80",
				"functions: 87",
			),
		);
	});
});

describe("never loosens", () => {
	test("fta.json: a worse score leaves it untouched", () => {
		const root = project({ fta: 75 });
		const before = snapshot(root);
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(snapshot(root), before);
		assert.match(result.stdout, /nothing changed/);
	});

	test("fta.json: a cap tighter than the rounded score is kept", () => {
		const root = project(
			{ fta: 41.25 },
			{ "fta.json": FTA.replace("60", "41") },
		);
		const before = snapshot(root);
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(snapshot(root), before);
		assert.match(result.stdout, /nothing changed/);
	});

	test("cccc.toml: a worse maximum leaves it untouched", () => {
		const root = project({ cognitive: 55, cyclomatic: 44 });
		const before = snapshot(root);
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(snapshot(root), before);
		assert.match(result.stdout, /nothing changed/);
	});

	test("file-length.json: a longer file never raises maxLines", () => {
		const root = project({ longestFile: 450 });
		const before = snapshot(root);
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(snapshot(root), before);
		assert.match(result.stdout, /nothing changed/);
	});

	test("vitest.config.ts: lower coverage leaves it untouched", () => {
		const root = project({ lines: 60, functions: 79.9 });
		const before = snapshot(root);
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(snapshot(root), before);
		assert.match(result.stdout, /nothing changed/);
	});

	test("an equal value is left alone", () => {
		const root = project();
		const before = snapshot(root);
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(snapshot(root), before);
		assert.match(result.stdout, /nothing changed/);
	});

	test("a mix tightens only the improved threshold", () => {
		const root = project({ fta: 30, cognitive: 99 });
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout.trim().split("\n").length, 1);
		assert.equal(readFileSync(join(root, "cccc.toml"), "utf8"), CCCC);
	});
});

describe("missing keys", () => {
	test("warn on stderr naming the file and key, and exit 0", () => {
		const root = project(
			{ fta: 10, cognitive: 5, lines: 99 },
			{
				"fta.json": "{}\n",
				"cccc.toml": "\n",
				"vitest.config.ts": "export {};\n",
			},
		);
		const before = snapshot(root);
		const result = run(root);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stderr, /fta\.json: no score_cap/);
		assert.match(result.stderr, /cccc\.toml: no max-cognitive/);
		assert.match(result.stderr, /vitest\.config\.ts: no coverage thresholds/);
		assert.deepEqual(snapshot(root), before);
	});
});

describe("failures write nothing", () => {
	const improved = { fta: 10, cognitive: 5, longestFile: 50, lines: 99 };

	function expectFailure(root: string, name: string) {
		const before = snapshot(root);
		const result = run(root);
		assert.equal(result.status, 2, result.stdout);
		assert.match(result.stderr, new RegExp(name.replace(/\./g, "\\.")));
		assert.deepEqual(snapshot(root), before);
	}

	test("missing coverage summary", () => {
		const root = project(improved);
		rmSync(join(root, "coverage/coverage-summary.json"));
		expectFailure(root, "coverage/coverage-summary.json");
	});

	test("missing cccc binary", () => {
		const root = project(improved);
		rmSync(join(root, "node_modules/.bin/cccc"));
		expectFailure(root, "node_modules/.bin/cccc");
	});

	test("unparseable file-length.json", () => {
		const root = project(improved, { "file-length.json": "{ nope" });
		expectFailure(root, "file-length.json");
	});

	test("unparseable fta.json", () => {
		expectFailure(project(improved, { "fta.json": "{ nope" }), "fta.json");
	});

	test("unparseable cccc.toml", () => {
		const root = project(improved, { "cccc.toml": 'max-cognitive = "high"\n' });
		expectFailure(root, "cccc.toml");
	});

	test("several coverage thresholds in vitest.config.ts", () => {
		const root = project(improved, {
			"vitest.config.ts":
				"thresholds: { a: { lines: 1 }, b: { lines: 2, functions: 3 } }",
		});
		expectFailure(root, "vitest.config.ts");
	});

	test("perFile coverage thresholds in vitest.config.ts", () => {
		const root = project(improved, {
			"vitest.config.ts": "thresholds: { perFile: true, lines: 1 }",
		});
		expectFailure(root, "vitest.config.ts");
	});

	test("unparseable vitest.config.ts", () => {
		const root = project(improved, {
			"vitest.config.ts": "thresholds: { lines: eighty }",
		});
		expectFailure(root, "vitest.config.ts");
	});
});
