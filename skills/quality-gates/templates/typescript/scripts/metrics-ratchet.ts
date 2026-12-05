/**
 * Tighten the thresholds in `fta.json`, `cccc.toml`, `file-length.json` and the coverage
 * thresholds of `vitest.config.ts` to what the code measures today. A threshold is only ever
 * made stricter: a limit goes down (`maxLines` to the longest file `scripts/file-length.ts`
 * checks), a coverage floor goes up, and one already at or past the measured value is left
 * alone. Run it after `pnpm test`, which writes `coverage/coverage-summary.json`.
 * Nothing is written unless every report and config was read, so a failure changes no file.
 * Exit code 2 means a report or config could not be read; the message names the file.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

class RatchetError extends Error {}

type Change = { file: string; key: string; from: number; to: number };
type Edit = { text: string; changes: Change[] };

const COVERAGE_KEYS = ["lines", "functions"];

function fail(file: string, message: string): never {
	throw new RatchetError(`${file}: ${message}`);
}

function read(file: string): string {
	try {
		return readFileSync(file, "utf8");
	} catch {
		return fail(file, "cannot be read");
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function parseJson(file: string, text: string): unknown {
	try {
		return JSON.parse(text);
	} catch {
		return fail(file, "is not valid JSON");
	}
}

/** Run a tool from node_modules/.bin (or node, for a script) and parse its stdout as JSON. */
function runJson(
	tool: string,
	args: string[],
	what = `${tool} report`,
): unknown {
	const bin =
		tool === "node" ? process.execPath : join("node_modules", ".bin", tool);
	const result = spawnSync(bin, args, { encoding: "utf8" });
	if (result.error) fail(bin, "cannot be run");
	return parseJson(what, result.stdout ?? "");
}

function ftaMax(): number {
	const report = runJson("fta", [".", "--config-path", "fta.json", "--json"]);
	const scores = (Array.isArray(report) ? report : [])
		.map((entry) => (isRecord(entry) ? entry.fta_score : undefined))
		.filter((score): score is number => typeof score === "number");
	if (scores.length === 0) fail("fta report", "has no fta_score entries");
	// fta-cli ignores the whole fta.json when score_cap is not an integer, so round up: the
	// cap then stays at or above the worst measured score.
	return Math.ceil(Math.max(...scores));
}

/** The line count of the longest file `scripts/file-length.ts` checks. */
function fileLengthMax(): number {
	parseJson("file-length.json", read("file-length.json"));
	const args = ["scripts/file-length.ts", "--json"];
	const report = runJson("node", args, "scripts/file-length.ts report");
	const longest = isRecord(report) ? report.longest : undefined;
	if (typeof longest !== "number")
		return fail("file-length.json", "matches no file");
	return longest;
}

function maxOf(summary: unknown, key: string): number | undefined {
	const dist = isRecord(summary) ? summary[key] : undefined;
	const max = isRecord(dist) ? dist.max : undefined;
	return typeof max === "number" ? max : undefined;
}

function ccccMax(): { cognitive: number; cyclomatic: number } {
	const report = runJson("cccc", ["."]);
	const summary = isRecord(report) ? report.summary : undefined;
	const cognitive = maxOf(summary, "cognitive");
	const cyclomatic = maxOf(summary, "cyclomatic");
	if (cognitive === undefined || cyclomatic === undefined) {
		return fail("cccc report", "has no cognitive or cyclomatic max");
	}
	return { cognitive: Math.ceil(cognitive), cyclomatic: Math.ceil(cyclomatic) };
}

function coverageTotals(): Record<string, number> {
	const file = join("coverage", "coverage-summary.json");
	const report = parseJson(file, read(file));
	const total = isRecord(report) ? report.total : undefined;
	if (!isRecord(total)) return fail(file, "has no total");
	const floors: Record<string, number> = {};
	for (const key of COVERAGE_KEYS) {
		const entry = total[key];
		const pct = isRecord(entry) ? entry.pct : undefined;
		if (typeof pct !== "number") return fail(file, `has no numeric ${key}.pct`);
		floors[key] = Math.floor(pct);
	}
	return floors;
}

/** Lower `key` in a JSON or TOML config to `current` when that is lower; keep other bytes. */
function tighten(edit: Edit, file: string, key: string, current: number): void {
	const syntax = file.endsWith(".json")
		? `("${key}"\\s*:\\s*)(\\S+?)(?=\\s*[,}\\n])`
		: `^(${key}\\s*=\\s*)([^\\s#]+)(?=\\s*(?:#.*)?$)`;
	const match = new RegExp(syntax, "m").exec(edit.text);
	if (!match) {
		console.error(`metrics:ratchet: ${file}: no ${key} found; skipped`);
		return;
	}
	const old = Number(match[2]);
	if (!Number.isFinite(old)) fail(file, `${key} is not a number`);
	if (!lower(old, current)) return;
	const start = match.index + match[1].length;
	edit.text = `${edit.text.slice(0, start)}${current}${edit.text.slice(start + match[2].length)}`;
	edit.changes.push({ file, key, from: old, to: current });
}

