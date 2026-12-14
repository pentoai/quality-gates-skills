/**
 * New dependency gate: list the dependencies a pull request adds to any package.json and fail
 * when one is not on the npm registry or is not pinned to an exact version. Agents sometimes
 * add a package that does not exist (a hallucinated name) or a loose range (`^1.2.0`, `*`,
 * `latest`); the templates pin every dependency exactly (`pnpm add -E`).
 *
 * Usage: node scripts/new-deps.ts --base <ref> [--registry <url>]
 *
 * It compares `dependencies`, `devDependencies` and `optionalDependencies` of every
 * package.json the pull request changes (`git diff <base>...HEAD`) with the same file on the
 * merge base. A name that was not there is added; a changed version of an existing dependency
 * is not. `peerDependencies` are ranges by design and are left out, and so is a `workspace:`
 * package. Each added dependency must have an exact version (`1.2.3`, or `npm:name@1.2.3` for
 * an alias) that exists on the registry (`--registry`, default https://registry.npmjs.org).
 * A git, file, link or URL dependency is not pinned to a registry version and fails.
 *
 * With no dependency added it prints one line and exits 0. Otherwise it prints a table (also
 * written to the GitHub job summary) and exits 1 when a row fails. A script absent on the base
 * passes with a notice (first adoption: the pull request that adds the gates adds the tools).
 * Exit 2 means the base ref, git, a package.json or the registry could not be read: never a
 * silent pass.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const SCRIPT = "scripts/new-deps.ts";
const SECTIONS = [
	"dependencies",
	"devDependencies",
	"optionalDependencies",
] as const;
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const SKIPPED_DIRS = /(?:^|\/)(?:node_modules|\.agents|\.claude)\//;

class NewDepsError extends Error {}

type Added = { manifest: string; section: string; name: string; spec: string };
type Row = Added & { registry: string; pinned: string; ok: boolean };
type Lookup = "found" | "no such package" | "no such version";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function git(args: string[]) {
	return spawnSync("git", args, {
		encoding: "utf8",
		maxBuffer: 256 * 1024 * 1024,
	});
}

function mergeBase(base: string): string {
	const result = git(["merge-base", base, "HEAD"]);
	if (result.error || result.status !== 0)
		throw new NewDepsError(
			`base ref ${base} cannot be read; fetch it first (actions/checkout fetch-depth: 0)`,
		);
	return result.stdout.trim();
}

function onBase(base: string, path: string): boolean {
	return git(["cat-file", "-e", `${base}:./${path}`]).status === 0;
}

/** Every package.json the pull request adds or changes, outside installed and agent folders. */
function changedManifests(base: string): string[] {
	const result = git([
		"diff",
		"--name-only",
		"-z",
		"--diff-filter=ACMR",
		`${base}...HEAD`,
	]);
	if (result.error || result.status !== 0)
		throw new NewDepsError(`git diff against ${base} failed`);
	return result.stdout
		.split("\0")
		.filter(
			(path) =>
				(path === "package.json" || path.endsWith("/package.json")) &&
				!SKIPPED_DIRS.test(path),
		);
}

/** Name to version spec, across the checked sections of one package.json at `ref`. */
function dependencies(ref: string, path: string): Map<string, Added> {
	const found = new Map<string, Added>();
	const result = git(["show", `${ref}:./${path}`]);
	if (result.status !== 0) return found;
	let parsed: unknown;
	try {
		parsed = JSON.parse(result.stdout);
	} catch {
		throw new NewDepsError(`${path} at ${ref}: not valid JSON`);
	}
	if (!isRecord(parsed)) return found;
	for (const section of SECTIONS) {
		const entries = parsed[section];
		if (!isRecord(entries)) continue;
		for (const [name, spec] of Object.entries(entries))
			found.set(name, { manifest: path, section, name, spec: String(spec) });
	}
	return found;
}

function added(base: string): Added[] {
	const found: Added[] = [];
	for (const manifest of changedManifests(base)) {
		const before = dependencies(base, manifest);
		for (const [name, dep] of dependencies("HEAD", manifest))
			if (!before.has(name)) found.push(dep);
	}
	return found;
}

/** The registry name and version a spec asks for: an `npm:name@version` alias, or the spec. */
function target(name: string, spec: string): { name: string; version: string } {
	const alias = /^npm:(@?[^@]+)@(.+)$/.exec(spec);
	return alias
		? { name: alias[1] ?? name, version: alias[2] ?? "" }
		: { name, version: spec };
}

