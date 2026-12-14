/**
 * Tests for the pin report. `fetch` is stubbed, so nothing touches the network.
 */
import assert from "node:assert/strict";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { after, describe, test } from "node:test";
import {
	type Env,
	exitCode,
	isPin,
	type Pin,
	parsePins,
	pinRoots,
	run,
} from "./check-pins.ts";

const templates = resolve(
	import.meta.dirname,
	"../skills/quality-gates/templates",
);
const repo = resolve(import.meta.dirname, "..");
const gitleaksFiles = [
	"python/.pre-commit-config.yaml",
	"python/github/workflows/verify.yml",
	"typescript/github/workflows/verify.yml",
	"typescript/husky/pre-commit",
];
const sha = "3d3c42e5aac5ba805825da76410c181273ba90b1";
const root = mkdtempSync(join(tmpdir(), "pins-"));
after(() => rmSync(root, { recursive: true, force: true }));

function project(files: Record<string, string>): string {
	const dir = mkdtempSync(join(root, "t-"));
	for (const [name, content] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, name)), { recursive: true });
		writeFileSync(join(dir, name), content);
	}
	return dir;
}

const fragment = (deps: string) =>
	`{\n\t"scripts": {},\n\t"devDependencies": {\n${deps}\n\t}\n}\n`;

function stub(
	latest: Record<string, string>,
	fail: string[] = [],
): typeof fetch {
	return (async (url: string) => {
		if (fail.some((part) => url.includes(part)))
			throw new Error("network down");
		const hit = Object.entries(latest).find(([part]) => url.includes(part));
		if (!hit) return new Response("{}", { status: 404 });
		return Response.json({ version: hit[1], tag_name: `v${hit[1]}` });
	}) as typeof fetch;
}

async function report(dir: string, env: Env, args: string[] = []) {
	const lines: string[] = [];
	const log = console.log;
	console.log = (text: string) => lines.push(text);
	try {
		const code = await run(args, [dir], env);
		return { code, out: lines.join("\n") };
	} finally {
		console.log = log;
	}
}

const rowFor = (out: string, pin: string) =>
	out.split("\n").find((l) => l.startsWith(pin));

