/**
 * Fail when the docs an agent reads drift from the files it copies. Checks that
 * 1. every template file is in the "Copy the templates" table of its reference, and every row
 *    names an existing file;
 * 2. the thresholds in the templates (file-length and pull request size limits included) equal
 *    the Default column in SKILL.md and README.md;
 * 3. the jscpd, cccc, gitleaks and pip-audit versions agree wherever they are pinned or named,
 *    and each verify.yml checks the gitleaks download against a SHA-256;
 * 4. every tool's ignore list holds `.agents` and `.claude`;
 * 5. CHANGELOG.md has a heading for the plugin.json version;
 * 6. calibration.md has a complete remediation row for every gate in the README gate table;
 * 7. each suppression rule (Ruff PGH003, PGH004, RUF100; Biome noTsIgnore and the
 *    ts-directives script) is in its template exactly when the docs name it;
 * 8. the diff coverage default (`--fail-under`) in both verify.yml files equals the Default
 *    column in SKILL.md and README.md, and every `--fail-under=N` in calibration.md and the
 *    other docs names the same value; diff-cover's version agrees wherever it is pinned;
 * 9. the TODO tags in each template's todo-check script (`TAGS`) equal every tag list in the
 *    docs (`TODO`, `FIXME`, ... or `HACK`), and each doc names the `#123` reference form;
 * 10. the optional mutation testing pins agree: every `@stryker-mutator/<pkg>@x.y.z` in the
 *    docs equals `mutation-package-fragment.json`, and every `mutmut==x.y.z` equals
 *    `mutmut-fragment.toml`;
 * 11. the gate on tests without assertions (Vitest `requireAssertions`, the `test-assertions`
 *    hook) is in its template exactly when the docs name it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { parse as parseToml } from "smol-toml";

const skill = "skills/quality-gates";
const templates = `${skill}/templates`;
const problems: string[] = [];

const read = (path: string): string => readFileSync(path, "utf8");
const json = (path: string): Record<string, unknown> => JSON.parse(read(path));
const toml = (path: string): Record<string, unknown> => parseToml(read(path));

function fail(message: string): void {
	problems.push(message);
}

function walk(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		return entry.isDirectory() ? walk(path) : [path];
	});
}

/** Walk down nested objects; undefined when a key is missing. */
function dig(value: unknown, ...keys: string[]): unknown {
	let current = value;
	for (const key of keys) {
		if (typeof current !== "object" || current === null) return undefined;
		current = (current as Record<string, unknown>)[key];
	}
	return current;
}

