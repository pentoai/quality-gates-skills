/**
 * TS directive gate: Biome refuses `@ts-ignore` (`noTsIgnore`) but has no rule for the other
 * two ways to silence the type checker, so this script refuses them:
 * - `@ts-nocheck`, which turns type checking off for the whole file;
 * - `@ts-expect-error` with no description after it. Write why the error is expected, at
 *   least 3 characters, as in `// @ts-expect-error the SDK types omit 'retry'`.
 *
 * It reads every TypeScript file git knows (tracked, plus untracked files that are not
 * ignored), outside agent folders and `_generated` folders, and looks at comments that start a
 * line. Exit 1 prints `path:line` for each offence; exit 2 means git could not be read.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const PATHSPECS = ["*.ts", "*.tsx", "*.mts", "*.cts"];
const SKIPPED_FOLDERS = new Set([
	".agents",
	".claude",
	"_generated",
	"node_modules",
]);
const MIN_DESCRIPTION = 3;
const DIRECTIVE =
	/^\s*\/(?:\/+|\*+)\s*@ts-(nocheck|expect-error)(?![\w-])(.*)$/;

type Offence = { path: string; line: number; message: string };

class GitError extends Error {}

function typescriptFiles(): string[] {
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
	const paths = new Set(listed.stdout.split("\0"));
	return [...paths]
		.filter((path) => path !== "" && existsSync(path))
		.filter(
			(path) => !path.split("/").some((part) => SKIPPED_FOLDERS.has(part)),
		)
		.sort();
}

/** The text after the directive, without a closing `*\/` or a leading `:` or `-`. */
function description(rest: string): string {
	return rest
		.replace(/\*+\/.*$/, "")
		.replace(/^[\s:-]+/, "")
		.trim();
}

function offenceIn(text: string): string | undefined {
	const match = DIRECTIVE.exec(text);
	if (!match) return undefined;
	if (match[1] === "nocheck") {
		return "@ts-nocheck turns off type checking for the whole file; fix the types instead";
	}
	if (description(match[2] ?? "").length < MIN_DESCRIPTION) {
		return "@ts-expect-error has no description; say why the error is expected";
	}
	return undefined;
}

function scan(path: string): Offence[] {
	const offences: Offence[] = [];
	readFileSync(path, "utf8")
		.split("\n")
		.forEach((text, index) => {
			const message = offenceIn(text);
			if (message) offences.push({ path, line: index + 1, message });
		});
	return offences;
}

function main(): number {
	const files = typescriptFiles();
	const offences = files.flatMap(scan);
	if (offences.length === 0) {
		console.log(
			`ts-directives: ${files.length} file(s) checked, no @ts-nocheck or undescribed @ts-expect-error.`,
		);
		return 0;
	}
	console.error(`ts-directives: ${offences.length} directive(s) refused:`);
	for (const { path, line, message } of offences) {
		console.error(`  ${path}:${line}: ${message}`);
	}
	console.error(
		"Fix the type error. Where it is truly expected, keep @ts-expect-error and add a description.",
	);
	return 1;
}

try {
	process.exitCode = main();
} catch (error) {
	if (!(error instanceof GitError)) throw error;
	console.error(`ts-directives: ${error.message}`);
	process.exitCode = 2;
}
