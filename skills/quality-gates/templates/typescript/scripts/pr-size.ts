/**
 * Pull request size gate: fail when a pull request changes more lines than `maxLines` in
 * `pr-size.json`, so an agent splits a large change into pull requests a person can review.
 * A change exactly at the limit passes.
 *
 * Usage: node scripts/pr-size.ts --base <ref> [--allow-large]
 *
 * It counts added plus deleted lines (`git diff --numstat -M <base>...HEAD`), so a pure rename
 * counts 0 and a binary file counts 0. Lockfiles (`LOCKFILES` below, in any folder) never
 * count, and neither does a path that matches an `exclude` glob in `pr-size.json` (generated
 * code). Globs take `*`, `**`, `?` and `{a,b}`; a path is relative to the repo root.
 *
 * Exit 1 prints the total, the limit and the largest files. `--allow-large` (set by CI when a
 * person added the `large-pr` label) prints the same as a GitHub `::warning::` and exits 0.
 * A `pr-size.json` absent on the base passes with a notice (first adoption: the pull request
 * that adds the gates is large by nature). Exit 2 means the config, the base ref or git could
 * not be read: never a silent pass.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { globToRegExp, isStringList } from "./globs.ts";

const CONFIG = "pr-size.json";
const LOCKFILES = new Set([
	"pnpm-lock.yaml",
	"package-lock.json",
	"npm-shrinkwrap.json",
	"yarn.lock",
	"bun.lock",
	"bun.lockb",
	"uv.lock",
	"poetry.lock",
	"Pipfile.lock",
	"pdm.lock",
]);

class PrSizeError extends Error {}

type Config = { maxLines: number; exclude: string[] };
type Change = { path: string; lines: number };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function readConfig(): Config {
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(CONFIG, "utf8"));
	} catch {
		throw new PrSizeError(`${CONFIG}: missing or not valid JSON`);
	}
	if (!isRecord(parsed)) throw new PrSizeError(`${CONFIG}: is not an object`);
	const { maxLines, exclude } = parsed;
	if (typeof maxLines !== "number" || !Number.isInteger(maxLines))
		throw new PrSizeError(`${CONFIG}: maxLines is not a whole number`);
	if (!isStringList(exclude))
		throw new PrSizeError(`${CONFIG}: exclude must be a list of globs`);
	return { maxLines, exclude };
}

function git(args: string[]) {
	return spawnSync("git", args, {
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
	});
}

function requireBase(base: string): void {
	const result = git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`]);
	if (result.error || result.status !== 0)
		throw new PrSizeError(
			`base ref ${base} cannot be read; fetch it first (actions/checkout fetch-depth: 0)`,
		);
}

function onBase(base: string): boolean {
	return git(["cat-file", "-e", `${base}:./${CONFIG}`]).status === 0;
}

/**
 * Each changed file with its added plus deleted lines. With `-z`, a line is
 * `added\tdeleted\tpath\0`, or `added\tdeleted\t\0from\0to\0` for a rename; a binary file
 * shows `-` for both counts.
 */
function changes(base: string): Change[] {
	const result = git(["diff", "--numstat", "-z", "-M", `${base}...HEAD`]);
	if (result.error || result.status !== 0)
		throw new PrSizeError(`git diff against ${base} failed`);
	const fields = result.stdout.split("\0").values();
	const found: Change[] = [];
	for (const field of fields) {
		const [added = "", deleted = "", path = ""] = field.split("\t");
		if (added === "") continue;
		// A rename leaves the path empty: the next two fields are the old and new paths.
		if (path === "") fields.next();
		const to = path === "" ? String(fields.next().value ?? "") : path;
		const lines = (Number(added) || 0) + (Number(deleted) || 0);
		found.push({ path: to, lines });
	}
	return found;
}

function excluded(path: string, globs: RegExp[]): boolean {
	const name = path.slice(path.lastIndexOf("/") + 1);
	return LOCKFILES.has(name) || globs.some((glob) => glob.test(path));
}

function parseArgs(argv: string[]): { base: string; allowLarge: boolean } {
	const at = argv.indexOf("--base");
	const base = at >= 0 ? argv[at + 1] : undefined;
	if (!base || base.startsWith("--"))
		throw new PrSizeError(
			"no base ref; usage: node scripts/pr-size.ts --base <ref> [--allow-large]",
		);
	return { base, allowLarge: argv.includes("--allow-large") };
}

function report(counted: Change[], total: number, config: Config): string[] {
	const largest = [...counted]
		.sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path))
		.slice(0, 10)
		.map(({ path, lines }) => `  ${path}: ${lines} lines`);
	return [
		`pr-size: ${total} changed lines in ${counted.length} file(s), over the limit of ${config.maxLines}. Largest:`,
		...largest,
	];
}

function main(argv: string[]): number {
	const { base, allowLarge } = parseArgs(argv);
	requireBase(base);
	if (!onBase(base)) {
		console.log(
			`pr-size: ${CONFIG} is not on ${base}; first adoption, nothing to compare.`,
		);
		return 0;
	}
	const config = readConfig();
	const globs = config.exclude.map(globToRegExp);
	const all = changes(base);
	const counted = all.filter((change) => !excluded(change.path, globs));
	const total = counted.reduce((sum, change) => sum + change.lines, 0);
	const skipped = all.length - counted.length;
	if (total <= config.maxLines) {
		console.log(
			`pr-size: ${total} changed lines in ${counted.length} file(s) (${skipped} excluded), limit ${config.maxLines}.`,
		);
		return 0;
	}
	const lines = report(counted, total, config);
	if (allowLarge) {
		console.log(`::warning::${lines[0]}`);
		console.log(
			"pr-size: over the limit, allowed by the large-pr label a person added.",
		);
		return 0;
	}
	for (const line of lines) console.error(line);
	console.error(
		`Split the change into smaller pull requests that each do one thing. Never raise maxLines in ${CONFIG} or exclude source files to pass; only a person may add the large-pr label.`,
	);
	return 1;
}

try {
	process.exitCode = main(process.argv.slice(2));
} catch (error) {
	if (!(error instanceof PrSizeError)) throw error;
	console.error(`pr-size: ${error.message}`);
	process.exitCode = 2;
}