describe("check-pins", () => {
	test("marks a pin outdated and shows file:line", async () => {
		const dir = project({
			"p/package-fragment.json": fragment('\t\t"foo": "1.0.0"'),
		});
		const { out, code } = await report(dir, {
			fetch: stub({ "/foo/": "1.2.0" }),
			token: undefined,
		});
		const row = rowFor(out, "foo") ?? "";
		assert.match(
			row,
			/package-fragment\.json:4\s+1\.0\.0\s+1\.2\.0\s+outdated/,
		);
		assert.equal(code, 0);
	});

	test("marks a current pin ok", async () => {
		const dir = project({
			"p/package-fragment.json": fragment('\t\t"foo": "1.2.0"'),
		});
		const { out } = await report(dir, {
			fetch: stub({ "/foo/": "1.2.0" }),
			token: undefined,
		});
		assert.match(rowFor(out, "foo") ?? "", /\bok$/);
	});

	test("one failed lookup is unknown with the reason; other rows still report", async () => {
		const dir = project({
			"p/package-fragment.json": fragment(
				'\t\t"foo": "1.0.0",\n\t\t"bar": "2.0.0"',
			),
		});
		const env = {
			fetch: stub({ "/foo/": "1.0.0", "/bar/": "3.0.0" }, ["/bar/"]),
			token: undefined,
		};
		const { out, code } = await report(dir, env);
		assert.match(rowFor(out, "bar") ?? "", /unknown \(network down\)/);
		assert.match(rowFor(out, "foo") ?? "", /\bok$/);
		assert.equal(code, 0);
	});

	test("action rows are unknown without a token", async () => {
		const dir = project({
			"p/github/workflows/verify.yml": `      - uses: actions/checkout@${sha} # v7.0.1\n`,
		});
		const { out, code } = await report(dir, {
			fetch: stub({}),
			token: undefined,
		});
		assert.match(
			rowFor(out, "actions/checkout") ?? "",
			/unknown \(rate-limited\/no token\)/,
		);
		assert.equal(code, 0);
	});

	test("action rows are unknown when GitHub rate-limits", async () => {
		const dir = project({
			"p/github/workflows/verify.yml": `      - uses: actions/checkout@${sha} # v7.0.1\n`,
		});
		const limited = (async () =>
			new Response("{}", {
				status: 403,
				headers: { "x-ratelimit-remaining": "0" },
			})) as typeof fetch;
		const { out } = await report(dir, { fetch: limited, token: "t" });
		assert.match(
			rowFor(out, "actions/checkout") ?? "",
			/unknown \(rate-limited\/no token\)/,
		);
	});

	test("an action with a token compares the release tag", async () => {
		const dir = project({
			"p/github/workflows/verify.yml": `      - uses: actions/checkout@${sha} # v7.0.1\n`,
		});
		const env = { fetch: stub({ "actions/checkout": "7.1.0" }), token: "t" };
		const { out } = await report(dir, env);
		assert.match(
			rowFor(out, "actions/checkout") ?? "",
			/verify\.yml:1\s+7\.0\.1\s+7\.1\.0\s+outdated/,
		);
	});

	test("cccc and jscpd pins are read", async () => {
		const dir = project({
			"p/scripts/cccc-install.ts": 'const x = 1;\nconst version = "1.8.4";\n',
			"p/.pre-commit-config.yaml": "deps: [jscpd@5.4.2]\n",
		});
		const env = {
			fetch: stub({ "moznion/cccc": "1.9.0", "/jscpd/": "5.4.2" }),
			token: undefined,
		};
		const { out } = await report(dir, env);
		assert.match(
			rowFor(out, "cccc") ?? "",
			/cccc-install\.ts:2\s+1\.8\.4\s+1\.9\.0\s+outdated/,
		);
		assert.match(rowFor(out, "jscpd") ?? "", /\bok$/);
	});

	test("lists a pin line it cannot read as unparsed with file:line", () => {
		const found = parsePins(
			"a/verify.yml",
			`x\n      - uses: actions/checkout@v4\n`,
		);
		assert.deepEqual(found, [
			{
				file: "a/verify.yml",
				line: 2,
				text: "      - uses: actions/checkout@v4",
			},
		]);
	});

	test("a range version in devDependencies is unparsed in the table", async () => {
		const dir = project({
			"p/package-fragment.json": fragment('\t\t"foo": "^1.0.0"'),
		});
		const { out } = await report(dir, { fetch: stub({}), token: undefined });
		assert.match(out, /package-fragment\.json:4\s+-\s+-\s+unparsed/);
	});

	test("--strict exits 1 on outdated or unknown rows only", async () => {
		const dir = project({
			"p/package-fragment.json": fragment('\t\t"foo": "1.0.0"'),
		});
		const old = { fetch: stub({ "/foo/": "2.0.0" }), token: undefined };
		const current = { fetch: stub({ "/foo/": "1.0.0" }), token: undefined };
		assert.equal((await report(dir, old, ["--strict"])).code, 1);
		assert.equal((await report(dir, current, ["--strict"])).code, 0);
		assert.equal(
			(await report(dir, { fetch: stub({}), token: undefined }, ["--strict"]))
				.code,
			1,
		);
		assert.equal(exitCode([], true), 0);
	});

	test("gitleaks pins are read from the hook and verify.yml and compared", async () => {
		const dir = project({
			"p/husky/pre-commit":
				'GITLEAKS_VERSION=8.30.1\nif [ "$found" != "$GITLEAKS_VERSION" ]; then\n',
			"p/github/workflows/verify.yml":
				"        env:\n          GITLEAKS_VERSION: 8.29.0\n          url: v$GITLEAKS_VERSION\n",
		});
		const env = { fetch: stub({ "gitleaks/gitleaks": "8.30.1" }), token: "t" };
		const { out } = await report(dir, env);
		const rows = out.split("\n").filter((l) => l.startsWith("gitleaks"));
		assert.equal(rows.length, 2, out);
		assert.match(out, /pre-commit:1\s+8\.30\.1\s+8\.30\.1\s+ok/);
		assert.match(out, /verify\.yml:2\s+8\.29\.0\s+8\.30\.1\s+outdated/);
	});

	test("a gitleaks pin replaced by a tag or floating version is unparsed", () => {
		for (const file of gitleaksFiles) {
			const content = readFileSync(join(templates, file), "utf8");
			for (const floating of ["latest", "v8", "8", "8.x", "v8.30.1", ""]) {
				const changed = content.replace(
					/(GITLEAKS_VERSION(?:=|: ))8\.30\.1/,
					`$1${floating}`,
				);
				assert.notEqual(changed, content, file);
				const found = parsePins(file, changed);
				assert.ok(
					found.some(
						(item) => !isPin(item) && /GITLEAKS_VERSION/.test(item.text),
					),
					`${file} with "${floating}" should be unparsed`,
				);
				assert.ok(
					!found.some((item) => isPin(item) && item.kind === "gitleaks"),
					`${file} with "${floating}" still reads as a gitleaks pin`,
				);
			}
		}
	});

	test("the real templates pin gitleaks to one exact version and parse cleanly", () => {
		const walk = (dir: string): string[] =>
			readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
				entry.isDirectory()
					? walk(join(dir, entry.name))
					: [join(dir, entry.name)],
			);
		const found = walk(templates).flatMap((file) =>
			parsePins(relative(templates, file), readFileSync(file, "utf8")),
		);
		assert.deepEqual(
			found.filter((item) => !isPin(item)),
			[],
			"no template pin is unparsed",
		);
		const gitleaks = found.filter(
			(item): item is Pin => isPin(item) && item.kind === "gitleaks",
		);
		assert.deepEqual(gitleaks.map((pin) => pin.file).sort(), gitleaksFiles);
		assert.equal(new Set(gitleaks.map((pin) => pin.version)).size, 1);
		const stryker = found.filter(
			(item): item is Pin =>
				isPin(item) &&
				item.file === "typescript/mutation-package-fragment.json",
		);
		assert.deepEqual(stryker.map((pin) => pin.name).sort(), [
			"@stryker-mutator/core",
			"@stryker-mutator/vitest-runner",
		]);
		assert.match(gitleaks[0]?.version ?? "", /^\d+\.\d+\.\d+$/);
	});

	test("the pip-audit pin is looked up on PyPI and compared", async () => {
		const dir = project({
			"p/github/workflows/verify.yml":
				"        run: |\n          uvx --from pip-audit==2.9.0 pip-audit --strict \\\n",
		});
		const pypi = (async (url: string) =>
			url === "https://pypi.org/pypi/pip-audit/json"
				? Response.json({ info: { version: "2.10.1" } })
				: new Response("{}", { status: 404 })) as typeof fetch;
		const { out } = await report(dir, { fetch: pypi, token: undefined });
		assert.match(
			rowFor(out, "pip-audit") ?? "",
			/verify\.yml:2\s+2\.9\.0\s+2\.10\.1\s+outdated/,
		);
	});

	test("a pip-audit pin replaced by a tag or no version is unparsed", () => {
		const file = "python/github/workflows/verify.yml";
		const content = readFileSync(join(templates, file), "utf8");
		for (const floating of [
			"uvx pip-audit",
			"uvx pip-audit@latest",
			"uvx --from pip-audit>=2 pip-audit",
			"uvx --from pip-audit==2.10 pip-audit",
		]) {
			const changed = content.replace(
				/uvx --from pip-audit==\d+\.\d+\.\d+ pip-audit/,
				floating,
			);
			assert.notEqual(changed, content);
			const found = parsePins(file, changed);
			assert.ok(
				found.some((item) => !isPin(item) && /pip-audit/.test(item.text)),
				`"${floating}" should be unparsed`,
			);
			assert.ok(
				!found.some((item) => isPin(item) && item.name === "pip-audit"),
				`"${floating}" still reads as a pip-audit pin`,
			);
		}
	});

	test("the real Python verify.yml pins pip-audit to an exact version", () => {
		const file = "python/github/workflows/verify.yml";
		const pins = parsePins(
			file,
			readFileSync(join(templates, file), "utf8"),
		).filter((item): item is Pin => isPin(item) && item.name === "pip-audit");
		assert.equal(pins.length, 1);
		assert.equal(pins[0]?.kind, "pypi");
		assert.match(pins[0]?.version ?? "", /^\d+\.\d+\.\d+$/);
	});

	test("both verify.yml templates pin diff-cover to the same exact version", () => {
		const pins = ["python", "typescript"].flatMap((lang) => {
			const file = `${lang}/github/workflows/verify.yml`;
			const found = parsePins(
				file,
				readFileSync(join(templates, file), "utf8"),
			);
			assert.deepEqual(
				found.filter((item) => !isPin(item)),
				[],
				`nothing in ${file} is unparsed`,
			);
			return found.filter(
				(item): item is Pin => isPin(item) && item.name === "diff-cover",
			);
		});
		assert.equal(pins.length, 2);
		assert.ok(pins.every((pin) => pin.kind === "pypi"));
		assert.equal(new Set(pins.map((pin) => pin.version)).size, 1);
		assert.match(pins[0]?.version ?? "", /^\d+\.\d+\.\d+$/);
	});

	test("the diff-cover pin is looked up on PyPI and compared", async () => {
		const dir = project({
			"t/github/workflows/verify.yml":
				"        run: |\n          uvx --from diff-cover==11.0.0 diff-cover coverage.xml --fail-under=80\n",
		});
		const pypi = (async (url: string) =>
			url === "https://pypi.org/pypi/diff-cover/json"
				? Response.json({ info: { version: "12.0.0" } })
				: new Response("{}", { status: 404 })) as typeof fetch;
		const { out } = await report(dir, { fetch: pypi, token: undefined });
		assert.match(
			rowFor(out, "diff-cover") ?? "",
			/verify\.yml:2\s+11\.0\.0\s+12\.0\.0\s+outdated/,
		);
	});

	test("a diff-cover pin replaced by a tag or no version is unparsed", () => {
		const file = "typescript/github/workflows/verify.yml";
		const content = readFileSync(join(templates, file), "utf8");
		for (const floating of [
			"uvx diff-cover",
			"uvx diff-cover@latest",
			"uvx --from diff-cover>=9 diff-cover",
		]) {
			const changed = content.replace(
				/uvx --from diff-cover==\d+\.\d+\.\d+ diff-cover/,
				floating,
			);
			assert.notEqual(changed, content);
			const found = parsePins(file, changed);
			assert.ok(
				found.some((item) => !isPin(item) && /diff-cover/.test(item.text)),
				`"${floating}" should be unparsed`,
			);
			assert.ok(
				!found.some((item) => isPin(item) && item.name === "diff-cover"),
				`"${floating}" still reads as a diff-cover pin`,
			);
		}
	});

	test("the release workflow is scanned and every action in it is pinned by SHA", () => {
		assert.ok(pinRoots.includes(".github/workflows"));
		const file = ".github/workflows/release.yml";
		const content = readFileSync(join(repo, file), "utf8");
		const found = parsePins(file, content);
		const uses = content.split("\n").filter((l) => /\buses:/.test(l));
		assert.ok(uses.length > 0);
		assert.deepEqual(
			found.filter((item) => !isPin(item)),
			[],
			"no action in release.yml is unparsed",
		);
		assert.equal(found.filter(isPin).length, uses.length);
		const floating = content.replace(
			/(actions\/checkout)@[0-9a-f]{40} # v[\d.]+/,
			"$1@v7",
		);
		assert.notEqual(floating, content);
		assert.ok(
			parsePins(file, floating).some(
				(item) => !isPin(item) && /actions\/checkout@v7/.test(item.text),
			),
			"an action pinned by tag is unparsed",
		);
	});
});
