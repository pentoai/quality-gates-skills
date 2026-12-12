/**
 * Tracked-comment gate: a comment that carries one of the tags in TAGS must name the issue
 * that tracks it on the same line, as `#123` or an `http(s)://` link, as in `TODO(#123): retry`.
 * Agents leave untracked stubs that nobody picks up; a reference makes each one somebody's.
 *
 * It reads every JS and TS file git knows (tracked, plus untracked files that are not
 * ignored), test files included, outside agent folders, generated files, declarations and
 * build output. Exit 1 prints `path:line` for each offence; exit 2 means git could not
 * be read. A file that cannot be read is skipped with a warning on stderr.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

const TAGS = ["TODO", "FIXME", "XXX", "HACK"];
const TAG = new RegExp(`\\b(?:${TAGS.join("|")})\\b`);
const REFERENCE = /#\d+|https?:\/{2}/;
const PATHSPECS = [
	"*.ts",
	"*.tsx",
	"*.mts",
	"*.cts",
	"*.js",
	"*.jsx",
	"*.mjs",
	"*.cjs",
];
const SKIPPED_FOLDERS = new Set([
	".agents",
	".claude",
	"_generated",
	"generated",
	"node_modules",
	"dist",
	"build",
	".next",
	"coverage",
]);
const SKIPPED_FILES = /\.d\.[cm]?ts$|\.generated\.|\.gen\./;
/**
 * Comments, then regex, string and template literals, in one left-to-right pass. The quotes
 * are written as \x22, \x27 and \x60 so this file scans cleanly too.
 */
const TOKEN =
	/\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*|\x22(?:\\.|[^\x22\\\n])*\x22|\x27(?:\\.|[^\x27\\\n])*\x27|\x60(?:\\.|[^\x60\\])*\x60/g;
/** Keywords after which a `/` starts a regex literal, not a division. */
const BEFORE_REGEX =
	/(?:^|[^\w$])(?:return|typeof|case|do|else|in|of|new|delete|void|throw|instanceof|yield|await)$/;
/** A comment marker inside literal text, and the text from it on. */
const MARKER = /\/\/.*|\/\*.*/;

type Offence = { path: string; line: number; text: string };

class GitError extends Error {}

function sourceFiles(): string[] {
	const listed = spawnSync(
		"git",
		[
			"ls-files",
			"-z",
			"--cached",
			"--others",
			"--exclude-standard",
			"--",
			...PATHSPECS,
		],
		{ encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
	);
	if (listed.error || listed.status !== 0) {
		throw new GitError("git ls-files failed; run it inside a git repository");
	}
	return [...new Set(listed.stdout.split("\0"))]
		.filter((path) => path !== "" && isFile(path))
		.filter((path) => !SKIPPED_FILES.test(path))
		.filter(
			(path) => !path.split("/").some((part) => SKIPPED_FOLDERS.has(part)),
		)
		.sort();
}

type CommentLine = { line: number; text: string };

/** A `/` at `index` starts a regex when no value (a name, a number, `)`, `]`) is before it. */
function startsRegex(source: string, index: number): boolean {
	const before = source.slice(Math.max(0, index - 64), index).trimEnd();
	const last = before.at(-1);
	if (last === undefined) return true;
	if (/[\w$]/.test(last)) return BEFORE_REGEX.test(before);
	return !/[)\]}\x22\x27\x60.]/.test(last);
}

/**
 * Lines of a string, template or regex literal that hold a comment marker. JSX text and a
 * regex the scanner misreads can open a literal that runs over real comments, so text inside
 * a literal is checked from a `//` or `/*` on (and up to `*\/` after an open `/*`): a
 * literal can make a comment be checked, never hide one.
 */
function markedLines(text: string, first: number): CommentLine[] {
	const lines: CommentLine[] = [];
	let inBlock = false;
	text.split("\n").forEach((part, offset) => {
		const marked = inBlock ? part : MARKER.exec(part)?.[0];
		if (marked !== undefined)
			lines.push({ line: first + offset, text: marked });
		const lastOpen = part.lastIndexOf("/*");
		if (lastOpen >= 0 || inBlock)
			inBlock = !part.slice(lastOpen + 1).includes("*/");
	});
	return lines;
}

function tokenLines(token: string, first: number): CommentLine[] {
	if (token.startsWith("//") || token.startsWith("/*")) {
		return token
			.split("\n")
			.map((text, offset) => ({ line: first + offset, text }));
	}
	return markedLines(token, first);
}

/** Each comment line in `source` (and each marked literal line), with its 1-based number. */
function commentLines(source: string): CommentLine[] {
	const lines: CommentLine[] = [];
	let line = 1;
	let counted = 0;
	TOKEN.lastIndex = 0;
	for (let match = TOKEN.exec(source); match; match = TOKEN.exec(source)) {
		const token = match[0];
		const isRegex = token.startsWith("/") && !/^\/[/*]/.test(token);
		if (isRegex && !startsRegex(source, match.index)) {
			TOKEN.lastIndex = match.index + 1;
			continue;
		}
		line += countNewlines(source.slice(counted, match.index));
		counted = match.index;
		lines.push(...tokenLines(token, line));
	}
	return lines;
}

function countNewlines(text: string): number {
	return text.split("\n").length - 1;
}

function isFile(path: string): boolean {
	return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

/** A file that cannot be read is skipped with a warning; the other files are still checked. */
function scan(path: string): Offence[] {
	let source: string;
	try {
		source = readFileSync(path, "utf8");
	} catch (error) {
		console.warn(`todo-check: ${path}: skipped, cannot be read (${error})`);
		return [];
	}
	return commentLines(source)
		.filter(({ text }) => TAG.test(text) && !REFERENCE.test(text))
		.map(({ line, text }) => ({ path, line, text: text.trim() }));
}

function main(): number {
	const files = sourceFiles();
	const offences = files.flatMap(scan);
	if (offences.length === 0) {
		console.log(
			`todo-check: ${files.length} file(s) checked, every ${TAGS.join(", ")} comment names an issue.`,
		);
		return 0;
	}
	console.error(
		`todo-check: ${offences.length} comment(s) without an issue reference:`,
	);
	for (const { path, line, text } of offences) {
		console.error(`  ${path}:${line}: ${text}`);
	}
	console.error(
		"Do the work now, or open an issue and put its number or link on the same line: `TODO(#123): ...`. Never reword the tag to pass.",
	);
	return 1;
}

try {
	process.exitCode = main();
} catch (error) {
	if (!(error instanceof GitError)) throw error;
	console.error(`todo-check: ${error.message}`);
	process.exitCode = 2;
}
