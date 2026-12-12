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
import { auditProblems, thresholdProblems } from "./validate-templates.ts";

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
