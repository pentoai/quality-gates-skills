/**
 * Fail a pull request that loosens a quality-gate threshold. Compares each threshold in the
 * working tree with the same key at a base ref (`git show <base>:<file>`), so a change cannot
 * raise a limit in the same pull request that breaks it.
 *
 * Usage: node scripts/thresholds-check.ts --base <ref> [--allow-loosen]
 *
 * | File               | Key                                                       | Direction |
 * | ------------------ | --------------------------------------------------------- | --------- |
 * | `fta.json`         | `score_cap`                                               | cap       |
 * | `cccc.toml`        | `max-cognitive`, `max-cyclomatic`                         | cap       |
 * | `file-length.json` | `maxLines`                                                | cap       |
 * | `biome.json`       | `noExcessiveCognitiveComplexity` `maxAllowedComplexity`   | cap       |
 * | `biome.json`       | `noExcessiveLinesPerFunction` `maxLines`                  | cap       |
 * | `vitest.config.ts` | `coverage.thresholds` `lines`, `functions`, `branches`,   | floor     |
 * |                    | `statements`, at the top level or under a glob            |           |
 * | `.github/workflows/verify.yml` | `diff-cover` `--fail-under` (as `diff-cover.fail-under`) | floor |
 *
 * verify.yml is read as text: the floor is the `--fail-under` of its first diff-cover command.
 *
 * A cap may only go down and a floor only up; an equal or stricter value passes. A loosened
 * value, or a key on the base that is gone from the working tree, prints `file key: base ->
 * head` and exits 1. A config file absent on the base passes with a notice (first adoption).
 * A config that cannot be parsed, or a base ref that cannot be read, exits 1: never a silent
 * pass. `--allow-loosen` (set by CI when a person added the `loosen-threshold` label) prints
 * each change as a GitHub `::warning::` and exits 0.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

type Direction = "cap" | "floor";
type Values = Map<string, number>;
type Config = {
	file: string;
	direction: Direction;
	read: (text: string) => Values;
};

class CheckError extends Error {}

const COVERAGE_METRICS = ["lines", "functions", "branches", "statements"];

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

const STRING_OR_COMMENT =
	/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;

/** Drop `//` and block comments outside strings, so JSONC and TS parse like plain JSON. */
function stripComments(text: string): string {
	return text.replace(STRING_OR_COMMENT, (_, string?: string) => string ?? " ");
}

function parseJsonc(text: string): unknown {
	try {
		return JSON.parse(stripComments(text).replace(/,(\s*[}\]])/g, "$1"));
	} catch (error) {
		throw new CheckError(error instanceof Error ? error.message : "not JSON");
	}
}

/** A config value as a number; empty text is NaN, not 0. */
function toNumber(raw: string): number {
	return raw.trim() === "" ? Number.NaN : Number(raw);
}

function numberAt(values: Values, key: string, value: unknown): void {
	if (value === undefined) return;
	if (typeof value !== "number" || !Number.isFinite(value))
		throw new CheckError(`${key} is not a number`);
	values.set(key, value);
}

function dig(value: unknown, path: string): unknown {
	return path
		.split(".")
		.reduce<unknown>(
			(node, part) => (isRecord(node) ? node[part] : undefined),
			value,
		);
}

/** Numbers at `paths` (key -> dotted path) in a JSON or JSONC config. */
function jsonKeys(paths: Record<string, string>): (text: string) => Values {
	return (text) => {
		const doc = parseJsonc(text);
		if (!isRecord(doc)) throw new CheckError("not a JSON object");
		const values: Values = new Map();
		for (const [key, path] of Object.entries(paths))
			numberAt(values, key, dig(doc, path));
		return values;
	};
}