function expectEqual(what: string, actual: unknown, expected: unknown): void {
	if (actual !== expected) {
		fail(
			`${what}: found ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
		);
	}
}

// 1. Template tables.

function tableFirstCells(markdown: string): string[] {
	const section = markdown
		.split("## Copy the templates")[1]
		?.split(/\n(?:Then:|## )/)[0];
	if (!section) return [];
	return section
		.split("\n")
		.filter((line) => line.startsWith("|"))
		.slice(2)
		.map((line) => line.split("|")[1] ?? "");
}

function checkTemplateTable(lang: string): void {
	const reference = `${skill}/references/${lang}.md`;
	const cells = tableFirstCells(read(reference));
	if (cells.length === 0)
		fail(`${reference}: no "Copy the templates" table found`);
	const listed = new Set(
		cells.flatMap((cell) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1])),
	);
	const dir = `${templates}/${lang}`;
	const files = new Set(walk(dir).map((file) => relative(dir, file)));
	for (const file of files) {
		if (!listed.has(file))
			fail(`${reference}: template ${dir}/${file} is not in the table`);
	}
	for (const name of listed) {
		if (!files.has(name))
			fail(`${reference}: table row names ${name}, which is not in ${dir}`);
	}
}

// 2. Thresholds.

function numbers(text: string): number[] {
	return [...text.matchAll(/\d+/g)].map((m) => Number(m[0]));
}

/** The cells of the gate-table row whose first cell starts with `gate`. */
function gateRow(path: string, gate: string): string[] {
	const line = read(path)
		.split("\n")
		.find((l) => l.startsWith(`| ${gate}`));
	if (!line) {
		fail(`${path}: no table row starting with "${gate}"`);
		return [];
	}
	return line
		.split("|")
		.slice(1, -1)
		.map((cell) => cell.trim());
}

function defaultOf(path: string, gate: string, column: number): number[] {
	return numbers(gateRow(path, gate)[column] ?? "");
}

function checkThresholds(): void {
	const skillMd = `${skill}/SKILL.md`;
	const readme = "README.md";
	const [TS, PY, DEFAULT] = [1, 2, 3];
	const cognitive = defaultOf(skillMd, "Cognitive", DEFAULT)[0];
	const coverage = defaultOf(skillMd, "Tests", DEFAULT)[0];
	const fta = defaultOf(skillMd, "File maintainability", DEFAULT)[0];
	const fileLength = defaultOf(skillMd, "File length", DEFAULT)[0];
	const prSize = defaultOf(skillMd, "Pull request size", DEFAULT)[0];
	const dup = defaultOf(skillMd, "Duplication", DEFAULT)[0];
	const [cccc, ccccCyclomatic] = numbers(
		gateRow(skillMd, "Cyclomatic")[TS] ?? "",
	);
	const [maxLines] = numbers(
		(gateRow(skillMd, "Cyclomatic")[TS] ?? "").split("Biome")[1] ?? "",
	);
	const ruff = Number(
		gateRow(skillMd, "Cyclomatic")[PY]?.match(/C901`? \((\d+)\)/)?.[1],
	);
	const vulture = numbers(gateRow(skillMd, "Dead code")[PY] ?? "")[0];

	// README mirrors SKILL.md.
	expectEqual(
		"README cognitive default",
		defaultOf(readme, "Cognitive", DEFAULT)[0],
		cognitive,
	);
	expectEqual(
		"README coverage default",
		defaultOf(readme, "Tests", DEFAULT)[0],
		coverage,
	);
	expectEqual(
		"README FTA default",
		defaultOf(readme, "File maintainability", DEFAULT)[0],
		fta,
	);
	expectEqual(
		"README duplication default",
		defaultOf(readme, "Duplication", DEFAULT)[0],
		dup,
	);
	expectEqual(
		"README file length default",
		defaultOf(readme, "File length", DEFAULT)[0],
		fileLength,
	);
	expectEqual(
		"README pull request size default",
		defaultOf(readme, "Pull request size", DEFAULT)[0],
		prSize,
	);
	const readmeCyclomatic = numbers(
		gateRow(readme, "Cyclomatic")[DEFAULT] ?? "",
	);
	expectEqual("README cccc default", readmeCyclomatic[0], cccc);
	expectEqual("README Python cyclomatic default", readmeCyclomatic[1], ruff);
	expectEqual("SKILL.md cccc cognitive and cyclomatic", ccccCyclomatic, cccc);

	const ts = `${templates}/typescript`;
	const py = `${templates}/python`;
	const biome = json(`${ts}/biome.json`);
	const rules = ["linter", "rules", "complexity"];
	expectEqual(
		"biome.json maxAllowedComplexity",
		dig(
			biome,
			...rules,
			"noExcessiveCognitiveComplexity",
			"options",
			"maxAllowedComplexity",
		),
		cognitive,
	);
	expectEqual(
		"biome.json maxLines",
		dig(biome, ...rules, "noExcessiveLinesPerFunction", "options", "maxLines"),
		maxLines,
	);
	const cfg = toml(`${ts}/cccc.toml`);
	expectEqual("cccc.toml max-cognitive", cfg["max-cognitive"], cccc);
	expectEqual("cccc.toml max-cyclomatic", cfg["max-cyclomatic"], cccc);
	expectEqual("fta.json score_cap", json(`${ts}/fta.json`).score_cap, fta);
	expectEqual(
		"file-length.json maxLines",
		json(`${ts}/file-length.json`).maxLines,
		fileLength,
	);
	expectEqual(
		"file-length.toml max-lines",
		toml(`${py}/file-length.toml`)["max-lines"],
		fileLength,
	);
	expectEqual(
		"pr-size.json maxLines",
		json(`${ts}/pr-size.json`).maxLines,
		prSize,
	);
	expectEqual(
		"pr-size.toml max-lines",
		toml(`${py}/pr-size.toml`)["max-lines"],
		prSize,
	);
	expectEqual(
		"typescript .jscpd.json threshold",
		json(`${ts}/.jscpd.json`).threshold,
		dup,
	);
	expectEqual(
		"python .jscpd.json threshold",
		json(`${py}/.jscpd.json`).threshold,
		dup,
	);

	const vitest = read(`${ts}/vitest.config.ts`);
	const lines = vitest.match(/lines:\s*(\d+)/)?.[1];
	const functions = vitest.match(/functions:\s*(\d+)/)?.[1];
	expectEqual("vitest.config.ts lines threshold", Number(lines), coverage);
	expectEqual(
		"vitest.config.ts functions threshold",
		Number(functions),
		coverage,
	);

	const pyproject = toml(`${py}/pyproject-fragment.toml`);
	expectEqual(
		"pyproject fail_under",
		dig(pyproject, "tool", "coverage", "report", "fail_under"),
		coverage,
	);
	expectEqual(
		"pyproject complexipy max-complexity-allowed",
		dig(pyproject, "tool", "complexipy", "max-complexity-allowed"),
		cognitive,
	);
	expectEqual(
		"pyproject ruff max-complexity",
		dig(pyproject, "tool", "ruff", "lint", "mccabe", "max-complexity"),
		ruff,
	);
	expectEqual(
		"pyproject vulture min_confidence",
		dig(pyproject, "tool", "vulture", "min_confidence"),
		vulture,
	);
}

