/**
 * Tests for both templates' tracked-comment gates, scripts/todo-check.ts (TypeScript) and
 * scripts/check_todos.py (Python): each case runs the script in a temp git repo holding the
 * given files.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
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
	script: string;
	command: string[];
	ext: string;
	comment: string;
};

const gates: Gate[] = [
	{
		name: "typescript",
		script: "typescript/scripts/todo-check.ts",
		command: [process.execPath, "scripts/todo-check.ts"],
		ext: "ts",
		comment: "//",
	},
	{
		name: "python",
		script: "python/scripts/check_todos.py",
		command: ["python3", "-I", "scripts/check_todos.py"],
		ext: "py",
		comment: "#",
	},
];

function run(
	gate: Gate,
	files: Record<string, string>,
	git = true,
	links: Record<string, string> = {},
) {
	const root = mkdtempSync(join(tmpdir(), "todo-check-"));
	roots.push(root);
	if (git) spawnSync("git", ["init", "-q"], { cwd: root });
	const script = join(root, "scripts", gate.script.split("/").at(-1) ?? "");
	mkdirSync(dirname(script));
	copyFileSync(join(templates, gate.script), script);
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	for (const [path, target] of Object.entries(links)) {
		symlinkSync(target, join(root, path));
	}
	const [bin = "", ...args] = gate.command;
	const result = spawnSync(bin, args, { cwd: root, encoding: "utf8" });
	return { ...result, output: result.stdout + result.stderr };
}

for (const gate of gates) {
	const { ext, comment: c } = gate;
	describe(gate.name, () => {
		for (const tag of ["TODO", "FIXME", "XXX", "HACK"]) {
			test(`refuses a ${tag} comment without a reference and names path:line`, () => {
				const result = run(gate, {
					[`src/a.${ext}`]: `x = 1\n${c} ${tag}: handle errors\n`,
				});
				assert.equal(result.status, 1, result.output);
				assert.match(
					result.output,
					new RegExp(`src/a\\.${ext}:2: ${c} ${tag}: handle errors`),
				);
			});
		}

		test("refuses a trailing comment and checks test files", () => {
			const result = run(gate, {
				[`tests/test_a.${ext}`]: `x = 1 ${c} TODO later\n`,
				[`src/a.test.${ext}`]: `${c} FIXME flaky\n`,
			});
			assert.equal(result.status, 1, result.output);
			assert.match(result.output, new RegExp(`tests/test_a\\.${ext}:1:`));
			assert.match(result.output, new RegExp(`src/a\\.test\\.${ext}:1:`));
		});

		test("accepts TODO(#123):, a #number anywhere on the line and a same-line URL", () => {
			const result = run(gate, {
				[`src/a.${ext}`]: [
					`${c} TODO(#123): retry on timeout`,
					`${c} FIXME: drop once #45 ships`,
					`${c} HACK see https://github.com/org/repo/issues/9`,
					`${c} XXX http://tracker.example/T-7`,
					"",
				].join("\n"),
			});
			assert.equal(result.status, 0, result.output);
		});

		test("ignores a tag in a string, lowercase todo and a longer word", () => {
			const result = run(gate, {
				[`src/a.${ext}`]: `x = "TODO: in a string, FIXME too"\n${c} todo, TODOS, HACKER\n`,
			});
			assert.equal(result.status, 0, result.output);
		});

		test("a reference on the next line does not count", () => {
			const result = run(gate, {
				[`src/a.${ext}`]: `${c} TODO: retry\n${c} #123\n`,
			});
			assert.equal(result.status, 1, result.output);
			assert.match(result.output, new RegExp(`src/a\\.${ext}:1:`));
		});

		test("skips agent folders, generated folders and build output", () => {
			const bad = `${c} TODO: untracked\n`;
			const result = run(gate, {
				[`.claude/skills/a.${ext}`]: bad,
				[`.agents/a.${ext}`]: bad,
				[`src/_generated/a.${ext}`]: bad,
				[`src/generated/a.${ext}`]: bad,
				[`build/a.${ext}`]: bad,
				[`dist/a.${ext}`]: bad,
			});
			assert.equal(result.status, 0, result.output);
		});

		test("skips git-ignored files", () => {
			const result = run(gate, {
				".gitignore": "ignored/\n",
				[`ignored/a.${ext}`]: `${c} TODO: untracked\n`,
			});
			assert.equal(result.status, 0, result.output);
		});

		test("prints offences and the fix on stderr, the clean summary on stdout", () => {
			const bad = run(gate, { [`src/a.${ext}`]: `${c} TODO: x\n` });
			assert.equal(bad.status, 1, bad.output);
			assert.match(bad.stderr, new RegExp(`src/a\\.${ext}:1: `));
			assert.match(bad.stderr, /Do the work now/);
			assert.equal(bad.stdout, "");
			const good = run(gate, { [`src/a.${ext}`]: `${c} TODO(#1): x\n` });
			assert.equal(good.status, 0, good.output);
			assert.match(good.stdout, /file\(s\) checked/);
			assert.equal(good.stderr, "");
		});

		test("exits 2 outside a git repository", () => {
			const result = run(gate, { [`src/a.${ext}`]: "x = 1\n" }, false);
			assert.equal(result.status, 2, result.output);
			assert.match(result.output, /git ls-files failed/);
		});
	});
}

describe("typescript comments", () => {
	const gate = gates[0] as Gate;

	test("refuses each line of a block comment on its own line number", () => {
		const result = run(gate, {
			"src/a.ts":
				"/**\n * Parses input.\n * TODO: support streams\n */\nexport {};\n",
		});
		assert.equal(result.status, 1, result.output);
		assert.match(result.output, /src\/a\.ts:3: \* TODO: support streams/);
	});

	test("counts lines after a multi-line template literal", () => {
		const result = run(gate, {
			"src/a.tsx": "const s = `a\nTODO in text\nb`;\n// HACK real\n",
		});
		assert.equal(result.status, 1, result.output);
		assert.match(result.output, /src\/a\.tsx:4: \/\/ HACK real/);
		assert.doesNotMatch(result.output, /TODO in text/);
	});

	test("a comment marker inside a literal is checked, so a literal never hides a comment", () => {
		const result = run(gate, {
			"src/a.ts": [
				'const s = "see // TODO inside a string";',
				"const t = `a",
				"  // FIXME inside a template",
				"  /* HACK opens a block",
				"  XXX still in the block */ code after it",
				"`;",
				"",
			].join("\n"),
		});
		assert.equal(result.status, 1, result.output);
		assert.match(result.output, /src\/a\.ts:1: \/\/ TODO inside a string/);
		assert.match(result.output, /src\/a\.ts:3: \/\/ FIXME inside a template/);
		assert.match(result.output, /src\/a\.ts:4: \/\* HACK opens a block/);
		assert.match(result.output, /src\/a\.ts:5: XXX still in the block/);
	});

	test("a backtick in a regex literal does not hide a later TODO", () => {
		const result = run(gate, {
			"src/a.ts": [
				"export const fence = /`{3}/;",
				"export const quote = /[\"']/g.test(x);",
				"// TODO: after the regexes",
				"export const done = `x`;",
				"",
			].join("\n"),
		});
		assert.equal(result.status, 1, result.output);
		assert.match(result.output, /src\/a\.ts:3: \/\/ TODO: after the regexes/);
	});

	test("a backtick in JSX text does not hide a later TODO", () => {
		const result = run(gate, {
			"src/a.tsx": [
				"export const Help = () => (",
				"\t<p>",
				"\t\tWrap code in a ` to format it.",
				"\t\t{/* TODO: link the style guide */}",
				"\t\t{/*",
				"\t\t * FIXME: second note",
				"\t\t */}",
				"\t</p>",
				");",
				"// HACK: after the component",
				"export const t = `x`;",
				"",
			].join("\n"),
		});
		assert.equal(result.status, 1, result.output);
		assert.match(result.output, /src\/a\.tsx:4: .*TODO: link the style guide/);
		assert.match(result.output, /src\/a\.tsx:6: .*FIXME: second note/);
		assert.match(result.output, /src\/a\.tsx:10: .*HACK: after the component/);
	});

	test("a division is not read as a regex that hides a comment", () => {
		const result = run(gate, {
			"src/a.ts": [
				"const half = total / 2; // TODO: round",
				"const ratio = (a + b) / c / d; // FIXME: zero",
				"const back = items[0] / 3; /* HACK */",
				"",
			].join("\n"),
		});
		assert.equal(result.status, 1, result.output);
		assert.match(result.output, /src\/a\.ts:1: \/\/ TODO: round/);
		assert.match(result.output, /src\/a\.ts:2: \/\/ FIXME: zero/);
		assert.match(result.output, /src\/a\.ts:3: \/\* HACK \*\//);
	});

	test("a regex after return or a comma is read as a regex", () => {
		const result = run(gate, {
			"src/a.ts": [
				"function f(s) {",
				"\treturn /\\/\\//.test(s); // TODO: windows paths",
				"}",
				'g(1, /"/); // XXX: quotes',
				"",
			].join("\n"),
		});
		assert.equal(result.status, 1, result.output);
		assert.match(result.output, /src\/a\.ts:2: \/\/ TODO: windows paths/);
		assert.match(result.output, /src\/a\.ts:4: \/\/ XXX: quotes/);
	});

	test("a URL in a string does not hide a comment, and an apostrophe does not open a string", () => {
		const result = run(gate, {
			"src/a.js":
				'const u = "https://a.b//c"; // TODO fix\n// don\'t\n// XXX: x\n',
		});
		assert.equal(result.status, 1, result.output);
		assert.match(result.output, /src\/a\.js:1: \/\/ TODO fix/);
		assert.match(result.output, /src\/a\.js:3: \/\/ XXX: x/);
	});

	test("a path git lists that is not a file is skipped, the rest still checked", () => {
		const result = run(
			gate,
			{ "src/b.ts": "// TODO: x\n", "real/a.ts": "" },
			true,
			{ "src/link.ts": "../real" },
		);
		assert.equal(result.status, 1, result.output);
		assert.match(result.stderr, /src\/b\.ts:1:/);
	});

	test("skips declarations and .generated. files", () => {
		const result = run(gate, {
			"src/a.d.ts": "// TODO: x\n",
			"src/api.generated.ts": "// TODO: x\n",
		});
		assert.equal(result.status, 0, result.output);
	});

	test("its own template scans clean", () => {
		const result = run(gate, {});
		assert.equal(result.status, 0, result.output);
		assert.match(result.output, /1 file\(s\) checked/);
	});
});

