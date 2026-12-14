/**
 * Tests for both templates' new dependency gates: scripts/new-deps.ts (TypeScript) and
 * scripts/check_new_deps.py (Python). Each runs in a temp git repo whose base commit holds the
 * scripts and a manifest; the pull request is the commits after it. The registry is a stub
 * HTTP server on 127.0.0.1, passed with --registry / --index-url, so no test needs the network.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, test } from "node:test";

const templates = join(
	import.meta.dirname,
	"../skills/quality-gates/templates",
);
const roots: string[] = [];

/** What the stub registry knows: package name to its published versions. */
const published: Record<string, string[]> = {
	"left-pad": ["1.2.0", "1.3.0"],
	"@scope/tool": ["2.0.0"],
	requests: ["2.32.3", "2.32.4"],
	"typing-extensions": ["4.12.0"],
};
let requests = 0;
let server: Server;
let registry = "";

before(async () => {
	server = createServer((request, response) => {
		requests += 1;
		const path = decodeURIComponent(request.url ?? "/");
		const name = path.replace(/^\/|\/$/g, "");
		const versions = published[name];
		if (!versions) {
			response.writeHead(404).end("not found");
			return;
		}
		const npm = request.headers.accept?.includes("npm") ?? false;
		const body = npm
			? { name, versions: Object.fromEntries(versions.map((v) => [v, {}])) }
			: { name, versions };
		response.writeHead(200, { "content-type": "application/json" });
		response.end(JSON.stringify(body));
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	registry = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
	server.close();
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

type Gate = {
	name: string;
	manifest: string;
	command: string[];
	registryFlag: string;
	render: (deps: Record<string, string>) => string;
	valid: [string, string];
	scoped: [string, string];
	loose: string[];
};

const gates: Gate[] = [
	{
		name: "typescript",
		manifest: "package.json",
		command: [process.execPath, "scripts/new-deps.ts"],
		registryFlag: "--registry",
		render: (deps) =>
			`${JSON.stringify(
				{
					name: "app",
					private: true,
					type: "module",
					dependencies: deps,
				},
				null,
				"\t",
			)}\n`,
		valid: ["left-pad", "1.3.0"],
		scoped: ["@scope/tool", "2.0.0"],
		loose: ["^1.3.0", "*", "latest", "github:someone/left-pad"],
	},
	{
		name: "python",
		manifest: "pyproject.toml",
		command: ["python3", "scripts/check_new_deps.py"],
		registryFlag: "--index-url",
		render: (deps) =>
			[
				"[project]",
				'name = "app"',
				'version = "0.1.0"',
				"dependencies = [",
				...Object.entries(deps).map(([name, spec]) => `  "${name}${spec}",`),
				"]",
				"",
			].join("\n"),
		valid: ["requests", "==2.32.4"],
		scoped: ["Typing_Extensions", "==4.12.0"],
		loose: [
			">=2.32",
			"~=2.32.4",
			"==2.*",
			"",
			" @ git+https://github.com/psf/requests",
		],
	},
];

function git(root: string, ...args: string[]): void {
	const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
	assert.equal(result.status, 0, result.stderr);
}

function write(root: string, path: string, text: string): void {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
}

function commit(root: string, message: string): void {
	git(root, "add", "-A");
	git(root, "commit", "-q", "-m", message);
}

/** A repo whose `base` branch has the scripts (unless `withScripts` is false) and a manifest. */
function repo(
	gate: Gate,
	deps: Record<string, string> = {},
	withScripts = true,
): string {
	const root = mkdtempSync(join(tmpdir(), `new-deps-${gate.name}-`));
	roots.push(root);
	git(root, "init", "-q", "-b", "base");
	git(root, "config", "user.email", "test@example.com");
	git(root, "config", "user.name", "Test");
	if (withScripts)
		cpSync(join(templates, gate.name, "scripts"), join(root, "scripts"), {
			recursive: true,
		});
	write(root, gate.manifest, gate.render(deps));
	commit(root, "Base");
	git(root, "checkout", "-q", "-b", "change");
	return root;
}

function change(
	gate: Gate,
	root: string,
	deps: Record<string, string>,
	path = gate.manifest,
): void {
	write(root, path, gate.render(deps));
	commit(root, "Change dependencies");
}

/** Run the gate without blocking the event loop, so the stub registry can answer. */
async function run(gate: Gate, root: string, url = registry) {
	const [bin = "", ...rest] = gate.command;
	const env: NodeJS.ProcessEnv = { ...process.env, GITHUB_STEP_SUMMARY: "" };
	for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"])
		delete env[key];
	const child = spawn(
		bin,
		[...rest, "--base", "base", gate.registryFlag, url],
		{ cwd: root, env },
	);
	let out = "";
	child.stdout.on("data", (chunk) => {
		out += String(chunk);
	});
	child.stderr.on("data", (chunk) => {
		out += String(chunk);
	});
	const status = await new Promise<number | null>((done) =>
		child.on("close", done),
	);
	return { status, out };
}

for (const gate of gates) {
	describe(`${gate.name} new-deps`, () => {
		const [name, pin] = gate.valid;

		test("no dependency change passes with one quiet line and no lookup", async () => {
			const root = repo(gate, { [name]: pin });
			write(root, "README.md", "docs\n");
			commit(root, "Docs only");
			const seen = requests;
			const { status, out } = await run(gate, root);
			assert.equal(status, 0, out);
			assert.equal(out, "new-deps: no dependencies added.\n");
			assert.equal(requests, seen);
		});

		test("a valid pinned package passes and is listed in the table", async () => {
			const root = repo(gate);
			change(gate, root, { [name]: pin });
			const { status, out } = await run(gate, root);
			assert.equal(status, 0, out);
			assert.match(out, /1 dependency\(ies\) added, all ok/);
			assert.match(out, /^\| Package \| Spec \| Manifest \| Section \|/m);
			assert.match(
				out,
				new RegExp(`^\\| ${name} \\|.*\\| found \\| yes \\| ok \\|$`, "m"),
			);
		});

		test("a package the registry does not have fails", async () => {
			const root = repo(gate);
			change(gate, root, { [name]: pin, "hallucinated-helper": pin });
			const { status, out } = await run(gate, root);
			assert.equal(status, 1, out);
			assert.match(out, /1 of 2 added dependency\(ies\) failed/);
			assert.match(
				out,
				/^\| hallucinated-helper \|.*\| no such package \| yes \| FAIL \|$/m,
			);
			assert.match(out, new RegExp(`^\\| ${name} \\|.*\\| ok \\|$`, "m"));
		});

		test("a pinned version the registry does not have fails", async () => {
			const root = repo(gate);
			change(gate, root, { [name]: pin.replace(/\d+$/, "99") });
			const { status, out } = await run(gate, root);
			assert.equal(status, 1, out);
			assert.match(out, /\| no such version \| yes \| FAIL \|/);
		});

		for (const loose of gate.loose)
			test(`an unpinned spec (${JSON.stringify(loose)}) fails`, async () => {
				const root = repo(gate);
				change(gate, root, { [name]: loose });
				const { status, out } = await run(gate, root);
				assert.equal(status, 1, out);
				assert.match(out, /\| no \(use [^)]+\) \| FAIL \|/);
			});

		test("a dependency already on the base is not listed", async () => {
			const root = repo(gate, { [name]: ">=1" });
			change(gate, root, { [name]: ">=1", [gate.scoped[0]]: gate.scoped[1] });
			const { status, out } = await run(gate, root);
			assert.equal(status, 0, out);
			assert.doesNotMatch(out, new RegExp(`^\\| ${name} \\|`, "m"));
			assert.match(out, /1 dependency\(ies\) added, all ok/);
		});

		test("a manifest new in a subfolder counts every dependency as added", async () => {
			const root = repo(gate);
			change(
				gate,
				root,
				{ "hallucinated-helper": pin },
				`packages/api/${gate.manifest}`,
			);
			const { status, out } = await run(gate, root);
			assert.equal(status, 1, out);
			assert.match(
				out,
				new RegExp(`packages/api/${gate.manifest.replace(".", "\\.")}`),
			);
		});

		test("scripts absent on the base pass with a notice (first adoption)", async () => {
			const root = repo(gate, {}, false);
			cpSync(join(templates, gate.name, "scripts"), join(root, "scripts"), {
				recursive: true,
			});
			change(gate, root, { "hallucinated-helper": "*" });
			const { status, out } = await run(gate, root);
			assert.equal(status, 0, out);
			assert.match(out, /is not on base; first adoption/);
		});

		test("an unreachable registry exits 2, never a silent pass", async () => {
			const root = repo(gate);
			change(gate, root, { [name]: pin });
			const { status, out } = await run(gate, root, "http://127.0.0.1:9");
			assert.equal(status, 2, out);
			assert.match(out, /new-deps: http:\/\/127\.0\.0\.1:9\/.* cannot be/);
		});
	});
}

test("typescript: a workspace package is not looked up and passes", async () => {
	const [gate] = gates;
	assert.ok(gate);
	const root = repo(gate);
	change(gate, root, { "@app/shared": "workspace:*" });
	const { status, out } = await run(gate, root);
	assert.equal(status, 0, out);
	assert.match(
		out,
		/\| @app\/shared \| workspace:\* \|.*\| workspace \| workspace \| ok \|/,
	);
});

test("python: an added name that only differs in case or separators is not new", async () => {
	const gate = gates[1];
	assert.ok(gate);
	const root = repo(gate, { "typing-extensions": ">=4" });
	change(gate, root, { Typing_Extensions: ">=4" });
	const { status, out } = await run(gate, root);
	assert.equal(status, 0, out);
	assert.equal(out, "new-deps: no dependencies added.\n");
});
