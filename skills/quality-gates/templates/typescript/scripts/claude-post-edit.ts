/**
 * Optional Claude Code `PostToolUse` hook: format and lint the file the agent just edited, so
 * it hears about a finding now and not at commit time, many edits later. Formatter and linter
 * only; types, tests and metrics stay in the git hooks and CI.
 *
 * Claude Code sends the tool call as JSON on stdin. Exit codes follow its hook contract:
 * 0 is silent (clean, fixed, not our file, or Biome is not installed or cannot start), 2 feeds
 * stderr back to the agent (findings that `biome check --write` could not fix), and 1 shows
 * stderr to the person without stopping the agent (the payload could not be read).
 *
 * The agent acts on what stderr says, so Node runs with `--no-warnings`, here and in the
 * settings fragment: without it, Node tells the agent to edit a package.json with no "type".
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { extname, isAbsolute, join, relative, resolve } from "node:path";

/** The project is the folder above `scripts/`, wherever the agent's shell happens to be. */
const ROOT = join(import.meta.dirname, "..");
const EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".json", ".css"]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function editedPath(payload: unknown): string | undefined {
	const input = isRecord(payload) ? payload.tool_input : undefined;
	const path = isRecord(input) ? input.file_path : undefined;
	return typeof path === "string" ? path : undefined;
}

/** The edited file relative to the project; undefined when it is not one Biome should see. */
function sourceFile(path: string): string | undefined {
	const full = resolve(ROOT, path);
	if (!EXTENSIONS.has(extname(full)) || !existsSync(full)) return undefined;
	const file = relative(ROOT, realpathSync(full));
	return file.startsWith("..") || isAbsolute(file) ? undefined : file;
}

/** Biome's own launcher, run with this Node, so any package manager's install works. */
function biomeLauncher(): string | undefined {
	try {
		return createRequire(join(ROOT, "package.json")).resolve(
			"@biomejs/biome/bin/biome",
		);
	} catch {
		return undefined;
	}
}

function runBiome(launcher: string, ...args: string[]) {
	return spawnSync(process.execPath, ["--no-warnings", launcher, ...args], {
		cwd: ROOT,
		encoding: "utf8",
	});
}

function skipBiome(): number {
	console.error(
		"claude-post-edit: biome is not installed or cannot start; skipped",
	);
	return 0;
}

function main(): number {
	let payload: unknown;
	try {
		payload = JSON.parse(readFileSync(0, "utf8"));
	} catch (error) {
		console.error(`claude-post-edit: cannot read the hook payload (${error})`);
		return 1;
	}
	const path = editedPath(payload);
	const file = path === undefined ? undefined : sourceFile(path);
	if (file === undefined) return 0;

	const biome = biomeLauncher();
	if (biome === undefined) return skipBiome();
	// The two flags keep a file biome.json ignores from counting as an error.
	const flags = ["--no-errors-on-unmatched", "--files-ignore-unknown=true"];
	const result = runBiome(biome, "check", "--write", ...flags, "--", file);
	if (result.status === 0) return 0;
	// The launcher also fails when the binary for this platform is missing (node_modules from
	// another OS, or no optional dependencies). That is not a finding.
	if (runBiome(biome, "--version").status !== 0) return skipBiome();
	console.error(`claude-post-edit: fix what biome check reports in ${file}:`);
	console.error(`${result.stdout}${result.stderr}`.trim());
	return 2;
}

process.exitCode = main();