describe("python comments", () => {
	const gate = gates[1] as Gate;

	test("ignores a tag in a docstring", () => {
		const result = run(gate, {
			"src/a.py":
				'"""TODO: in a docstring."""\n\ndef f() -> None:\n    """FIXME."""\n',
		});
		assert.equal(result.status, 0, result.output);
	});

	test("skips protobuf stubs and migrations", () => {
		const result = run(gate, {
			"src/a_pb2.py": "# TODO: x\n",
			"src/a_pb2_grpc.py": "# TODO: x\n",
			"app/migrations/0001.py": "# TODO: x\n",
		});
		assert.equal(result.status, 0, result.output);
	});

	test("a file that cannot be tokenized is warned about and does not block the others", () => {
		const result = run(gate, {
			"src/a.py": 'x = """unterminated\n',
			"src/b.py": "# TODO: in a good file\n",
		});
		assert.equal(result.status, 1, result.output);
		assert.match(
			result.stderr,
			/src\/a\.py: cannot be tokenized .*checked line by line/,
		);
		assert.match(result.stderr, /src\/b\.py:1: # TODO: in a good file/);
	});

	test("a file that cannot be tokenized is still checked line by line", () => {
		const broken = run(gate, {
			"src/a.py": "def f(:\n    pass  # FIXME: broken\n",
		});
		assert.equal(broken.status, 1, broken.output);
		assert.match(broken.stderr, /src\/a\.py:2: # FIXME: broken/);
		const clean = run(gate, { "src/a.py": "def f(:\n    pass  # see #12\n" });
		assert.equal(clean.status, 0, clean.output);
		assert.match(clean.stderr, /cannot be tokenized/);
	});

	test("a file that is not UTF-8 is still checked", () => {
		const result = run(gate, { "src/a.py": "x = '\xff'  # TODO: bytes\n" });
		assert.equal(result.status, 1, result.output);
		assert.match(result.stderr, /src\/a\.py:1: # TODO: bytes/);
	});

	test("its own template scans clean", () => {
		const result = run(gate, {});
		assert.equal(result.status, 0, result.output);
		assert.match(result.output, /1 file\(s\) checked/);
	});
});