// 3. Pinned versions.

function checkVersions(): void {
	const hook = read(`${templates}/python/.pre-commit-config.yaml`).match(
		/jscpd@(\d+\.\d+\.\d+)/g,
	);
	const ci = read(`${templates}/python/github/workflows/verify.yml`).match(
		/jscpd@(\d+\.\d+\.\d+)/g,
	);
	if (!hook || !ci) {
		fail("jscpd pin not found in .pre-commit-config.yaml or verify.yml");
		return;
	}
	const pins = new Set([...hook, ...ci]);
	if (pins.size !== 1) fail(`jscpd pins differ: ${[...pins].join(", ")}`);

	const cccc = read(`${templates}/typescript/scripts/cccc-install.ts`).match(
		/const version = "([^"]+)"/,
	)?.[1];
	if (!cccc) {
		fail("cccc-install.ts: version constant not found");
		return;
	}
	const docs = [
		`${skill}/SKILL.md`,
		"README.md",
		...walk(`${skill}/references`),
		...walk(templates),
	];
	for (const file of docs.filter((f) => /\.(md|ya?ml|json|toml|ts)$/.test(f))) {
		for (const m of read(file).matchAll(/cccc[ @v]+v?(\d+\.\d+\.\d+)/gi)) {
			if (m[1] !== cccc)
				fail(`${file}: cccc ${m[1]} differs from cccc-install.ts (${cccc})`);
		}
	}
	checkUvxPin("pip-audit", [pyWorkflow], docs);
	checkUvxPin("diff-cover", [pyWorkflow, tsWorkflow], docs);
}

const pyWorkflow = `${templates}/python/github/workflows/verify.yml`;
const tsWorkflow = `${templates}/typescript/github/workflows/verify.yml`;

