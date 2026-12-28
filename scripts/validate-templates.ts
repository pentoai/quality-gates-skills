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
 *
 * And that each verify.yml runs pinned diff-cover on pull requests only, after the tests that
 * write its coverage report, against `origin/$BASE_REF`, and that no hook runs it; the
 * TypeScript workflow installs uv with a SHA-pinned setup-uv first.
 *
 * And that each verify.yml has a `pr-size` job that runs on pull requests only, with the full
 * history, and runs the size check against the base with `--allow-large` only behind the
 * `large-pr` label.
 *
 * And that each verify.yml runs the new dependency check on pull requests only, against the
 * base, before the dependencies are installed, and that no hook runs it (it needs the network).
 *
 * And that mutation testing stays opt-in: each mutation.yml runs only on a schedule or by
 * hand, and no verify.yml, git hook or package.json fragment runs Stryker or mutmut.
 *
 * And that each optional Claude Code settings fragment is valid JSON whose `PostToolUse`
 * matcher covers the edit tools and runs that template's hook script.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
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

/** The diff coverage step each verify.yml must have, and the step that writes its report. */
const diffCover: Record<string, { report: string; tests: RegExp }> = {
	"typescript/github/workflows/verify.yml": {
		report: "coverage/lcov.info",
		tests: /\bpnpm (?:verify|test)\b/,
	},
	"python/github/workflows/verify.yml": {
		report: "coverage.xml",
		tests: /\bpre-commit run\b|\buv run pytest\b/,
	},
};
const SETUP_UV = /^astral-sh\/setup-uv@[0-9a-f]{40}$/;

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

type Step = {
	name?: unknown;
	uses?: unknown;
	run?: unknown;
	if?: unknown;
	env?: unknown;
};

/** Every step of every job in a workflow, in order. */
function steps(workflow: string): Step[] {
	const doc = parseYaml(workflow) as {
		jobs?: Record<string, { steps?: Step[] }>;
	} | null;
	return Object.values(doc?.jobs ?? {}).flatMap((job) => job.steps ?? []);
}

function runOf(step: Step | undefined): string {
	return typeof step?.run === "string"
		? step.run.replaceAll("\\\n", " ").replaceAll(/ {2,}/g, " ")
		: "";
}

/** Problems with the diff coverage step in each verify.yml and in the hooks. */
export function diffCoverProblems(templates: string): string[] {
	const problems: string[] = [];
	for (const [file, { report, tests }] of Object.entries(diffCover)) {
		const path = join(templates, file);
		const all = steps(readFileSync(path, "utf8"));
		const command = new RegExp(
			`uvx --from diff-cover==\\d+\\.\\d+\\.\\d+ diff-cover ${report.replaceAll(".", "\\.")} --compare-branch="origin/\\$BASE_REF" --fail-under=\\d+`,
		);
		const at = all.findIndex((step) => command.test(runOf(step)));
		if (at < 0) {
			problems.push(
				`${path}: no diff coverage step (expected ${command.source})`,
			);
			continue;
		}
		const step = all[at];
		if (step?.if !== "github.event_name == 'pull_request'")
			problems.push(
				`${path}: the diff coverage step must run on pull_request only`,
			);
		if (!runOf(step).includes(`[ ! -f ${report} ]`))
			problems.push(
				`${path}: the diff coverage step does not fail with a message when ${report} is missing`,
			);
		const testsAt = all.findIndex((s) => s !== step && tests.test(runOf(s)));
		if (testsAt < 0 || testsAt > at)
			problems.push(
				`${path}: the diff coverage step must come after the tests that write ${report}`,
			);
		const uv = all.findIndex((s) => SETUP_UV.test(String(s.uses ?? "")));
		if (file.startsWith("typescript/") && (uv < 0 || uv > at))
			problems.push(
				`${path}: no SHA-pinned astral-sh/setup-uv step before the diff coverage step`,
			);
	}
	for (const file of audits.hooks) {
		const path = join(templates, file);
		if (/\bdiff-cover\b/.test(uncommented(readFileSync(path, "utf8"))))
			problems.push(
				`${path}: runs diff-cover; it belongs in verify.yml only (a commit has no pull request base)`,
			);
	}
	return problems;
}

/** The new dependency check in each verify.yml, and the install it must come before. */
const newDeps: Record<string, { command: string; install: RegExp }> = {
	"typescript/github/workflows/verify.yml": {
		command: 'node scripts/new-deps.ts --base "$BASE_SHA"',
		install: /\bpnpm install\b/,
	},
	"python/github/workflows/verify.yml": {
		command: 'python3 scripts/check_new_deps.py --base "$BASE_SHA"',
		install: /\buv sync\b/,
	},
};
const BASE_SHA = `\${{ github.event.pull_request.base.sha }}`;

