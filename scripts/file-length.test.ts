/**
 * Tests for both templates' file-length gates: scripts/file-length.ts (TypeScript) and
 * scripts/check_file_length.py (Python). Each runs in a temp git repo with its template config,
 * the limit set to 300.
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

const templates = join(
	import.meta.dirname,
	"../skills/quality-gates/templates",
);
const roots: string[] = [];

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

type Gate = {
	name: string;
	config: string;
	script: string;
	limit: [RegExp, string];
	command: string[];
	source: string;
	test: string;
	generated: string;
};

const gates: Gate[] = [
	{
		name: "typescript",
		config: "file-length.json",
		script: "scripts/file-length.ts",
		limit: [/"maxLines": \d+/, '"maxLines": 300'],
		command: [process.execPath, "scripts/file-length.ts"],
		source: "src/lib/big.ts",
		test: "src/lib/big.test.ts",
		generated: "src/_generated/api.ts",
	},
	{
		name: "python",
		config: "file-length.toml",
		script: "scripts/check_file_length.py",
		limit: [/^max-lines = \d+/m, "max-lines = 300"],
		command: ["python3", "scripts/check_file_length.py"],
		source: "src/pkg/big.py",
		test: "tests/test_big.py",
		generated: "src/pkg/migrations/0001_initial.py",
	},
];

function write(root: string, path: string, lines: number): void {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), "x = 1\n".repeat(lines));
}

function repo(gate: Gate, files: Record<string, number>): string {
	const root = mkdtempSync(join(tmpdir(), `file-length-${gate.name}-`));
	roots.push(root);
	spawnSync("git", ["init", "-q"], { cwd: root });
	mkdirSync(join(root, "scripts"));
	copyFileSync(
		join(templates, gate.name, gate.script),
		join(root, gate.script),
	);
	const config = readFileSync(join(templates, gate.name, gate.config), "utf8");
	writeFileSync(join(root, gate.config), config.replace(...gate.limit));
	for (const [path, lines] of Object.entries(files)) write(root, path, lines);
	return root;
}

function run(gate: Gate, root: string, ...args: string[]) {
	const [bin = "", ...rest] = gate.command;
	return spawnSync(bin, [...rest, ...args], { cwd: root, encoding: "utf8" });
}

for (const gate of gates) {
	describe(`${gate.name} file-length gate`, () => {
		test("a file exactly at the limit passes", () => {
			const result = run(gate, repo(gate, { [gate.source]: 300 }));
			assert.equal(result.status, 0, result.stdout + result.stderr);
			assert.match(result.stdout, /limit 300 lines/);
		});

		test("a file one line over fails, naming the path, its count and the limit", () => {
			const root = repo(gate, { [gate.source]: 301, "src/ok.txt": 900 });
			const result = run(gate, root);
			const output = result.stdout + result.stderr;
			assert.equal(result.status, 1, output);
			assert.match(output, /1 file\(s\) over the limit of 300 lines/);
			assert.ok(
				output.includes(`${gate.source}: 301 lines (limit 300)`),
				output,
			);
			assert.match(output, /never raise/i);
		});

		test("test files and generated files are excluded by default", () => {
			const root = repo(gate, { [gate.test]: 900, [gate.generated]: 900 });
			const result = run(gate, root);
			assert.equal(result.status, 0, result.stdout + result.stderr);
		});

		test("a file git ignores is not checked", () => {
			const root = repo(gate, { [gate.source]: 900 });
			writeFileSync(join(root, ".gitignore"), `${gate.source}\n`);
			const result = run(gate, root);
			assert.equal(result.status, 0, result.stdout + result.stderr);
		});

		test("--json lists every checked file with its count and exits 0", () => {
			const root = repo(gate, { [gate.source]: 301 });
			const result = run(gate, root, "--json");
			assert.equal(result.status, 0, result.stderr);
			const report = JSON.parse(result.stdout);
			assert.deepEqual(report.files[0], { path: gate.source, lines: 301 });
		});

		test("an unreadable config exits 2 and names it", () => {
			const root = repo(gate, {});
			writeFileSync(join(root, gate.config), "{ nope");
			const result = run(gate, root);
			assert.equal(result.status, 2);
			assert.ok(result.stderr.includes(gate.config), result.stderr);
		});
	});
}