/** `workflows` pin `tool==x.y.z` for uvx; every other mention names the same version. */
function checkUvxPin(tool: string, workflows: string[], docs: string[]): void {
	const pins = new Map<string, string>();
	for (const workflow of workflows) {
		const pinned = read(workflow).match(
			new RegExp(`${tool}==(\\d+\\.\\d+\\.\\d+)`),
		)?.[1];
		if (pinned) pins.set(workflow, pinned);
		else fail(`${workflow}: no exact ${tool} pin (${tool}==x.y.z)`);
	}
	const [first, pinned] = [...pins][0] ?? [];
	if (!first || !pinned) return;
	const mention = new RegExp(`${tool}(?:==| )v?(\\d+\\.\\d+\\.\\d+)`, "g");
	for (const file of docs.filter((f) => /\.(md|ya?ml)$/.test(f))) {
		for (const m of read(file).matchAll(mention)) {
			if (m[1] !== pinned)
				fail(`${file}: ${tool} ${m[1]} differs from ${first} (${pinned})`);
		}
	}
}

const gitleaksPinned = [
	`${templates}/typescript/husky/pre-commit`,
	`${templates}/typescript/github/workflows/verify.yml`,
	`${templates}/python/.pre-commit-config.yaml`,
	`${templates}/python/github/workflows/verify.yml`,
];

function checkGitleaks(): void {
	const versions = new Map<string, string>();
	for (const file of gitleaksPinned) {
		const text = read(file);
		const version = text.match(
			/GITLEAKS_VERSION(?:=|: )(\d+\.\d+\.\d+)\s*$/m,
		)?.[1];
		if (!version) {
			fail(`${file}: no exact GITLEAKS_VERSION pin (x.y.z)`);
			continue;
		}
		versions.set(file, version);
		if (
			file.endsWith("verify.yml") &&
			!/GITLEAKS_SHA256: [0-9a-f]{64}\s*$/m.test(text)
		)
			fail(`${file}: gitleaks download has no GITLEAKS_SHA256 checksum`);
	}
	const distinct = new Set(versions.values());
	if (distinct.size > 1) {
		const list = [...versions].map(([file, v]) => `${file} ${v}`).join(", ");
		fail(`gitleaks pins differ: ${list}`);
	}
}

// 8. Diff coverage default.

function checkDiffCoverage(): void {
	const DEFAULT = 3;
	const skillMd = `${skill}/SKILL.md`;
	const expected = defaultOf(skillMd, "Diff coverage", DEFAULT)[0];
	if (expected === undefined) {
		fail(`${skillMd}: the Diff coverage row has no default`);
		return;
	}
	expectEqual(
		"README diff coverage default",
		defaultOf("README.md", "Diff coverage", DEFAULT)[0],
		expected,
	);
	const required = [
		pyWorkflow,
		tsWorkflow,
		`${skill}/references/calibration.md`,
	];
	const docs = [
		...required,
		skillMd,
		"README.md",
		`${skill}/references/typescript.md`,
		`${skill}/references/python.md`,
		`${templates}/typescript/quality-gates.md`,
		`${templates}/python/quality-gates.md`,
	];
	for (const file of docs) {
		const found = [...read(file).matchAll(/--fail-under[= ](\d+)/g)];
		if (found.length === 0 && required.includes(file))
			fail(`${file}: no diff-cover --fail-under=N`);
		for (const m of found)
			if (Number(m[1]) !== expected)
				fail(
					`${file}: --fail-under=${m[1]} differs from the SKILL.md diff coverage default (${expected})`,
				);
	}
}

// 4. Agent folders stay out of every gate.