async function lookup(
	registry: string,
	name: string,
	version?: string,
): Promise<Lookup> {
	const url = `${registry.replace(/\/+$/, "")}/${name.replace("/", "%2f")}`;
	let response: Response;
	try {
		response = await fetch(url, {
			headers: { accept: "application/vnd.npm.install-v1+json" },
		});
	} catch (error) {
		throw new NewDepsError(`${url} cannot be reached (${String(error)})`);
	}
	if (response.status === 404) return "no such package";
	if (!response.ok)
		throw new NewDepsError(`${url} answered HTTP ${response.status}`);
	const body: unknown = await response.json();
	const versions = isRecord(body) ? body.versions : undefined;
	if (version === undefined) return "found";
	return isRecord(versions) && version in versions
		? "found"
		: "no such version";
}

async function check(dep: Added, registry: string): Promise<Row> {
	if (dep.spec.startsWith("workspace:"))
		return { ...dep, registry: "workspace", pinned: "workspace", ok: true };
	const { name, version } = target(dep.name, dep.spec);
	const exact = EXACT.test(version);
	const local = /^(?:file:|link:|git|github:|https?:|[^@:]+\/)/.test(dep.spec);
	const found = local
		? "not a registry package"
		: await lookup(registry, name, exact ? version : undefined);
	const pinned = exact ? "yes" : "no (use an exact version)";
	return { ...dep, registry: found, pinned, ok: found === "found" && exact };
}

function table(rows: Row[]): string[] {
	const header = [
		"Package",
		"Spec",
		"Manifest",
		"Section",
		"Registry",
		"Pinned",
		"Result",
	];
	const cells = rows.map((row) => [
		row.name,
		row.spec,
		row.manifest,
		row.section,
		row.registry,
		row.pinned,
		row.ok ? "ok" : "FAIL",
	]);
	const line = (values: string[]) => `| ${values.join(" | ")} |`;
	return [line(header), line(header.map(() => "---")), ...cells.map(line)];
}

function parseArgs(argv: string[]): { base: string; registry: string } {
	const value = (flag: string) => {
		const at = argv.indexOf(flag);
		return at >= 0 ? argv[at + 1] : undefined;
	};
	const base = value("--base");
	if (!base || base.startsWith("--"))
		throw new NewDepsError(
			"no base ref; usage: node scripts/new-deps.ts --base <ref> [--registry <url>]",
		);
	return {
		base,
		registry: value("--registry") ?? "https://registry.npmjs.org",
	};
}

function summarize(lines: string[]): void {
	const summary = process.env.GITHUB_STEP_SUMMARY;
	if (summary)
		appendFileSync(summary, `### New dependencies\n\n${lines.join("\n")}\n`);
}

async function main(argv: string[]): Promise<number> {
	const { base, registry } = parseArgs(argv);
	const from = mergeBase(base);
	if (!onBase(from, SCRIPT)) {
		console.log(
			`new-deps: ${SCRIPT} is not on ${base}; first adoption, nothing to compare.`,
		);
		return 0;
	}
	const deps = added(from);
	if (deps.length === 0) {
		console.log("new-deps: no dependencies added.");
		return 0;
	}
	const rows = await Promise.all(deps.map((dep) => check(dep, registry)));
	const lines = table(rows);
	summarize(lines);
	const failed = rows.filter((row) => !row.ok).length;
	if (failed === 0) {
		console.log(`new-deps: ${rows.length} dependency(ies) added, all ok.`);
		for (const line of lines) console.log(line);
		return 0;
	}
	console.error(
		`new-deps: ${failed} of ${rows.length} added dependency(ies) failed.`,
	);
	for (const line of lines) console.error(line);
	console.error(
		"Remove a package the registry does not have and use the real one (check its name on npmjs.com). Pin each added dependency exactly with `pnpm add -E name@x.y.z`; never use a range, a tag, a git or file dependency to pass.",
	);
	return 1;
}

try {
	process.exitCode = await main(process.argv.slice(2));
} catch (error) {
	if (!(error instanceof NewDepsError)) throw error;
	console.error(`new-deps: ${error.message}`);
	process.exitCode = 2;
}
