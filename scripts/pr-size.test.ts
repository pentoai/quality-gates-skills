/**
 * Tests for both templates' pull request size gates: scripts/pr-size.ts (TypeScript) and
 * scripts/check_pr_size.py (Python). Each runs in a temp git repo whose base commit holds the
 * template config with the limit set to 100; the pull request is the commits after it.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	cpSync,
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
	limit: [RegExp, string];
	command: string[];
	source: string;
	lockfile: string;
	generated: string;
};

const gates: Gate[] = [
	{
		name: "typescript",
		config: "pr-size.json",
		limit: [/"maxLines": \d+/, '"maxLines": 100'],
		command: [process.execPath, "scripts/pr-size.ts"],
		source: "src/lib/feature.ts",
		lockfile: "pnpm-lock.yaml",
		generated: "src/_generated/api.ts",
	},
	{
		name: "python",
		config: "pr-size.toml",
		limit: [/^max-lines = \d+/m, "max-lines = 100"],
		command: ["python3", "scripts/check_pr_size.py"],
		source: "src/pkg/feature.py",
		lockfile: "uv.lock",
		generated: "src/pkg/migrations/0001_initial.py",
	},
];

function git(root: string, ...args: string[]): string {
	const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
	return result.stdout;
}

function write(root: string, path: string, lines: number): void {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	const text = Array.from({ length: lines }, (_, n) => `x = ${n}\n`).join("");
	writeFileSync(join(root, path), text);
}

function commit(root: string, message: string): void {
	git(root, "add", "-A");
	git(root, "commit", "-q", "-m", message);
}

/** A repo whose `base` branch has the scripts, the config (unless `withConfig` is false) and `files`. */
function repo(
	gate: Gate,
	files: Record<string, number> = {},
	withConfig = true,
): string {
	const root = mkdtempSync(join(tmpdir(), `pr-size-${gate.name}-`));
	roots.push(root);
	git(root, "init", "-q", "-b", "base");
	git(root, "config", "user.email", "test@example.com");
	git(root, "config", "user.name", "Test");
	cpSync(join(templates, gate.name, "scripts"), join(root, "scripts"), {
		recursive: true,
	});
	if (withConfig) {
		const config = readFileSync(
			join(templates, gate.name, gate.config),
			"utf8",
		);
		writeFileSync(join(root, gate.config), config.replace(...gate.limit));
	}
	for (const [path, lines] of Object.entries(files)) write(root, path, lines);
	commit(root, "Base");
	git(root, "checkout", "-q", "-b", "change");
	return root;
}

function run(gate: Gate, root: string, ...args: string[]) {
	const [bin = "", ...rest] = gate.command;
	const result = spawnSync(bin, [...rest, "--base", "base", ...args], {
		cwd: root,
		encoding: "utf8",
	});
	return {
		status: result.status,
		out: `${result.stdout}${result.stderr}`,
	};
}

for (const gate of gates) {
	describe(`${gate.name} pr-size`, () => {
		test("the template's limit is a whole number the test can replace", () => {
			const config = readFileSync(
				join(templates, gate.name, gate.config),
				"utf8",
			);
			assert.match(config, gate.limit[0]);
		});

		test("a small diff passes and prints its size", () => {
			const root = repo(gate);
			write(root, gate.source, 40);
			commit(root, "Small change");
			const { status, out } = run(gate, root);
			assert.equal(status, 0, out);
			assert.match(out, /pr-size: 40 changed lines in 1 file\(s\)/);
		});

		test("a diff exactly at the limit passes", () => {
			const root = repo(gate);
			write(root, gate.source, 100);
			commit(root, "Change at the limit");
			assert.equal(run(gate, root).status, 0);
		});

		test("an oversized diff fails, names the largest files and says to split it", () => {
			const root = repo(gate);
			write(root, gate.source, 80);
			write(root, "docs/notes.md", 21);
			commit(root, "Oversized change");
			const { status, out } = run(gate, root);
			assert.equal(status, 1, out);
			assert.match(
				out,
				/pr-size: 101 changed lines in 2 file\(s\), over the limit of 100\. Largest:/,
			);
			assert.match(out, new RegExp(`^ {2}${gate.source}: 80 lines$`, "m"));
			assert.match(out, /^ {2}docs\/notes\.md: 21 lines$/m);
			assert.match(out, /Split the change into smaller pull requests/);
		});

		test("deleted lines count as well as added ones", () => {
			const root = repo(gate, { [gate.source]: 60 });
			write(root, gate.source, 0);
			write(root, "src/other.txt", 50);
			commit(root, "Delete and add");
			const { status, out } = run(gate, root);
			assert.equal(status, 1, out);
			assert.match(out, /110 changed lines/);
		});

		test("the diff spans every commit since the base, not just the last one", () => {
			const root = repo(gate);
			write(root, gate.source, 60);
			commit(root, "First half");
			write(root, "src/second.txt", 60);
			commit(root, "Second half");
			assert.equal(run(gate, root).status, 1);
		});

		test("lockfiles in any folder are excluded", () => {
			const root = repo(gate);
			write(root, gate.lockfile, 5000);
			write(root, `packages/app/${gate.lockfile}`, 5000);
			write(root, gate.source, 10);
			commit(root, "Lockfile churn");
			const { status, out } = run(gate, root);
			assert.equal(status, 0, out);
			assert.match(out, /10 changed lines in 1 file\(s\) \(2 excluded\)/);
		});

		test("a path matching an exclude glob is excluded", () => {
			const root = repo(gate);
			write(root, gate.generated, 5000);
			write(root, gate.source, 10);
			commit(root, "Regenerate");
			const { status, out } = run(gate, root);
			assert.equal(status, 0, out);
			assert.match(out, /\(1 excluded\)/);
		});

		test("a pure rename counts nothing", () => {
			const root = repo(gate, { [gate.source]: 300 });
			mkdirSync(join(root, "src/moved"));
			git(root, "mv", gate.source, "src/moved/feature.txt");
			commit(root, "Move");
			const { status, out } = run(gate, root);
			assert.equal(status, 0, out);
			assert.match(out, /pr-size: 0 changed lines/);
		});

		test("--allow-large (the large-pr label) passes with a warning", () => {
			const root = repo(gate);
			write(root, gate.source, 500);
			commit(root, "Large change");
			const { status, out } = run(gate, root, "--allow-large");
			assert.equal(status, 0, out);
			assert.match(
				out,
				/^::warning::pr-size: 500 changed lines in 1 file\(s\), over the limit of 100/m,
			);
		});

		test("a config absent on the base passes with a notice (first adoption)", () => {
			const root = repo(gate, {}, false);
			write(root, gate.source, 5000);
			commit(root, "Adopt the gates");
			const { status, out } = run(gate, root);
			assert.equal(status, 0, out);
			assert.match(out, /is not on base; first adoption/);
		});

		test("an unreadable base ref exits 2", () => {
			const root = repo(gate);
			const [bin = "", ...rest] = gate.command;
			const result = spawnSync(bin, [...rest, "--base", "missing"], {
				cwd: root,
				encoding: "utf8",
			});
			assert.equal(result.status, 2);
			assert.match(result.stderr, /base ref missing cannot be read/);
		});

		test("an unparseable config exits 2", () => {
			const root = repo(gate);
			writeFileSync(join(root, gate.config), "{ not valid");
			commit(root, "Break the config");
			const { status, out } = run(gate, root);
			assert.equal(status, 2, out);
			assert.match(
				out,
				new RegExp(`pr-size: ${gate.config.replace(".", "\\.")}`),
			);
		});
	});
}
