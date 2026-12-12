/**
 * Parse every JSON, YAML and TOML file the skill ships, so a syntax error fails CI.
 * Walks `skills/quality-gates/templates/` and `.claude-plugin/`. `.jsonc` files may hold
 * comments, so they are left to Biome.
 *
 * Also checks where the dependency audit runs: in each verify.yml, and in no git hook. It
 * needs the network and its result changes without a code change, so a hook would block
 * commits for reasons the commit did not cause.
 *
 * And that each verify.yml runs the threshold check on pull requests, rerun when a label is
 * added or removed, so a pull request cannot loosen a threshold it breaks.
 */
import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";

const roots = ["skills/quality-gates/templates", ".claude-plugin"];

const parsers: Record<string, (text: string) => unknown> = {
	".json": (text) => JSON.parse(text),
	".yml": (text) => parseYaml(text, { prettyErrors: true, strict: true }),
	".yaml": (text) => parseYaml(text, { prettyErrors: true, strict: true }),
	".toml": (text) => parseToml(text),
};

/** The audit command each verify.yml must run, and the hooks that must not run any audit. */
const audits = {
	workflows: {
		"typescript/github/workflows/verify.yml":
			/pnpm audit --prod --audit-level=high/,
		"python/github/workflows/verify.yml":
			/uvx --from pip-audit==\d+\.\d+\.\d+ pip-audit/,
	},
	hooks: [
		"typescript/husky/pre-commit",
		"typescript/husky/pre-push",
		"python/.pre-commit-config.yaml",
	],
};
const anyAudit = /\b(?:pnpm|npm|yarn|bun) audit\b|pip-audit/;

/** The threshold check each verify.yml must run against the pull request's base. */
const thresholdChecks: Record<string, RegExp> = {
	"typescript/github/workflows/verify.yml":
		/node scripts\/thresholds-check\.ts --base "\$BASE_SHA"/,
	"python/github/workflows/verify.yml":
		/python scripts\/check_thresholds\.py --base "\$BASE_SHA"/,
};
const PR_TYPES = ["opened", "synchronize", "labeled", "unlabeled"];

function walk(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		return entry.isDirectory() ? walk(path) : [path];
	});
}

/** The `run` commands of a workflow's steps, joined, so a comment never counts as a step. */
function runCommands(workflow: string): string {
	const doc = parseYaml(workflow) as {
		jobs?: Record<string, { steps?: Array<{ run?: unknown }> }>;
	} | null;
	return Object.values(doc?.jobs ?? {})
		.flatMap((job) => job.steps ?? [])
		.map((step) => (typeof step.run === "string" ? step.run : ""))
		.join("\n")
		.replaceAll("\\\n", " ")
		.replaceAll(/ {2,}/g, " ");
}

/** Lines of a hook with comments dropped. */
function uncommented(text: string): string {
	return text
		.split("\n")
		.filter((line) => !/^\s*#/.test(line))
		.join("\n");
}

/** Problems with where the dependency audit runs, under the templates folder `templates`. */
export function auditProblems(templates: string): string[] {
	const problems: string[] = [];
	for (const [file, command] of Object.entries(audits.workflows)) {
		const path = join(templates, file);
		if (!command.test(runCommands(readFileSync(path, "utf8"))))
			problems.push(
				`${path}: no dependency audit step (expected ${command.source})`,
			);
	}
	for (const file of audits.hooks) {
		const path = join(templates, file);
		if (anyAudit.test(uncommented(readFileSync(path, "utf8"))))
			problems.push(
				`${path}: runs a dependency audit; it belongs in verify.yml only (needs the network, result changes without a code change)`,
			);
	}
	return problems;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

/** The `on.pull_request.types` of a workflow; undefined when the trigger is missing. */
function pullRequestTypes(doc: unknown): string[] | undefined {
	const on = isRecord(doc) ? doc.on : undefined;
	if (!isRecord(on) || !("pull_request" in on)) return undefined;
	const trigger = on.pull_request;
	const types = isRecord(trigger) ? trigger.types : undefined;
	return Array.isArray(types) ? types.map(String) : [];
}

/** Problems with the threshold check in each verify.yml, under the templates folder. */
export function thresholdProblems(templates: string): string[] {
	const problems: string[] = [];
	for (const [file, command] of Object.entries(thresholdChecks)) {
		const path = join(templates, file);
		const text = readFileSync(path, "utf8");
		if (!command.test(runCommands(text)))
			problems.push(
				`${path}: no threshold check step (expected ${command.source})`,
			);
		const types = pullRequestTypes(parseYaml(text));
		const missing = PR_TYPES.filter((type) => !types?.includes(type));
		if (missing.length > 0)
			problems.push(
				`${path}: pull_request types miss ${missing.join(", ")}, so a label change does not rerun the threshold check`,
			);
	}
	return problems;
}

function main(): number {
	let checked = 0;
	let failed = 0;
	for (const file of roots.flatMap(walk)) {
		const parse = parsers[extname(file)];
		if (!parse) continue;
		checked++;
		try {
			parse(readFileSync(file, "utf8"));
		} catch (error) {
			failed++;
			console.error(
				`${file}: ${error instanceof Error ? error.message : error}`,
			);
		}
	}

	if (checked === 0) {
		console.error("No JSON, YAML or TOML files found: check the roots.");
		return 2;
	}
	console.log(`Parsed ${checked} files, ${failed} failed.`);
	if (failed > 0) return 1;

	const problems = auditProblems(roots[0] ?? "");
	for (const problem of problems) console.error(problem);
	console.log(`Dependency audit placement: ${problems.length} problem(s).`);
	const thresholds = thresholdProblems(roots[0] ?? "");
	for (const problem of thresholds) console.error(problem);
	console.log(`Threshold check placement: ${thresholds.length} problem(s).`);
	return problems.length + thresholds.length > 0 ? 1 : 0;
}

if (process.argv[1] === import.meta.filename) process.exit(main());
