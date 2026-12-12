/**
 * Tracked-comment gate: a comment that carries one of the tags in TAGS must name the issue
 * that tracks it on the same line, as `#123` or an `http(s)://` link, as in `TODO(#123): retry`.
 * Agents leave untracked stubs that nobody picks up; a reference makes each one somebody's.
 *
 * It reads every JS and TS file git knows (tracked, plus untracked files that are not
 * ignored), test files included, outside agent folders, generated files, declarations and
 * build output. Exit 1 prints `path:line` for each offence; exit 2 means git could not be read.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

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
 * Comments, and the strings that could hide a comment marker, in one left-to-right pass. The
 * quotes are written as \x22, \x27 and \x60 so this file scans cleanly too. A template
 * literal is read up to its closing backtick, without following `${}` nesting.
 */
const TOKEN =
	/\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|\x22(?:\\.|[^\x22\\\n])*\x22|\x27(?:\\.|[^\x27\\\n])*\x27|\x60(?:\\.|[^\x60\\])*\x60/g;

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
		.filter((path) => path !== "" && existsSync(path))
		.filter((path) => !SKIPPED_FILES.test(path))
		.filter(
			(path) => !path.split("/").some((part) => SKIPPED_FOLDERS.has(part)),
		)
		.sort();
}

/** Each line of each comment in `source`, with its 1-based line number. */
function commentLines(source: string): { line: number; text: string }[] {
	const lines: { line: number; text: string }[] = [];
	let line = 1;
	let counted = 0;
	for (const match of source.matchAll(TOKEN)) {
		line += countNewlines(source.slice(counted, match.index));
		counted = match.index;
		if (!match[0].startsWith("/")) continue;
		match[0].split("\n").forEach((text, offset) => {
			lines.push({ line: line + offset, text });
		});
	}
	return lines;
}

function countNewlines(text: string): number {
	return text.split("\n").length - 1;
}

function scan(path: string): Offence[] {
	return commentLines(readFileSync(path, "utf8"))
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
