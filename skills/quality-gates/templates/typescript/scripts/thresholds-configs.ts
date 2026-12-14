/**
 * The thresholds `thresholds-check.ts` compares with the pull request's base: which file, which
 * keys, and whether each is a cap (may only go down) or a floor (may only go up). Each config
 * is read as text, so a value set from a variable is unparseable, never skipped.
 *
 * | File               | Key                                                       | Direction |
 * | ------------------ | --------------------------------------------------------- | --------- |
 * | `fta.json`         | `score_cap`                                               | cap       |
 * | `cccc.toml`        | `max-cognitive`, `max-cyclomatic`                         | cap       |
 * | `file-length.json` | `maxLines`                                                | cap       |
 * | `pr-size.json`     | `maxLines`                                                | cap       |
 * | `biome.json`       | `noExcessiveCognitiveComplexity` `maxAllowedComplexity`   | cap       |
 * | `biome.json`       | `noExcessiveLinesPerFunction` `maxLines`                  | cap       |
 * | `vitest.config.ts` | `coverage.thresholds` `lines`, `functions`, `branches`,   | floor     |
 * |                    | `statements`, at the top level or under a glob            |           |
 * | `.github/workflows/verify.yml` | `--fail-under` of each `diff-cover` command   | floor     |
 */
type Direction = "cap" | "floor";
export type Values = Map<string, number>;
export type Config = {
	file: string;
	direction: Direction;
	read: (text: string) => Values;
};

export class CheckError extends Error {}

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

/**
 * The `--fail-under` of every diff-cover command in verify.yml (`\` continuations joined),
 * each its own floor: `diff-cover.fail-under` for the first, `diff-cover#2.fail-under` for
 * the second (a repo with both languages runs one per job), and so on.
 */
function diffCoverFloors(text: string): Values {
	const values: Values = new Map();
	const found = text.replace(/\\\r?\n/g, " ").matchAll(DIFF_COVER);
	for (const [n, [, raw = ""]] of [...found].entries())
		numberAt(
			values,
			`diff-cover${n ? `#${n + 1}` : ""}.fail-under`,
			toNumber(raw),
		);
	return values;
}

const DIFF_COVER = /\bdiff-cover\b.*?--fail-under[= ]+["']?([^\s"';]*)/g;
const BIOME = "linter.rules.complexity";

export const CONFIGS: Config[] = [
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
		file: "pr-size.json",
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
		read: diffCoverFloors,
	},
];