/** Top-level `key = <number>` lines of a flat TOML file such as cccc.toml. */
function tomlKeys(keys: string[]): (text: string) => Values {
	return (text) => {
		const root = text.split(/^[ \t]*\[/m)[0] ?? "";
		const values: Values = new Map();
		for (const [, key = "", raw = ""] of root.matchAll(TOML_KEY)) {
			if (!keys.includes(key)) continue;
			if (values.has(key)) throw new CheckError(`${key} is set twice`);
			numberAt(values, key, toNumber(raw));
		}
		return values;
	};
}

const TOML_KEY = /^([\w-]+)[ \t]*=[ \t]*([^#\r\n]*)/gm;

/** A `key: {` (group 4), a `key: value` (group 5) or a closing `}` (group 6). */
const TOKEN =
	/(?:"([^"]*)"|'([^']*)'|([\w$]+))\s*:\s*(?:(\{)|([^,}\n]*))|(\})/g;

/** Every coverage metric under `thresholds: { ... }` in vitest.config.ts, keyed by path. */
function vitestThresholds(text: string): Values {
	const code = stripComments(text);
	const open = /\bthresholds\s*:\s*\{/.exec(code);
	const values: Values = new Map();
	if (!open) return values;
	const path = ["thresholds"];
	for (const token of code.slice(open.index + open[0].length).matchAll(TOKEN)) {
		if (token[6]) {
			path.pop();
			if (path.length === 0) return values;
			continue;
		}
		const name = token[1] ?? token[2] ?? token[3] ?? "";
		const label = /^[\w$]+$/.test(name) ? name : `"${name}"`;
		if (token[4]) path.push(label);
		else if (token[5] !== undefined && COVERAGE_METRICS.includes(name))
			numberAt(values, [...path, label].join("."), toNumber(token[5]));
	}
	throw new CheckError("unclosed thresholds block");
}

/** The `--fail-under` of the diff-cover command in verify.yml (`\` continuations joined). */
function diffCoverFloor(text: string): Values {
	const raw = DIFF_COVER.exec(text.replace(/\\\r?\n/g, " "))?.[1];
	const values: Values = new Map();
	numberAt(values, "diff-cover.fail-under", raw && toNumber(raw));
	return values;
}

const DIFF_COVER = /\bdiff-cover\b.*?--fail-under[= ]+["']?([^\s"';]*)/;
const BIOME = "linter.rules.complexity";

const CONFIGS: Config[] = [
	{
		file: "fta.json",
		direction: "cap",
		read: jsonKeys({ score_cap: "score_cap" }),
	},
	{
		file: "cccc.toml",
		direction: "cap",
		read: tomlKeys(["max-cognitive", "max-cyclomatic"]),
	},
	{
		file: "file-length.json",
		direction: "cap",
		read: jsonKeys({ maxLines: "maxLines" }),
	},
	{
		file: "biome.json",
		direction: "cap",
		read: jsonKeys({
			"noExcessiveCognitiveComplexity.maxAllowedComplexity": `${BIOME}.noExcessiveCognitiveComplexity.options.maxAllowedComplexity`,
			"noExcessiveLinesPerFunction.maxLines": `${BIOME}.noExcessiveLinesPerFunction.options.maxLines`,
		}),
	},
	{ file: "vitest.config.ts", direction: "floor", read: vitestThresholds },
	{
		file: ".github/workflows/verify.yml",
		direction: "floor",
		read: diffCoverFloor,
	},
];

function git(args: string[]) {
	return spawnSync("git", args, { encoding: "utf8" });
}

function requireBase(base: string): void {
	const result = git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`]);
	if (result.status !== 0)
		throw new CheckError(
			`base ref ${base} cannot be read; fetch it first (actions/checkout fetch-depth: 0)`,
		);
}

/** The file's text at `base`, or undefined when the base has no such file. */
function atBase(base: string, file: string): string | undefined {
	if (git(["cat-file", "-e", `${base}:./${file}`]).status !== 0)
		return undefined;
	const shown = git(["show", `${base}:./${file}`]);
	if (shown.status !== 0)
		throw new CheckError(`${file}: cannot be read at ${base}`);
	return shown.stdout;
}

function parse(config: Config, text: string, side: string): Values {
	try {
		return config.read(text);
	} catch (error) {
		if (!(error instanceof CheckError)) throw error;
		throw new CheckError(
			`${config.file}: unparseable (${side}: ${error.message})`,
		);
	}
}

/** `file key: base -> head` for each loosened or removed threshold in one config. */
function loosened(config: Config, base: string): string[] {
	const before = atBase(base, config.file);
	if (before === undefined) {
		if (existsSync(config.file))
			console.log(
				`thresholds-check: ${config.file} is not on ${base}; first adoption, nothing to compare.`,
			);
		return [];
	}
	const old = parse(config, before, base);
	const now = existsSync(config.file)
		? parse(config, readFileSync(config.file, "utf8"), "working tree")
		: new Map<string, number>();
	const changes: string[] = [];
	for (const [key, from] of old) {
		const to = now.get(key);
		const looser =
			to === undefined || (config.direction === "cap" ? to > from : to < from);
		if (looser)
			changes.push(`${config.file} ${key}: ${from} -> ${to ?? "(removed)"}`);
	}
	return changes;
}

function parseArgs(argv: string[]): { base: string; allowLoosen: boolean } {
	const at = argv.indexOf("--base");
	const base = at >= 0 ? argv[at + 1] : undefined;
	if (!base || base.startsWith("--"))
		throw new CheckError(
			"no base ref; usage: node scripts/thresholds-check.ts --base <ref> [--allow-loosen]",
		);
	return { base, allowLoosen: argv.includes("--allow-loosen") };
}

function main(argv: string[]): number {
	const { base, allowLoosen } = parseArgs(argv);
	requireBase(base);
	const changes = CONFIGS.flatMap((config) => loosened(config, base));
	if (changes.length === 0) {
		console.log(`thresholds-check: no threshold is looser than on ${base}.`);
		return 0;
	}
	if (allowLoosen) {
		for (const change of changes) console.log(`::warning::${change}`);
		console.log(
			"thresholds-check: loosened, allowed by the loosen-threshold label a person added.",
		);
		return 0;
	}
	for (const change of changes) console.log(change);
	console.error(
		"thresholds-check: a threshold was loosened. Fix the code, not the gate; only a person may add the loosen-threshold label to allow it.",
	);
	return 1;
}

try {
	process.exitCode = main(process.argv.slice(2));
} catch (error) {
	if (!(error instanceof CheckError)) throw error;
	console.error(`thresholds-check: ${error.message}`);
	process.exitCode = 1;
}
