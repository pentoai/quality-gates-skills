/**
 * Tests for the TypeScript template's scripts/ts-directives.ts: each case runs the script in a
 * temp git repo holding the given files.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

const script = join(
	import.meta.dirname,
	"../skills/quality-gates/templates/typescript/scripts/ts-directives.ts",
);
const roots: string[] = [];

after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function run(files: Record<string, string>, git = true) {
	const root = mkdtempSync(join(tmpdir(), "ts-directives-"));
	roots.push(root);
	if (git) spawnSync("git", ["init", "-q"], { cwd: root });
	mkdirSync(join(root, "scripts"));
	copyFileSync(script, join(root, "scripts/ts-directives.ts"));
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return spawnSync(process.execPath, ["scripts/ts-directives.ts"], {
		cwd: root,
		encoding: "utf8",
	});
}

const typeError = 'const width: number = "wide";\n';

test("refuses @ts-nocheck and names path:line", () => {
	const result = run({ "src/a.ts": `// @ts-nocheck\n${typeError}` });
	assert.equal(result.status, 1);
	assert.match(result.stderr, /src\/a\.ts:1: @ts-nocheck/);
});

test("refuses a bare @ts-expect-error and names path:line", () => {
	const result = run({
		"src/a.ts": `export {};\n// @ts-expect-error\n${typeError}`,
	});
	assert.equal(result.status, 1);
	assert.match(
		result.stderr,
		/src\/a\.ts:2: @ts-expect-error has no description/,
	);
});

test("refuses separators or a block comment with no description", () => {
	const result = run({
		"src/colon.ts": `// @ts-expect-error: \n${typeError}`,
		"src/block.tsx": `/* @ts-expect-error */\n${typeError}`,
		"src/short.mts": `// @ts-expect-error ok\n${typeError}`,
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /src\/colon\.ts:1:/);
	assert.match(result.stderr, /src\/block\.tsx:1:/);
	assert.match(result.stderr, /src\/short\.mts:1:/);
	assert.match(result.stderr, /3 directive\(s\) refused/);
});

test("accepts @ts-expect-error with a description", () => {
	const result = run({
		"src/a.ts": `// @ts-expect-error the SDK types omit 'retry'\n${typeError}`,
		"src/b.ts": `/* @ts-expect-error: proves a wrong type is rejected */\n${typeError}`,
	});
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /3 file\(s\) checked/);
});

test("ignores directives in strings, agent folders, generated code and other files", () => {
	const result = run({
		"src/a.ts": 'export const tip = "// @ts-nocheck";\n',
		".claude/skill.ts": "// @ts-nocheck\n",
		".agents/skill.ts": "// @ts-expect-error\n",
		"src/_generated/api.ts": "// @ts-nocheck\n",
		"notes.md": "// @ts-nocheck\n",
	});
	assert.equal(result.status, 0, result.stderr);
});

test("exits 2 outside a git repository", () => {
	const result = run({ "src/a.ts": "// @ts-nocheck\n" }, false);
	assert.equal(result.status, 2);
	assert.match(result.stderr, /git ls-files failed/);
});