const lower = (old: number, now: number) => now < old;
const higher = (old: number, now: number) => now > old;

/** Lower each limit in `file` (`fta.json`, `cccc.toml`, `file-length.json`) to its measure. */
function ratchetLimits(file: string, limits: Record<string, number>): Edit {
	const edit: Edit = { text: read(file), changes: [] };
	if (file.endsWith(".json")) parseJson(file, edit.text);
	for (const [key, max] of Object.entries(limits))
		tighten(edit, file, key, max);
	return edit;
}

/** The text of the `thresholds: { ... }` block, as an offset range, or undefined. */
function thresholdsBlock(
	file: string,
	text: string,
): [number, number] | undefined {
	const open = /\bthresholds\s*:\s*\{/.exec(text);
	if (!open) return undefined;
	let depth = 0;
	for (let i = open.index + open[0].length - 1; i < text.length; i++) {
		if (text[i] === "{") depth++;
		if (text[i] === "}" && --depth === 0) return [open.index, i + 1];
	}
	return fail(file, "has an unclosed thresholds block");
}

/**
 * The summary holds one overall total, so it can only stand for a single set of floors.
 * Refuse several globs, repeated keys and `perFile` rather than raise them to that total.
 */
function requireSingleThreshold(file: string, block: string): void {
	const objects = block.split("{").length - 1;
	const repeated = COVERAGE_KEYS.some(
		(key) => (block.match(new RegExp(`\\b${key}\\s*:`, "g")) ?? []).length > 1,
	);
	if (objects > 2 || repeated || /\bperFile\b/.test(block)) {
		fail(
			file,
			"has several coverage thresholds or perFile; metrics:ratchet only handles one set of lines/functions floors. Edit it by hand",
		);
	}
}

function ratchetVitest(floors: Record<string, number>): Edit {
	const file = "vitest.config.ts";
	const text = read(file);
	const block = thresholdsBlock(file, text);
	if (!block) {
		console.error(
			`metrics:ratchet: ${file}: no coverage thresholds found; skipped`,
		);
		return { text, changes: [] };
	}
	const [start, end] = block;
	const inner: Edit = { text: text.slice(start, end), changes: [] };
	requireSingleThreshold(file, inner.text);
	for (const key of COVERAGE_KEYS) {
		const pattern = new RegExp(`(\\b${key}\\s*:\\s*)([^\\s,}]+)`, "g");
		inner.text = inner.text.replace(
			pattern,
			(whole, head: string, value: string) => {
				const old = Number(value);
				if (!Number.isFinite(old)) fail(file, `${key} is not a number`);
				if (!higher(old, floors[key])) return whole;
				inner.changes.push({ file, key, from: old, to: floors[key] });
				return `${head}${floors[key]}`;
			},
		);
	}
	return {
		text: text.slice(0, start) + inner.text + text.slice(end),
		changes: inner.changes,
	};
}

function main(): void {
	const fta = ftaMax();
	const cccc = ccccMax();
	const longest = fileLengthMax();
	const floors = coverageTotals();
	const edits = [
		ratchetLimits("fta.json", { score_cap: fta }),
		ratchetLimits("cccc.toml", {
			"max-cognitive": cccc.cognitive,
			"max-cyclomatic": cccc.cyclomatic,
		}),
		ratchetLimits("file-length.json", { maxLines: longest }),
		ratchetVitest(floors),
	];
	const changes = edits.flatMap((edit) => edit.changes);
	if (changes.length === 0) {
		console.log(
			"metrics:ratchet: nothing changed; no threshold was looser than the code.",
		);
		return;
	}
	const files = [
		"fta.json",
		"cccc.toml",
		"file-length.json",
		"vitest.config.ts",
	];
	edits.forEach((edit, i) => {
		if (edit.changes.length > 0) writeFileSync(files[i], edit.text);
	});
	for (const { file, key, from, to } of changes) {
		console.log(`${file}: ${key} ${from} -> ${to}`);
	}
	if (changes.some((change) => change.file === "fta.json")) {
		console.error(
			"metrics:ratchet: note: fta --json omits files under exclude_under, which score_cap still covers; the new cap is the worst reported score rounded up.",
		);
	}
}

try {
	main();
} catch (error) {
	if (!(error instanceof RatchetError)) throw error;
	console.error(`metrics:ratchet: ${error.message}`);
	process.exit(2);
}
