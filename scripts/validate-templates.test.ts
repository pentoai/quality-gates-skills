import assert from "node:assert/strict";
import {
	cpSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
	auditProblems,
	claudeHookProblems,
	diffCoverProblems,
	mutationProblems,
	newDepsProblems,
	prSizeProblems,
	thresholdProblems,
} from "./validate-templates.ts";

const templates = resolve(
	import.meta.dirname,
	"../skills/quality-gates/templates",
);
const tsWorkflow = "typescript/github/workflows/verify.yml";
const pyWorkflow = "python/github/workflows/verify.yml";

/** Run the audit check on a copy of the templates with `edits` applied. */
function check(
	edits: Record<string, (text: string) => string>,
	problemsIn: (templates: string) => string[] = auditProblems,
): string[] {
	const dir = mkdtempSync(join(tmpdir(), "validate-templates-"));
	try {
		cpSync(templates, dir, { recursive: true });
		for (const [file, edit] of Object.entries(edits)) {
			const path = join(dir, file);
			writeFileSync(path, edit(readFileSync(path, "utf8")));
		}
		return problemsIn(dir).map((problem) => problem.replace(dir, "<t>"));
	} finally {
		rmSync(dir, { recursive: true });
	}
}

/** Drop the step named "Dependency audit" and the comment lines just above it. */
function dropAuditStep(workflow: string): string {
	return workflow.replace(
		/(?:^ {6}#.*\n)*^ {6}- name: Dependency audit\n(?:^ {8,}.*\n)+/m,
		"",
	);
}

test("passes on the shipped templates", () => {
	assert.deepEqual(auditProblems(templates), []);
});

test("fails when the TypeScript verify.yml has no audit step", () => {
	const problems = check({ [tsWorkflow]: dropAuditStep });
	assert.equal(problems.length, 1);
	assert.match(
		problems[0] ?? "",
		/typescript\/.*verify\.yml: no dependency audit step/,
	);
});

test("fails when the Python verify.yml has no audit step", () => {
	const problems = check({ [pyWorkflow]: dropAuditStep });
	assert.equal(problems.length, 1);
	assert.match(
		problems[0] ?? "",
		/python\/.*verify\.yml: no dependency audit step/,
	);
});

test("a comment that mentions the command is not an audit step", () => {
	const problems = check({
		[tsWorkflow]: (text) =>
			`# pnpm audit --prod --audit-level=high\n${dropAuditStep(text)}`,
	});
	assert.equal(problems.length, 1);
});

test("fails when a husky hook runs the audit", () => {
	const problems = check({
		"typescript/husky/pre-push": (text) =>
			`${text}pnpm audit --prod --audit-level=high\n`,
	});
	assert.deepEqual(problems.length, 1);
	assert.match(problems[0] ?? "", /husky\/pre-push: runs a dependency audit/);
});

test("fails when a pre-commit hook runs the audit", () => {
	const problems = check({
		"python/.pre-commit-config.yaml": (text) =>
			`${text}      - id: pip-audit\n        name: pip-audit\n        entry: uvx pip-audit\n        language: system\n        pass_filenames: false\n`,
	});
	assert.equal(problems.length, 1);
	assert.match(
		problems[0] ?? "",
		/\.pre-commit-config\.yaml: runs a dependency audit/,
	);
});

/** Drop the step named "Thresholds not loosened" and the comment lines just above it. */
function dropThresholdStep(workflow: string): string {
	return workflow.replace(
		/(?:^ {6}#.*\n)*^ {6}- name: Thresholds not loosened\n(?:^ {8,}.*\n)+/m,
		"",
	);
}

test("the shipped verify.yml files run the threshold check", () => {
	assert.deepEqual(thresholdProblems(templates), []);
});

for (const [lang, workflow] of [
	["typescript", tsWorkflow],
	["python", pyWorkflow],
]) {
	test(`fails when the ${lang} verify.yml has no threshold check`, () => {
		const problems = check(
			{ [workflow]: dropThresholdStep },
			thresholdProblems,
		);
		assert.equal(problems.length, 1);
		assert.match(
			problems[0] ?? "",
			new RegExp(`${lang}/.*verify\\.yml: no threshold check step`),
		);
	});

	test(`fails when the ${lang} verify.yml is not rerun on label changes`, () => {
		const problems = check(
			{ [workflow]: (text) => text.replace(/, labeled, unlabeled/, "") },
			thresholdProblems,
		);
		assert.equal(problems.length, 1);
		assert.match(problems[0] ?? "", /types miss labeled, unlabeled/);
	});
}

/** Drop the step named "Diff coverage" and the comment lines just above it. */
function dropDiffCoverStep(workflow: string): string {
	return workflow.replace(
		/(?:^ {6}#.*\n)*^ {6}- name: Diff coverage\n(?:^ {8,}.*\n)+/m,
		"",
	);
}

test("diff coverage: passes on the shipped templates", () => {
	assert.deepEqual(diffCoverProblems(templates), []);
});

for (const [lang, workflow] of [
	["TypeScript", tsWorkflow],
	["Python", pyWorkflow],
] as const) {
	test(`diff coverage: fails when the ${lang} verify.yml has no diff coverage step`, () => {
		const problems = check(
			{ [workflow]: dropDiffCoverStep },
			diffCoverProblems,
		);
		assert.equal(problems.length, 1, problems.join("\n"));
		assert.match(problems[0] ?? "", /verify\.yml: no diff coverage step/);
	});

	test(`diff coverage: fails when the ${lang} step also runs on push`, () => {
		const problems = check(
			{
				[workflow]: (text) =>
					text.replace(/(- name: Diff coverage\n) {8}if: .*\n/, "$1"),
			},
			diffCoverProblems,
		);
		assert.deepEqual(problems, [
			`<t>/${workflow}: the diff coverage step must run on pull_request only`,
		]);
	});

	test(`diff coverage: fails when the ${lang} diff-cover is not pinned`, () => {
		const problems = check(
			{
				[workflow]: (text) =>
					text.replace(/--from diff-cover==[\d.]+ /, "--from diff-cover "),
			},
			diffCoverProblems,
		);
		assert.equal(problems.length, 1);
		assert.match(problems[0] ?? "", /no diff coverage step/);
	});
}

test("diff coverage: fails when the step runs before the tests", () => {
	const problems = check(
		{
			[pyWorkflow]: (text) => {
				const step =
					/(?:^ {6}#.*\n)*^ {6}- name: Diff coverage\n(?:^ {8,}.*\n)+/m.exec(
						text,
					)?.[0];
				assert.ok(step);
				return dropDiffCoverStep(text).replace(
					"      - name: pre-commit\n",
					`${step}\n      - name: pre-commit\n`,
				);
			},
		},
		diffCoverProblems,
	);
	assert.deepEqual(problems, [
		`<t>/${pyWorkflow}: the diff coverage step must come after the tests that write coverage.xml`,
	]);
});

test("diff coverage: fails without a message for a missing report", () => {
	const problems = check(
		{
			[tsWorkflow]: (text) =>
				text.replace(
					/^ +if \[ ! -f coverage\/lcov\.info \]; then\n.*\n.*\n.*fi\n/m,
					"",
				),
		},
		diffCoverProblems,
	);
	assert.deepEqual(problems, [
		`<t>/${tsWorkflow}: the diff coverage step does not fail with a message when coverage/lcov.info is missing`,
	]);
});

test("diff coverage: the TypeScript workflow needs a SHA-pinned setup-uv", () => {
	const problems = check(
		{
			[tsWorkflow]: (text) =>
				text.replace(
					/astral-sh\/setup-uv@[0-9a-f]{40}/,
					"astral-sh/setup-uv@v10",
				),
		},
		diffCoverProblems,
	);
	assert.deepEqual(problems, [
		`<t>/${tsWorkflow}: no SHA-pinned astral-sh/setup-uv step before the diff coverage step`,
	]);
});

test("diff coverage: fails when a hook runs diff-cover", () => {
	const hook = "typescript/husky/pre-commit";
	const problems = check(
		{ [hook]: (text) => `${text}uvx diff-cover coverage/lcov.info\n` },
		diffCoverProblems,
	);
	assert.deepEqual(problems, [
		`<t>/${hook}: runs diff-cover; it belongs in verify.yml only (a commit has no pull request base)`,
	]);
});

test("mutation: passes on the shipped templates", () => {
	assert.deepEqual(mutationProblems(templates), []);
});

for (const lang of ["typescript", "python"]) {
	const workflow = `${lang}/github/workflows/mutation.yml`;

	test(`mutation: fails when the ${lang} mutation.yml also runs on pull requests`, () => {
		const problems = check(
			{
				[workflow]: (text) =>
					text.replace("on:\n", "on:\n  pull_request:\n    branches: [main]\n"),
			},
			mutationProblems,
		);
		assert.equal(problems.length, 1);
		assert.match(
			problems[0] ?? "",
			/mutation\.yml: must run on schedule and workflow_dispatch only \(found pull_request, schedule, workflow_dispatch\)/,
		);
	});

	test(`mutation: fails when the ${lang} mutation.yml has no schedule`, () => {
		const problems = check(
			{
				[workflow]: (text) => text.replace(/ {2}schedule:\n(?: {4}.*\n)+/, ""),
			},
			mutationProblems,
		);
		assert.equal(problems.length, 1);
		assert.match(problems[0] ?? "", /found workflow_dispatch\)/);
	});

	test(`mutation: fails when the ${lang} mutation.yml runs no mutation tool`, () => {
		const problems = check(
			{
				[workflow]: (text) =>
					text
						.replaceAll("pnpm exec stryker run", "echo skipped")
						.replaceAll(
							"uv run --group mutation python scripts/check_mutation_score.py",
							"echo skipped",
						),
			},
			mutationProblems,
		);
		assert.equal(problems.length, 1);
		assert.match(problems[0] ?? "", /no mutation testing step/);
	});
}

test("mutation: fails when verify.yml runs Stryker", () => {
	const problems = check(
		{
			[tsWorkflow]: (text) =>
				text.replace(
					"run: pnpm verify",
					"run: pnpm verify && pnpm exec stryker run",
				),
		},
		mutationProblems,
	);
	assert.deepEqual(problems, [
		`<t>/${tsWorkflow}: runs mutation testing; it belongs in mutation.yml only (opt-in, scheduled)`,
	]);
});

test("mutation: fails when a pre-commit hook or the verify script runs mutation testing", () => {
	const problems = check(
		{
			"python/.pre-commit-config.yaml": (text) =>
				`${text}\n# mutmut is fine in a comment\n      - id: mutmut\n        entry: uv run mutmut run\n`,
			"typescript/package-fragment.json": (text) =>
				text.replace('"verify": "', '"verify": "stryker run && '),
		},
		mutationProblems,
	);
	assert.equal(problems.length, 2);
	assert.match(
		problems[0] ?? "",
		/\.pre-commit-config\.yaml: runs mutation testing/,
	);
	assert.match(
		problems[1] ?? "",
		/package-fragment\.json: runs mutation testing/,
	);
});

test("mutation: a comment in a hook that names mutmut is not a run", () => {
	const problems = check(
		{
			"typescript/husky/pre-commit": (text) =>
				`${text}\n# Stryker and mutmut run in mutation.yml, not here.\n`,
		},
		mutationProblems,
	);
	assert.deepEqual(problems, []);
});

test("each verify.yml has a pr-size job", () => {
	assert.deepEqual(prSizeProblems(templates), []);
});

for (const [lang, workflow] of [
	["typescript", tsWorkflow],
	["python", pyWorkflow],
]) {
	test(`fails when the ${lang} verify.yml has no pr-size job`, () => {
		const problems = check(
			{ [workflow]: (text) => text.replace(/^ {2}pr-size:$/m, "  size:") },
			prSizeProblems,
		);
		assert.deepEqual(problems, [`<t>/${workflow}: no pr-size job`]);
	});

	test(`fails when the ${lang} pr-size job also runs on push`, () => {
		const problems = check(
			{
				[workflow]: (text) =>
					text.replace(/(\n {2}pr-size:\n) {4}if: .*\n/, "$1"),
			},
			prSizeProblems,
		);
		assert.deepEqual(problems, [
			`<t>/${workflow}: the pr-size job must run on pull_request only`,
		]);
	});

	test(`fails when the ${lang} pr-size job allows a large pull request without the label`, () => {
		const problems = check(
			{ [workflow]: (text) => text.replace("'large-pr'", "'anything'") },
			prSizeProblems,
		);
		assert.deepEqual(problems, [
			`<t>/${workflow}: --allow-large is not behind the large-pr label`,
		]);
	});

	test(`fails when the ${lang} pr-size job has a shallow checkout`, () => {
		const problems = check(
			{
				[workflow]: (text) =>
					text.replace(/(pr-size:[\s\S]*?)fetch-depth: 0/, "$1fetch-depth: 1"),
			},
			prSizeProblems,
		);
		assert.equal(problems.length, 1);
		assert.match(problems[0] ?? "", /fetch-depth: 0/);
	});
}

/** Drop the step named "New dependencies" and the comment lines just above it. */
const NEW_DEPS_STEP =
	/(?:^ {6}#.*\n)*^ {6}- name: New dependencies\n(?:^ {8,}.*\n)+\n/m;

test("new dependencies: passes on the shipped templates", () => {
	assert.deepEqual(newDepsProblems(templates), []);
});

for (const [lang, workflow, install] of [
	["TypeScript", tsWorkflow, "      - run: pnpm install --frozen-lockfile\n"],
	["Python", pyWorkflow, "      - run: uv sync --locked\n"],
] as const) {
	test(`new dependencies: fails when the ${lang} verify.yml has no step`, () => {
		const problems = check(
			{ [workflow]: (text) => text.replace(NEW_DEPS_STEP, "") },
			newDepsProblems,
		);
		assert.equal(problems.length, 1, problems.join("\n"));
		assert.match(
			problems[0] ?? "",
			/verify\.yml: no step runs .* --base "\$BASE_SHA"/,
		);
	});

	test(`new dependencies: fails when the ${lang} step also runs on push`, () => {
		const problems = check(
			{
				[workflow]: (text) =>
					text.replace(/(- name: New dependencies\n) {8}if: .*\n/, "$1"),
			},
			newDepsProblems,
		);
		assert.deepEqual(problems, [
			`<t>/${workflow}: the new dependency step must run on pull_request only`,
		]);
	});

	test(`new dependencies: fails when the ${lang} step runs after the install`, () => {
		const problems = check(
			{
				[workflow]: (text) => {
					const step = NEW_DEPS_STEP.exec(text)?.[0] ?? "";
					assert.ok(step && text.includes(install));
					return text.replace(step, "").replace(install, `${install}\n${step}`);
				},
			},
			newDepsProblems,
		);
		assert.deepEqual(problems, [
			`<t>/${workflow}: the new dependency step must come before the install`,
		]);
	});
}

test("new dependencies: fails when a hook runs the check", () => {
	const problems = check(
		{
			"typescript/husky/pre-push": (text) =>
				`${text}node scripts/new-deps.ts --base origin/main\n`,
		},
		newDepsProblems,
	);
	assert.equal(problems.length, 1, problems.join("\n"));
	assert.match(problems[0] ?? "", /pre-push: runs the new dependency check/);
});

test("Claude Code hook: passes on the shipped templates", () => {
	assert.deepEqual(claudeHookProblems(templates), []);
});

for (const [lang, script] of [
	["typescript", "scripts/claude-post-edit.ts"],
	["python", "scripts/claude_post_edit.py"],
] as const) {
	const fragment = `${lang}/claude/settings-fragment.json`;

	test(`Claude Code hook: fails when the ${lang} fragment is not valid JSON`, () => {
		const problems = check(
			{ [fragment]: (text) => text.replace("{", "") },
			claudeHookProblems,
		);
		assert.equal(problems.length, 1, problems.join("\n"));
		assert.match(
			problems[0] ?? "",
			/settings-fragment\.json: .*not valid JSON/,
		);
	});

	for (const [what, from, to] of [
		["has no PostToolUse", "PostToolUse", "PreToolUse"],
		["matcher misses a tool", "Edit|MultiEdit|Write", "Edit|Write"],
	] as const) {
		test(`Claude Code hook: fails when the ${lang} fragment ${what}`, () => {
			const problems = check(
				{ [fragment]: (text) => text.replace(from, to) },
				claudeHookProblems,
			);
			assert.deepEqual(problems, [
				`<t>/${fragment}: no PostToolUse command hook with the matcher Edit|MultiEdit|Write`,
			]);
		});
	}

	test(`Claude Code hook: fails when the ${lang} fragment runs another script`, () => {
		const problems = check(
			{ [fragment]: (text) => text.replace(script, "scripts/other") },
			claudeHookProblems,
		);
		assert.deepEqual(problems, [
			`<t>/${fragment}: the PostToolUse hook does not run ${script}`,
		]);
	});
}
