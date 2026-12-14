/**
 * Fail a pull request that loosens a quality-gate threshold. Compares each threshold in the
 * working tree with the same key at a base ref (`git show <base>:<file>`), so a change cannot
 * raise a limit in the same pull request that breaks it.
 *
 * Usage: node scripts/thresholds-check.ts --base <ref> [--allow-loosen]
 *
 * The thresholds it reads (files, keys, cap or floor) are in `thresholds-configs.ts`, next
 * to this file: the coverage floors in vitest.config.ts, the complexity, FTA, file-length and
 * pull request size caps, and the `--fail-under` of each diff-cover command in verify.yml.
 *
 * A cap may only go down and a floor only up; an equal or stricter value passes. A loosened
 * value, or a key on the base that is gone from the working tree, prints `file key: base ->
 * head` and exits 1. A config file absent on the base passes with a notice (first adoption).
 * A config that cannot be parsed, or a base ref that cannot be read, exits 1: never a silent
 * pass. `--allow-loosen` (set by CI when a person added the `loosen-threshold` label) prints
 * each change as a GitHub `::warning::` and exits 0.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import {
	CheckError,
	CONFIGS,
	type Config,
	type Values,
} from "./thresholds-configs.ts";

function git(args: string[]) {
	return spawnSync("git", args, { encoding: "utf8" });
}

function requireBase(base: string): void {
	const result = git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`]);
	if (result.status !== 0)
		throw new CheckError(
			`base ref ${base} cannot be read; fetch it first (actions/checkout fetch-depth: 0)`,
		);
}

/** The file's text at `base`, or undefined when the base has no such file. */
function atBase(base: string, file: string): string | undefined {
	if (git(["cat-file", "-e", `${base}:./${file}`]).status !== 0)
		return undefined;
	const shown = git(["show", `${base}:./${file}`]);
	if (shown.status !== 0)
		throw new CheckError(`${file}: cannot be read at ${base}`);
	return shown.stdout;
}

function parse(config: Config, text: string, side: string): Values {
	try {
		return config.read(text);
	} catch (error) {
		if (!(error instanceof CheckError)) throw error;
		throw new CheckError(
			`${config.file}: unparseable (${side}: ${error.message})`,
		);
	}
}

/** `file key: base -> head` for each loosened or removed threshold in one config. */
function loosened(config: Config, base: string): string[] {
	const before = atBase(base, config.file);
	if (before === undefined) {
		if (existsSync(config.file))
			console.log(
				`thresholds-check: ${config.file} is not on ${base}; first adoption, nothing to compare.`,
			);
		return [];
	}
	const old = parse(config, before, base);
	const now = existsSync(config.file)
		? parse(config, readFileSync(config.file, "utf8"), "working tree")
		: new Map<string, number>();
	const changes: string[] = [];
	for (const [key, from] of old) {
		const to = now.get(key);
		const looser =
			to === undefined || (config.direction === "cap" ? to > from : to < from);
		if (looser)
			changes.push(`${config.file} ${key}: ${from} -> ${to ?? "(removed)"}`);
	}
	return changes;
}

function parseArgs(argv: string[]): { base: string; allowLoosen: boolean } {
	const at = argv.indexOf("--base");
	const base = at >= 0 ? argv[at + 1] : undefined;
	if (!base || base.startsWith("--"))
		throw new CheckError(
			"no base ref; usage: node scripts/thresholds-check.ts --base <ref> [--allow-loosen]",
		);
	return { base, allowLoosen: argv.includes("--allow-loosen") };
}

function main(argv: string[]): number {
	const { base, allowLoosen } = parseArgs(argv);
	requireBase(base);
	const changes = CONFIGS.flatMap((config) => loosened(config, base));
	if (changes.length === 0) {
		console.log(`thresholds-check: no threshold is looser than on ${base}.`);
		return 0;
	}
	if (allowLoosen) {
		for (const change of changes) console.log(`::warning::${change}`);
		console.log(
			"thresholds-check: loosened, allowed by the loosen-threshold label a person added.",
		);
		return 0;
	}
	for (const change of changes) console.log(change);
	console.error(
		"thresholds-check: a threshold was loosened. Fix the code, not the gate; only a person may add the loosen-threshold label to allow it.",
	);
	return 1;
}

try {
	process.exitCode = main(process.argv.slice(2));
} catch (error) {
	if (!(error instanceof CheckError)) throw error;
	console.error(`thresholds-check: ${error.message}`);
	process.exitCode = 1;
}
