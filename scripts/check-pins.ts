/**
 * Report which pins in the templates and this repo's workflows are older than the latest
 * release. Maintainer tool:
 * it is not part of `pnpm check` or CI, because the answer changes without any commit.
 * Run `pnpm pins [--strict]`. It always exits 0 unless `--strict` is set, and then it exits
 * 1 when a row is outdated or unknown.
 *
 * Covers npm devDependencies in `package-fragment.json` and
 * `mutation-package-fragment.json`, jscpd, the cccc version, the gitleaks version
 * (`GITLEAKS_VERSION` in the hooks and verify.yml), the tools `uvx` runs in the verify.yml
 * templates (`pip-audit==x.y.z`, `diff-cover==x.y.z`, looked up on PyPI)
 * and GitHub Actions pinned by SHA. A gitleaks, pip-audit or diff-cover pin that is not an
 * exact version (a tag such as `latest` or `v8`, or no version) is `unparsed`. Other Python package pins (ruff, mypy, pre-commit revs)
 * are out of scope. For cccc
 * and gitleaks it compares versions only; it does not check the checksum.
 * Set GITHUB_TOKEN to look up actions, cccc and gitleaks without hitting the anonymous rate
 * limit.
 */
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

export type Kind = "npm" | "pypi" | "action" | "cccc" | "gitleaks";

export type Pin = {
	name: string;
	kind: Kind;
	file: string;
	line: number;
	version: string;
};

export type Unparsed = { file: string; line: number; text: string };

export type Row = {
	pin: string;
	where: string;
	pinned: string;
	latest: string;
	status: string;
};

const semver = /^\d+\.\d+\.\d+$/;
const actionLine =
	/uses:\s*([\w.-]+\/[\w.-]+(?:\/[\w./-]+)?)@[0-9a-f]{40}\s+#\s*v?(\d+(?:\.\d+){0,2})\s*$/;
const rateLimited = "rate-limited/no token";
const releaseRepos: Record<string, string> = {
	cccc: "moznion/cccc",
	gitleaks: "gitleaks/gitleaks",
};

class RateLimitError extends Error {}

function walk(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		return entry.isDirectory() ? walk(path) : [path];
	});
}

type Parsed = Pin | Unparsed | null;

function parseAction(file: string, line: number, text: string): Parsed {
	const at = { file, line };
	if (/uses:\s*\.\//.test(text)) return null;
	const match = actionLine.exec(text);
	if (!match?.[1] || !match[2]) return { ...at, text };
	const repo = match[1].split("/").slice(0, 2).join("/");
	return { ...at, name: repo, kind: "action", version: match[2] };
}

function parseJscpd(file: string, line: number, text: string): Parsed {
	const match = /jscpd@(\d+\.\d+\.\d+)(?![\w.])/.exec(text);
	if (!match?.[1]) return { file, line, text };
	return { file, line, name: "jscpd", kind: "npm", version: match[1] };
}

function parseCccc(file: string, line: number, text: string): Parsed {
	const match = /^const version = "([^"]*)";/.exec(text);
	if (!match) return null;
	if (!semver.test(match[1] ?? "")) return { file, line, text };
	return { file, line, name: "cccc", kind: "cccc", version: match[1] ?? "" };
}

/** `GITLEAKS_VERSION=x.y.z` (shell) or `GITLEAKS_VERSION: x.y.z` (YAML env); uses are skipped. */
function parseGitleaks(file: string, line: number, text: string): Parsed {
	const match = /\bGITLEAKS_VERSION(?:=|:\s*)"?([^"\s]*)"?\s*$/.exec(text);
	if (!match) return null;
	if (!semver.test(match[1] ?? "")) return { file, line, text };
	return {
		file,
		line,
		name: "gitleaks",
		kind: "gitleaks",
		version: match[1] ?? "",
	};
}

/** The PyPI tools the verify.yml templates run through `uvx`, pinned with `==`. */
const UVX_TOOLS = ["pip-audit", "diff-cover"];
const uvxTool = new RegExp(
	`\\b(${UVX_TOOLS.join("|")})[=@]|\\buvx\\b.*\\b(${UVX_TOOLS.join("|")})\\b`,
);

/** `<tool>==x.y.z` (`uvx --from`); `<tool>@latest` or a bare `uvx <tool>` is unparsed. */
function parseUvxTool(file: string, line: number, text: string): Parsed {
	const match = /\b([\w-]+)==(\d+\.\d+\.\d+)(?![\w.])/.exec(text);
	if (!match?.[1] || !match[2] || !UVX_TOOLS.includes(match[1]))
		return { file, line, text };
	return { file, line, name: match[1], kind: "pypi", version: match[2] };
}

function parseDevDependency(file: string, line: number, text: string): Parsed {
	const match = /^\s*"([^"]+)":\s*"([^"]*)"/.exec(text);
	if (!match?.[1] || !semver.test(match[2] ?? "")) return { file, line, text };
	return { file, line, name: match[1], kind: "npm", version: match[2] ?? "" };
}

/** Read one file's pins. A line that looks like a pin but cannot be read is `Unparsed`. */
export function parsePins(
	file: string,
	content: string,
): Array<Pin | Unparsed> {
	const found: Array<Pin | Unparsed> = [];
	let inDevDeps = false;
	content.split("\n").forEach((text, index) => {
		const line = index + 1;
		let parsed: Parsed = null;
		if (/\buses:/.test(text)) parsed = parseAction(file, line, text);
		else if (/jscpd@/.test(text)) parsed = parseJscpd(file, line, text);
		else if (/\bGITLEAKS_VERSION\b/.test(text))
			parsed = parseGitleaks(file, line, text);
		else if (uvxTool.test(text)) parsed = parseUvxTool(file, line, text);
		else if (basename(file) === "cccc-install.ts")
			parsed = parseCccc(file, line, text);
		else if (basename(file).endsWith("package-fragment.json")) {
			if (/"devDependencies"\s*:/.test(text)) inDevDeps = true;
			else if (inDevDeps && /^\s*}/.test(text)) inDevDeps = false;
			else if (inDevDeps) parsed = parseDevDependency(file, line, text);
		}
		if (parsed) found.push(parsed);
	});
	return found;
}