function checkIgnores(): void {
	const ts = `${templates}/typescript`;
	const py = `${templates}/python`;
	const pyproject = toml(`${py}/pyproject-fragment.toml`);
	const lists: Record<string, string> = {
		"biome.json files.includes": JSON.stringify(
			dig(json(`${ts}/biome.json`), "files", "includes"),
		),
		"cccc.toml exclude": JSON.stringify(toml(`${ts}/cccc.toml`).exclude),
		"fta.json exclude_directories": JSON.stringify(
			json(`${ts}/fta.json`).exclude_directories,
		),
		"typescript .jscpd.json ignore": JSON.stringify(
			json(`${ts}/.jscpd.json`).ignore,
		),
		"python .jscpd.json ignore": JSON.stringify(
			json(`${py}/.jscpd.json`).ignore,
		),
		"knip.json ignore": JSON.stringify(json(`${ts}/knip.json`).ignore),
		"stryker.config.json ignorePatterns": JSON.stringify(
			json(`${ts}/stryker.config.json`).ignorePatterns,
		),
		"file-length.json exclude": JSON.stringify(
			json(`${ts}/file-length.json`).exclude,
		),
		"file-length.toml exclude": JSON.stringify(
			toml(`${py}/file-length.toml`).exclude,
		),
		"pr-size.json exclude": JSON.stringify(json(`${ts}/pr-size.json`).exclude),
		"pr-size.toml exclude": JSON.stringify(toml(`${py}/pr-size.toml`).exclude),
		"vitest.config.ts test.exclude": read(`${ts}/vitest.config.ts`),
		"pyproject ruff extend-exclude": JSON.stringify(
			dig(pyproject, "tool", "ruff", "extend-exclude"),
		),
		"pyproject deptry extend_exclude": JSON.stringify(
			dig(pyproject, "tool", "deptry", "extend_exclude"),
		),
	};
	for (const [name, list] of Object.entries(lists)) {
		for (const dir of [".agents", ".claude"]) {
			// knip packs both into one `{.agents,.claude}` glob; the match is on the name.
			if (!list.includes(dir)) fail(`${name} does not list ${dir}`);
		}
	}
}

// 5. Changelog.

function checkChangelog(): void {
	const manifest = ".claude-plugin/plugin.json";
	let version: unknown;
	try {
		version = json(manifest).version;
	} catch {
		fail(`${manifest}: missing or not valid JSON`);
		return;
	}
	if (typeof version !== "string" || version === "") {
		fail(`${manifest}: no "version" field`);
		return;
	}
	let changelog: string;
	try {
		changelog = read("CHANGELOG.md");
	} catch {
		fail(`CHANGELOG.md: missing, so version ${version} has no entry`);
		return;
	}
	const heading = new RegExp(
		`^## \\[${version.replaceAll(".", "\\.")}\\] - \\d{4}-\\d{2}-\\d{2}$`,
		"m",
	);
	if (!heading.test(changelog)) {
		fail(
			`CHANGELOG.md: no "## [${version}] - YYYY-MM-DD" heading for plugin.json version ${version}`,
		);
	}
}

// 6. Remediation table.

/** The cells of each data row in the first table of `section`. */
function tableRows(section: string): string[][] {
	return section
		.split("\n")
		.filter((line) => line.startsWith("|"))
		.slice(2)
		.map((line) =>
			line
				.split("|")
				.slice(1, -1)
				.map((cell) => cell.trim()),
		);
}

