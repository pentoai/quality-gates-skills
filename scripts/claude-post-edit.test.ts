/**
 * Tests for both templates' optional Claude Code hooks, scripts/claude-post-edit.ts
 * (TypeScript) and scripts/claude_post_edit.py (Python). Each case runs the command from the
 * template's settings fragment, as Claude Code would, in a temp project, with a sample
 * `PostToolUse` payload on stdin. Biome comes from this repo's node_modules. The Python cases
 * that lint need `uv` and `ruff` on PATH and are skipped, with the reason logged, without them.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, describe, test } from "node:test";

const repo = join(import.meta.dirname, "..");
const templates = join(repo, "skills/quality-gates/templates");
const temps: string[] = [];

after(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	temps.push(dir);
	return dir;
}

/** The full path of a command on PATH; undefined when it is not installed. */
function which(tool: string): string | undefined {
	return (process.env.PATH ?? "")
		.split(delimiter)
		.map((dir) => join(dir, tool))
		.find((path) => existsSync(path));
}

/** A PATH that holds only the named tools, so any other one is missing. */
function pathWith(...tools: string[]): string {
	const dir = tempDir("hook-path-");
	for (const tool of tools) {
		const path = which(tool);
		assert.ok(path, `${tool} is not installed`);
		symlinkSync(path, join(dir, tool));
	}
	return dir;
}

type Hook = {
	script: string;
	config: Record<string, string>;
	file: string;
	clean: string;
	/** Badly formatted, and nothing else: the hook rewrites it to `clean`. */
	messy: string;
	/** Has a finding with no safe fix, named by `rule`. */
	failing: string;
	rule: RegExp;
};

const hooks: Record<"typescript" | "python", Hook> = {
	typescript: {
		script: "scripts/claude-post-edit.ts",
		config: {
			"biome.json": JSON.stringify({
				files: { includes: ["**", "!dist"] },
				linter: { rules: { suspicious: { noExplicitAny: "error" } } },
			}),
		},
		file: "src/a.ts",
		clean: "export const total = 1;\n",
		messy: "export const total   =  1",
		failing: "export const parse = (text: any) => text;\n",
		rule: /noExplicitAny/,
	},
	python: {
		script: "scripts/claude_post_edit.py",
		config: {
			"pyproject.toml":
				'[project]\nname = "demo"\nversion = "0"\n\n[tool.ruff]\nextend-exclude = ["dist"]\n',
		},
		file: "src/a.py",
		clean: "total = 1\n",
		messy: "total   =  1",
		failing: "total = missing_name\n",
		rule: /F821/,
	},
};

/** A project with the hook installed and `files` written. */
function project(lang: keyof typeof hooks, files: Record<string, string>) {
	const { script, config } = hooks[lang];
	const root = tempDir("claude-post-edit-");
	for (const [path, text] of Object.entries({ ...config, ...files })) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	mkdirSync(join(root, "scripts"), { recursive: true });
	copyFileSync(join(templates, lang, script), join(root, script));
	return root;
}

function withBiome(root: string): string {
	symlinkSync(join(repo, "node_modules"), join(root, "node_modules"));
	return root;
}

/** Run the fragment's command for an edit of `file`, from a folder that is not the project. */
function run(
	lang: keyof typeof hooks,
	root: string,
	file: string,
	env: Record<string, string> = {},
	stdin = JSON.stringify({
		session_id: "abc123",
		cwd: root,
		hook_event_name: "PostToolUse",
		tool_name: "Edit",
		tool_input: { file_path: join(root, file), old_string: "", new_string: "" },
		tool_response: { filePath: join(root, file) },
	}),
) {
	const fragment = JSON.parse(
		readFileSync(
			join(templates, lang, "claude/settings-fragment.json"),
			"utf8",
		),
	);
	const command: string = fragment.hooks.PostToolUse[0].hooks[0].command;
	return spawnSync("/bin/sh", ["-c", command], {
		cwd: tmpdir(),
		encoding: "utf8",
		env: { ...process.env, CLAUDE_PROJECT_DIR: root, ...env },
		input: stdin,
	});
}

const read = (root: string, file: string) =>
	readFileSync(join(root, file), "utf8");

const needs = (...tools: string[]) => {
	const missing = tools.filter((tool) => !which(tool));
	return missing.length > 0 ? `${missing.join(", ")} not installed` : false;
};