export function isPin(item: Pin | Unparsed): item is Pin {
	return "kind" in item;
}

function numbers(version: string): number[] | null {
	const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(version);
	if (!match) return null;
	return [match[1], match[2], match[3]].map((part) => Number(part ?? 0));
}

/** True when `latest` is newer than `pinned`. Compares only as many parts as `pinned` has. */
export function isNewer(latest: string, pinned: string): boolean | null {
	const a = numbers(latest);
	const b = numbers(pinned);
	if (!a || !b) return null;
	const parts = Math.max(pinned.split(".").length, 1);
	for (let i = 0; i < Math.min(parts, 3); i++) {
		if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
	}
	return false;
}

export type Env = { fetch: typeof fetch; token: string | undefined };

async function getJson(
	env: Env,
	url: string,
	github: boolean,
): Promise<unknown> {
	const headers: Record<string, string> = { accept: "application/json" };
	if (github && env.token) headers.authorization = `Bearer ${env.token}`;
	const response = await env.fetch(url, { headers });
	const exhausted = response.headers?.get("x-ratelimit-remaining") === "0";
	if (response.status === 429 || (response.status === 403 && exhausted)) {
		throw new RateLimitError(rateLimited);
	}
	if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
	return response.json();
}

function field(value: unknown, key: string): string {
	const found = (value as Record<string, unknown> | null)?.[key];
	if (typeof found !== "string") throw new Error(`no "${key}" in the response`);
	return found;
}

export async function latestVersion(pin: Pin, env: Env): Promise<string> {
	if (pin.kind === "npm") {
		const url = `https://registry.npmjs.org/${pin.name.replace("/", "%2F")}/latest`;
		return field(await getJson(env, url, false), "version");
	}
	if (pin.kind === "pypi") {
		const url = `https://pypi.org/pypi/${pin.name}/json`;
		const body = await getJson(env, url, false);
		return field((body as { info?: unknown } | null)?.info, "version");
	}
	if (pin.kind === "action" && !env.token)
		throw new RateLimitError(rateLimited);
	const repo = releaseRepos[pin.kind] ?? pin.name;
	const url = `https://api.github.com/repos/${repo}/releases/latest`;
	return field(await getJson(env, url, true), "tag_name").replace(/^v/, "");
}

export async function checkPin(
	pin: Pin,
	env: Env,
	cache: Map<string, Promise<string>>,
): Promise<Row> {
	const row = {
		pin: pin.name,
		where: `${pin.file}:${pin.line}`,
		pinned: pin.version,
		latest: "-",
	};
	const key = `${pin.kind}:${pin.name}`;
	if (!cache.has(key)) cache.set(key, latestVersion(pin, env));
	try {
		const latest = await (cache.get(key) as Promise<string>);
		const newer = isNewer(latest, pin.version);
		if (newer === null)
			return { ...row, latest, status: "unknown (version not comparable)" };
		return { ...row, latest, status: newer ? "outdated" : "ok" };
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		return { ...row, status: `unknown (${reason})` };
	}
}

export function unparsedRow(item: Unparsed): Row {
	const where = `${item.file}:${item.line}`;
	return {
		pin: item.text.trim(),
		where,
		pinned: "-",
		latest: "-",
		status: "unparsed",
	};
}

export function formatTable(rows: Row[]): string {
	const head = {
		pin: "pin",
		where: "file:line",
		pinned: "pinned",
		latest: "latest",
		status: "status",
	};
	const all = [head, ...rows];
	const keys = ["pin", "where", "pinned", "latest", "status"] as const;
	const widths = keys.map((key) =>
		Math.max(...all.map((row) => row[key].length)),
	);
	return all
		.map((row) =>
			keys
				.map((key, i) => row[key].padEnd(widths[i] ?? 0))
				.join("  ")
				.trimEnd(),
		)
		.join("\n");
}

/** Where `pnpm pins` and the pins workflow look: the templates and this repo's workflows. */
export const pinRoots = ["skills/quality-gates/templates", ".github/workflows"];

export async function collectRows(roots: string[], env: Env): Promise<Row[]> {
	const items = roots
		.flatMap(walk)
		.flatMap((file) => parsePins(file, readFileSync(file, "utf8")));
	const cache = new Map<string, Promise<string>>();
	return Promise.all(
		items.map((item) =>
			isPin(item) ? checkPin(item, env, cache) : unparsedRow(item),
		),
	);
}

export function exitCode(rows: Row[], strict: boolean): number {
	if (!strict) return 0;
	return rows.some(
		(row) => row.status === "outdated" || row.status.startsWith("unknown"),
	)
		? 1
		: 0;
}

export async function run(
	args: string[],
	roots: string[],
	env: Env,
): Promise<number> {
	const rows = await collectRows(roots, env);
	console.log(formatTable(rows));
	return exitCode(rows, args.includes("--strict"));
}

if (process.argv[1] === import.meta.filename) {
	const env = { fetch, token: process.env.GITHUB_TOKEN || undefined };
	process.exitCode = await run(process.argv.slice(2), pinRoots, env);
}