/** Problems with the new dependency step in each verify.yml and in the hooks. */
export function newDepsProblems(templates: string): string[] {
	const problems: string[] = [];
	for (const [file, { command, install }] of Object.entries(newDeps)) {
		const path = join(templates, file);
		const all = steps(readFileSync(path, "utf8"));
		const at = all.findIndex((step) => runOf(step).includes(command));
		if (at < 0) {
			problems.push(`${path}: no step runs ${command}`);
			continue;
		}
		const step = all[at];
		if (step?.if !== "github.event_name == 'pull_request'")
			problems.push(
				`${path}: the new dependency step must run on pull_request only`,
			);
		if (!isRecord(step?.env) || step.env.BASE_SHA !== BASE_SHA)
			problems.push(
				`${path}: the new dependency step must set BASE_SHA to the pull request's base`,
			);
		const installAt = all.findIndex((s) => install.test(runOf(s)));
		if (installAt >= 0 && installAt < at)
			problems.push(
				`${path}: the new dependency step must come before the install`,
			);
	}
	for (const file of audits.hooks) {
		const path = join(templates, file);
		if (
			/new-deps\.ts|check_new_deps\.py/.test(
				uncommented(readFileSync(path, "utf8")),
			)
		)
			problems.push(
				`${path}: runs the new dependency check; it belongs in verify.yml only (it needs the network and a pull request base)`,
			);
	}
	return problems;
}

/** The size check each verify.yml's `pr-size` job must run against the pull request's base. */
const prSizeChecks: Record<string, string> = {
	"typescript/github/workflows/verify.yml": "node scripts/pr-size.ts",
	"python/github/workflows/verify.yml": "python3 scripts/check_pr_size.py",
};
const LARGE_LABEL = `\${{ contains(github.event.pull_request.labels.*.name, 'large-pr') }}`;

type Job = { if?: unknown; steps?: Array<Step & { with?: unknown }> };

/** What is wrong with one `pr-size` job, given the command its step must run. */
function prSizeJobProblems(job: Job, command: string): string[] {
	const problems: string[] = [];
	if (job.if !== "github.event_name == 'pull_request'")
		problems.push("the pr-size job must run on pull_request only");
	const all = job.steps ?? [];
	const checkout = all.find((s) =>
		String(s.uses ?? "").startsWith("actions/checkout@"),
	);
	const depth = isRecord(checkout?.with) ? checkout.with["fetch-depth"] : 0;
	if (depth !== 0)
		problems.push(
			"the pr-size job's checkout needs fetch-depth: 0 to diff against the base",
		);
	const step = all.find((s) => runOf(s).includes(command));
	const run = runOf(step);
	if (!run.includes(`${command} --base "$BASE_SHA"`))
		problems.push(`no step runs ${command} --base "$BASE_SHA"`);
	const env = isRecord(step?.env) ? step.env : {};
	if (run.includes("--allow-large") && env.LARGE_LABEL !== LARGE_LABEL)
		problems.push("--allow-large is not behind the large-pr label");
	return problems;
}

/** Problems with the pull request size job in each verify.yml, under the templates folder. */
export function prSizeProblems(templates: string): string[] {
	const problems: string[] = [];
	for (const [file, command] of Object.entries(prSizeChecks)) {
		const path = join(templates, file);
		const doc = parseYaml(readFileSync(path, "utf8")) as {
			jobs?: Record<string, Job>;
		} | null;
		const job = doc?.jobs?.["pr-size"];
		if (!job) {
			problems.push(`${path}: no pr-size job`);
			continue;
		}
		for (const problem of prSizeJobProblems(job, command))
			problems.push(`${path}: ${problem}`);
	}
	return problems;
}

/** Each mutation workflow and the command it must run. */
const mutationWorkflows: Record<string, RegExp> = {
	"typescript/github/workflows/mutation.yml": /\bpnpm exec stryker run\b/,
	"python/github/workflows/mutation.yml":
		/\buv run --group mutation python scripts\/check_mutation_score\.py\b/,
};
const MUTATION_TRIGGERS = ["schedule", "workflow_dispatch"];
const anyMutation = /\bstryker\b|\bmutmut\b|check_mutation_score/;