for (const lang of ["typescript", "python"] as const) {
	const hook = hooks[lang];
	const linter =
		lang === "typescript" ? {} : { skip: needs("python3", "uv", "ruff") };
	const script = lang === "typescript" ? {} : { skip: needs("python3") };
	const install = lang === "typescript" ? withBiome : (root: string) => root;

	describe(lang, () => {
		test("a clean file exits 0 and says nothing", linter, () => {
			const root = install(project(lang, { [hook.file]: hook.clean }));
			const result = run(lang, root, hook.file);
			assert.equal(result.status, 0, result.stderr);
			assert.equal(result.stderr, "");
			assert.equal(read(root, hook.file), hook.clean);
		});

		test("a badly formatted file is fixed and exits 0", linter, () => {
			const root = install(project(lang, { [hook.file]: hook.messy }));
			const result = run(lang, root, hook.file);
			assert.equal(result.status, 0, result.stderr);
			assert.equal(read(root, hook.file), hook.clean);
		});

		test("a failing file exits 2 with the finding on stderr", linter, () => {
			const root = install(project(lang, { [hook.file]: hook.failing }));
			const result = run(lang, root, hook.file);
			assert.equal(result.status, 2, result.stderr);
			assert.match(result.stderr, hook.rule);
			assert.ok(result.stderr.includes(hook.file), result.stderr);
		});

		test("a file the linter config ignores exits 0 untouched", linter, () => {
			const file = hook.file.replace("src/", "dist/");
			const root = install(project(lang, { [file]: hook.messy }));
			const result = run(lang, root, file);
			assert.equal(result.status, 0, result.stderr);
			assert.equal(read(root, file), hook.messy);
		});

		test("a non-source file exits 0 untouched", script, () => {
			const root = install(project(lang, { "notes.md": "#  Notes" }));
			const result = run(lang, root, "notes.md");
			assert.equal(result.status, 0, result.stderr);
			assert.equal(result.stderr, "");
			assert.equal(read(root, "notes.md"), "#  Notes");
		});

		test("a deleted path exits 0", script, () => {
			const result = run(lang, install(project(lang, {})), hook.file);
			assert.equal(result.status, 0, result.stderr);
			assert.equal(result.stderr, "");
		});

		test("a file outside the project exits 0 untouched", script, () => {
			const root = install(project(lang, {}));
			const other = project(lang, { [hook.file]: hook.messy });
			const payload = { tool_input: { file_path: join(other, hook.file) } };
			const result = run(lang, root, "", {}, JSON.stringify(payload));
			assert.equal(result.status, 0, result.stderr);
			assert.equal(read(other, hook.file), hook.messy);
		});

		test("an unreadable payload exits 1, which does not block", script, () => {
			const result = run(lang, project(lang, {}), "", {}, "not json");
			assert.equal(result.status, 1, result.stderr);
			assert.match(result.stderr, /cannot read the hook payload/);
		});
	});
}

test("typescript: every extension the hook covers is formatted", () => {
	const files = {
		"src/a.ts": "export const a  = 1",
		"src/b.tsx": "export const b  = 1",
		"src/c.js": "export const c  = 1",
		"src/d.jsx": "export const d  = 1",
		"src/e.json": '{"e":  1}',
		"src/f.css": "a{color:red}",
	};
	const root = withBiome(project("typescript", files));
	for (const [file, messy] of Object.entries(files)) {
		const result = run("typescript", root, file);
		assert.equal(result.status, 0, result.stderr);
		assert.notEqual(read(root, file), messy, file);
	}
});

test("typescript: a missing biome exits 0 and is named in one line", () => {
	const { file, failing } = hooks.typescript;
	const result = run(
		"typescript",
		project("typescript", { [file]: failing }),
		file,
	);
	assert.equal(result.status, 0, result.stderr);
	assert.equal(
		result.stderr,
		"claude-post-edit: biome is not installed; skipped\n",
	);
});

for (const [missing, present] of [
	["uv", ["python3"]],
	["ruff", ["python3", "uv"]],
] as const) {
	test(`python: a missing ${missing} exits 0 and is named in one line`, {
		skip: needs(...present),
	}, () => {
		const { file, failing } = hooks.python;
		const root = project("python", { [file]: failing });
		const result = run("python", root, file, { PATH: pathWith(...present) });
		assert.equal(result.status, 0, result.stderr);
		assert.equal(
			result.stderr,
			`claude-post-edit: ${missing} is not installed; skipped\n`,
		);
	});
}

test("python: an unused import is reported, not deleted before its first use", {
	skip: needs("python3", "uv", "ruff"),
}, () => {
	const file = "src/a.py";
	const root = project("python", { [file]: "import os\n" });
	const result = run("python", root, file);
	assert.equal(result.status, 2, result.stderr);
	assert.match(result.stderr, /F401/);
	assert.equal(read(root, file), "import os\n");
});