function checkRemediation(): void {
	const readme = read("README.md").split("## What it sets up")[1];
	const reference = `${skill}/references/calibration.md`;
	const heading = "## Fixing a failing gate";
	const remediation = read(reference).split(heading)[1]?.split(/\n## /)[0];
	if (!readme) {
		fail("README.md: no gate table under 'What it sets up'");
		return;
	}
	if (!remediation) {
		fail(`${reference}: no "${heading}" section`);
		return;
	}
	const gates = tableRows(readme.split(/\n## /)[0]).map((row) => row[0] ?? "");
	const rows = tableRows(remediation);
	const columns = ["Gate", "Typical failure", "Fix", "Forbidden shortcut"];
	const named = new Set(rows.map((row) => row[0]));
	for (const gate of gates) {
		if (!named.has(gate))
			fail(
				`${reference}: gate "${gate}" has no row in "Fixing a failing gate"`,
			);
	}
	for (const row of rows) {
		if (!gates.includes(row[0] ?? ""))
			fail(
				`${reference}: remediation row "${row[0]}" names a gate that is not in the README gate table`,
			);
		columns.forEach((column, i) => {
			if (!row[i])
				fail(`${reference}: gate "${row[0]}" has an empty "${column}" cell`);
		});
	}
}

// 7. Suppression rules.

const SUPPRESSION_CODES = ["PGH003", "PGH004", "RUF100"];

/** Fail when `rule` is in the template but a doc does not name it, or the other way round. */
function expectDocumented(rule: string, inTemplate: boolean, docs: string[]) {
	for (const doc of docs) {
		const named = read(doc).includes(rule);
		if (inTemplate && !named)
			fail(`${doc}: does not document ${rule}, which the template enables`);
		if (!inTemplate && named)
			fail(`${doc}: documents ${rule}, which the template does not enable`);
	}
}

function checkSuppressions(): void {
	const shared = [`${skill}/SKILL.md`, "README.md"];
	const selected = dig(
		toml(`${templates}/python/pyproject-fragment.toml`),
		"tool",
		"ruff",
		"lint",
		"extend-select",
	);
	const codes = Array.isArray(selected) ? selected : [];
	const pythonDocs = [
		...shared,
		`${skill}/references/python.md`,
		`${templates}/python/quality-gates.md`,
	];
	for (const code of SUPPRESSION_CODES) {
		expectDocumented(code, codes.includes(code), pythonDocs);
	}
	const ts = `${templates}/typescript`;
	const tsDocs = [
		...shared,
		`${skill}/references/typescript.md`,
		`${ts}/quality-gates.md`,
	];
	const noTsIgnore = dig(
		json(`${ts}/biome.json`),
		"linter",
		"rules",
		"suspicious",
		"noTsIgnore",
	);
	expectDocumented(
		"noTsIgnore",
		dig(noTsIgnore, "level") === "error" && dig(noTsIgnore, "fix") === "none",
		tsDocs,
	);
	const metrics = dig(
		json(`${ts}/package-fragment.json`),
		"scripts",
		"metrics:check",
	);
	expectDocumented(
		"ts-directives",
		String(metrics).includes("pnpm metrics:ts-directives"),
		tsDocs,
	);
}

// 9. TODO comment tags.

/** The quoted upper-case tags in a script's `TAGS = [...]` or `TAGS = (...)`. */
function scriptTags(path: string): string[] | undefined {
	const list = /^(?:const )?TAGS = [[(]([^\])]*)[\])]/m.exec(read(path))?.[1];
	return list === undefined
		? undefined
		: [...list.matchAll(/"([A-Z]+)"/g)].map((match) => match[1] ?? "");
}

/** Every backticked tag list in `markdown` that starts with `TODO`. */
function docTagLists(markdown: string): string[][] {
	const lists = markdown.matchAll(
		/`TODO`(?:,\s+`[A-Z]+`)*,?\s+(?:or|and)\s+`[A-Z]+`/g,
	);
	return [...lists].map((match) =>
		[...match[0].matchAll(/`([A-Z]+)`/g)].map((tag) => tag[1] ?? ""),
	);
}

const sameTags = (a: string[], b: string[]) =>
	a.length === b.length && [...a].sort().join() === [...b].sort().join();

function checkTodoTags(): void {
	const shared = [
		`${skill}/SKILL.md`,
		"README.md",
		`${skill}/references/calibration.md`,
	];
	const scripts = [
		[`${templates}/typescript/scripts/todo-check.ts`, "typescript"],
		[`${templates}/python/scripts/check_todos.py`, "python"],
	] as const;
	for (const [script, lang] of scripts) {
		const tags = scriptTags(script);
		if (!tags || tags.length === 0) {
			fail(`${script}: no TAGS list found`);
			continue;
		}
		const docs = [
			...shared,
			`${skill}/references/${lang}.md`,
			`${templates}/${lang}/quality-gates.md`,
		];
		for (const doc of docs) {
			const text = read(doc);
			const lists = docTagLists(text);
			if (lists.length === 0)
				fail(
					`${doc}: names no TODO tag list; ${script} checks ${tags.join(", ")}`,
				);
			for (const list of lists.filter((found) => !sameTags(found, tags)))
				fail(
					`${doc}: lists the TODO tags ${list.join(", ")}, but ${script} checks ${tags.join(", ")}`,
				);
			if (!text.includes("#123"))
				fail(
					`${doc}: does not show the #123 issue reference todo-check accepts`,
				);
		}
	}
}

// 10. Mutation testing pins.

function checkMutationPins(): void {
	const fragment = `${templates}/typescript/mutation-package-fragment.json`;
	const devDeps = dig(json(fragment), "devDependencies");
	const stryker = new Map(
		Object.entries(isRecord(devDeps) ? devDeps : {}).filter(([name]) =>
			name.startsWith("@stryker-mutator/"),
		),
	);
	if (stryker.size === 0)
		fail(`${fragment}: no @stryker-mutator devDependencies`);
	const mutmutFragment = `${templates}/python/mutmut-fragment.toml`;
	const group = dig(toml(mutmutFragment), "dependency-groups", "mutation");
	const mutmut = (Array.isArray(group) ? group : [])
		.map((item) => /^mutmut==(\d+\.\d+\.\d+)$/.exec(String(item))?.[1])
		.find(Boolean);
	if (!mutmut)
		fail(
			`${mutmutFragment}: no exact mutmut pin in [dependency-groups] mutation`,
		);
	const docs = [
		`${skill}/SKILL.md`,
		"README.md",
		...walk(`${skill}/references`),
		...walk(templates),
	].filter((file) => /\.(md|ya?ml|toml)$/.test(file));
	for (const file of docs) {
		const text = read(file);
		for (const m of text.matchAll(
			/(@stryker-mutator\/[a-z-]+)@(\d+\.\d+\.\d+)/g,
		)) {
			const pinned = stryker.get(m[1] ?? "");
			if (m[2] !== pinned)
				fail(
					`${file}: ${m[1]}@${m[2]} differs from ${fragment} (${pinned ?? "not pinned"})`,
				);
		}
		for (const m of text.matchAll(/mutmut==(\d+\.\d+\.\d+)/g)) {
			if (m[1] !== mutmut)
				fail(
					`${file}: mutmut ${m[1]} differs from ${mutmutFragment} (${mutmut})`,
				);
		}
	}
}

// 11. Tests without assertions.

function checkTestAssertions(): void {
	const shared = [`${skill}/SKILL.md`, `${skill}/references/calibration.md`];
	const vitest = read(`${templates}/typescript/vitest.config.ts`);
	expectDocumented(
		"requireAssertions",
		/^\s*expect: \{ requireAssertions: true \},$/m.test(vitest),
		[
			...shared,
			"README.md",
			`${skill}/references/typescript.md`,
			`${templates}/typescript/quality-gates.md`,
		],
	);
	const hooks = read(`${templates}/python/.pre-commit-config.yaml`);
	expectDocumented(
		"test-assertions",
		/^\s*entry: uv run python scripts\/check_test_assertions\.py$/m.test(hooks),
		[
			...shared,
			`${skill}/references/python.md`,
			`${templates}/python/quality-gates.md`,
		],
	);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

checkTemplateTable("typescript");
checkTemplateTable("python");
checkThresholds();
checkVersions();
checkGitleaks();
checkIgnores();
checkChangelog();
checkRemediation();
checkSuppressions();
checkDiffCoverage();
checkTodoTags();
checkMutationPins();
checkTestAssertions();

for (const problem of problems) console.error(problem);
console.log(`Consistency check: ${problems.length} problem(s).`);
process.exit(problems.length > 0 ? 1 : 0);