/** Problems with where mutation testing runs, under the templates folder `templates`. */
export function mutationProblems(templates: string): string[] {
	const problems: string[] = [];
	for (const [file, command] of Object.entries(mutationWorkflows)) {
		const path = join(templates, file);
		const text = readFileSync(path, "utf8");
		if (!command.test(runCommands(text)))
			problems.push(
				`${path}: no mutation testing step (expected ${command.source})`,
			);
		const doc: unknown = parseYaml(text);
		const on = isRecord(doc) && isRecord(doc.on) ? Object.keys(doc.on) : [];
		const extra = on.filter((trigger) => !MUTATION_TRIGGERS.includes(trigger));
		const missing = MUTATION_TRIGGERS.filter(
			(trigger) => !on.includes(trigger),
		);
		if (extra.length > 0 || missing.length > 0)
			problems.push(
				`${path}: must run on ${MUTATION_TRIGGERS.join(" and ")} only (found ${on.join(", ") || "none"}); mutation testing is too slow for every push`,
			);
	}
	const workflows = Object.keys(diffCover).map((file) => join(templates, file));
	for (const path of workflows) {
		if (anyMutation.test(runCommands(readFileSync(path, "utf8"))))
			problems.push(
				`${path}: runs mutation testing; it belongs in mutation.yml only (opt-in, scheduled)`,
			);
	}
	const others = [...audits.hooks, "typescript/package-fragment.json"];
	for (const file of others) {
		const path = join(templates, file);
		if (anyMutation.test(uncommented(readFileSync(path, "utf8"))))
			problems.push(
				`${path}: runs mutation testing; it belongs in mutation.yml only (opt-in, scheduled)`,
			);
	}
	return problems;
}

/** Each optional Claude Code settings fragment and the hook script it must run. */
const claudeHooks: Record<string, string> = {
	typescript: "scripts/claude-post-edit.ts",
	python: "scripts/claude_post_edit.py",
};
const CLAUDE_MATCHER = "Edit|MultiEdit|Write";

/** The commands a settings file runs after Claude Code's edit tools. */
function postEditCommands(settings: unknown): string[] {
	const hooks = isRecord(settings) ? settings.hooks : undefined;
	const groups = isRecord(hooks) ? hooks.PostToolUse : undefined;
	return (Array.isArray(groups) ? groups : [])
		.filter((group) => isRecord(group) && group.matcher === CLAUDE_MATCHER)
		.flatMap((group) => (Array.isArray(group.hooks) ? group.hooks : []))
		.filter((hook) => isRecord(hook) && hook.type === "command")
		.map((hook) => String(hook.command));
}

/** Problems with the Claude Code settings fragments, under the templates folder. */
export function claudeHookProblems(templates: string): string[] {
	const problems: string[] = [];
	for (const [lang, script] of Object.entries(claudeHooks)) {
		const path = join(templates, lang, "claude/settings-fragment.json");
		let settings: unknown;
		try {
			settings = JSON.parse(readFileSync(path, "utf8"));
		} catch (error) {
			problems.push(
				`${path}: missing or not valid JSON (${error instanceof Error ? error.message : error})`,
			);
			continue;
		}
		const commands = postEditCommands(settings);
		if (commands.length === 0)
			problems.push(
				`${path}: no PostToolUse command hook with the matcher ${CLAUDE_MATCHER}`,
			);
		else if (!commands.some((command) => command.endsWith(`/${script}`)))
			problems.push(`${path}: the PostToolUse hook does not run ${script}`);
		if (!existsSync(join(templates, lang, script)))
			problems.push(`${path}: ${script} is not in the ${lang} template`);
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
	const coverage = diffCoverProblems(roots[0] ?? "");
	for (const problem of coverage) console.error(problem);
	console.log(`Diff coverage placement: ${coverage.length} problem(s).`);
	const size = prSizeProblems(roots[0] ?? "");
	for (const problem of size) console.error(problem);
	console.log(`Pull request size placement: ${size.length} problem(s).`);
	const deps = newDepsProblems(roots[0] ?? "");
	for (const problem of deps) console.error(problem);
	console.log(`New dependency check placement: ${deps.length} problem(s).`);
	const mutation = mutationProblems(roots[0] ?? "");
	for (const problem of mutation) console.error(problem);
	console.log(`Mutation testing placement: ${mutation.length} problem(s).`);
	const claude = claudeHookProblems(roots[0] ?? "");
	for (const problem of claude) console.error(problem);
	console.log(`Claude Code hook fragments: ${claude.length} problem(s).`);
	const total =
		problems.length +
		thresholds.length +
		coverage.length +
		size.length +
		deps.length +
		mutation.length +
		claude.length;
	return total > 0 ? 1 : 0;
}

if (process.argv[1] === import.meta.filename) process.exit(main());
