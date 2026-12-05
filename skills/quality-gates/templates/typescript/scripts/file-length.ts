/**
 * File-length gate: fail when a source file has more lines than `maxLines` in
 * `file-length.json`, so code is split by responsibility instead of appended to one file.
 * A file exactly at the limit passes. The files are the ones git knows (tracked, plus untracked
 * files that are not ignored) that match an `include` glob and no `exclude` glob; globs take
 * `*`, `**`, `?` and `{a,b}`.
 *
 * Exit 1 lists each file over the limit with its line count. `--json` prints the longest line
 * count and every checked file with its count instead, and exits 0 (`metrics:ratchet` reads
 * it). Exit 2 means the config
 * or git could not be read.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const CONFIG = "file-length.json";

class FileLengthError extends Error {}

type Config = { maxLines: number; include: string[]; exclude: string[] };
type Measured = { path: string; lines: number };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isStringList(value: unknown): value is string[] {
	return (
		Array.isArray(value) && value.every((item) => typeof item === "string")
	);
}

function readConfig(): Config {
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(CONFIG, "utf8"));
	} catch {
		throw new FileLengthError(`${CONFIG}: missing or not valid JSON`);
	}
	if (!isRecord(parsed))
		throw new FileLengthError(`${CONFIG}: is not an object`);
	const { maxLines, include, exclude } = parsed;
	if (typeof maxLines !== "number" || !Number.isInteger(maxLines)) {
		throw new FileLengthError(`${CONFIG}: maxLines is not a whole number`);
	}
	if (!isStringList(include) || !isStringList(exclude)) {
		throw new FileLengthError(
			`${CONFIG}: include and exclude must be lists of globs`,
		);
	}
	return { maxLines, include, exclude };
}

const GLOB_TOKENS: Record<string, string> = {
	"**/": "(?:.*/)?",
	"**": ".*",
	"*": "[^/]*",
	"?": "[^/]",
	"{": "(?:",
	"}": ")",
	",": "|",
};

/** A glob as an anchored regex: `**` crosses folders, `*` and `?` stay inside one. */
function globToRegExp(glob: string): RegExp {
	const source = glob
		.split(/(\*\*\/|\*\*|[*?{},])/)
		.map((part) => GLOB_TOKENS[part] ?? part.replace(/[.+^$()|[\]\\]/g, "\\$&"))
		.join("");
	return new RegExp(`^${source}$`);
}

/** Tracked files and untracked ones git does not ignore, so node_modules and builds stay out. */
function gitFiles(): string[] {
	const result = spawnSync(
		"git",
		["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
		{ encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
	);
	if (result.error || result.status !== 0) {
		throw new FileLengthError(
			"git ls-files failed; run it inside a git repository",
		);
	}
	// A file deleted in the working tree is still listed until the deletion is staged.
	return [...new Set(result.stdout.split("\0"))].filter(
		(path) => path !== "" && existsSync(path),
	);
}

function countLines(path: string): number {
	const text = readFileSync(path, "utf8");
	if (text === "") return 0;
	const newlines = text.split("\n").length - 1;
	return text.endsWith("\n") ? newlines : newlines + 1;
}

function measure(config: Config): Measured[] {
	const include = config.include.map(globToRegExp);
	const exclude = config.exclude.map(globToRegExp);
	return gitFiles()
		.filter((path) => include.some((glob) => glob.test(path)))
		.filter((path) => !exclude.some((glob) => glob.test(path)))
		.map((path) => ({ path, lines: countLines(path) }))
		.sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path));
}

function main(): number {
	const config = readConfig();
	const files = measure(config);
	if (process.argv.includes("--json")) {
		const longest = files[0]?.lines ?? null;
		console.log(JSON.stringify({ maxLines: config.maxLines, longest, files }));
		return 0;
	}
	const over = files.filter((file) => file.lines > config.maxLines);
	if (over.length === 0) {
		const largest = files[0];
		const detail = largest
			? `, largest ${largest.path} (${largest.lines})`
			: "";
		console.log(
			`file-length: ${files.length} file(s) checked${detail}, limit ${config.maxLines} lines.`,
		);
		return 0;
	}
	console.error(
		`file-length: ${over.length} file(s) over the limit of ${config.maxLines} lines:`,
	);
	for (const { path, lines } of over) {
		console.error(`  ${path}: ${lines} lines (limit ${config.maxLines})`);
	}
	console.error(
		`Split each file by responsibility. Never raise maxLines in ${CONFIG} or exclude the file to pass.`,
	);
	return 1;
}

try {
	process.exitCode = main();
} catch (error) {
	if (!(error instanceof FileLengthError)) throw error;
	console.error(`file-length: ${error.message}`);
	process.exitCode = 2;
}
