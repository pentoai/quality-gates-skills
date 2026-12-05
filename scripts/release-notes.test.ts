import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { releaseNotes } from "./release-notes.ts";

const script = resolve(import.meta.dirname, "release-notes.ts");

const changelog = `# Changelog

Intro text.

## [1.10.0] - 2026-03-01

- Newest.

## [1.1.0] - 2026-02-01

- Middle, first line.
  Continued.

- Middle, second item.

## [1.0.0] - 2026-01-01

- Oldest.
`;

/** Run the CLI in a scratch folder holding `text` as CHANGELOG.md. */
function cli(text: string, version: string) {
	const dir = mkdtempSync(join(tmpdir(), "release-notes-"));
	try {
		writeFileSync(join(dir, "CHANGELOG.md"), text);
		return spawnSync(process.execPath, [script, version], {
			cwd: dir,
			encoding: "utf8",
		});
	} finally {
		rmSync(dir, { recursive: true });
	}
}

test("extracts only that version's section", () => {
	assert.equal(
		releaseNotes(changelog, "1.1.0"),
		"- Middle, first line.\n  Continued.\n\n- Middle, second item.",
	);
	assert.equal(releaseNotes(changelog, "1.10.0"), "- Newest.");
	assert.equal(releaseNotes(changelog, "1.0.0"), "- Oldest.");
});

test("the CLI prints the section and exits 0", () => {
	const result = cli(changelog, "1.1.0");
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /^- Middle, first line\./);
	assert.doesNotMatch(result.stdout, /Newest|Oldest/);
});

test("fails when the version has no section", () => {
	assert.throws(
		() => releaseNotes(changelog, "1.2.0"),
		/no "## \[1\.2\.0\] - YYYY-MM-DD" section/,
	);
	// A dot must not match any character: 1x1x0 is not 1.1.0's heading.
	assert.throws(
		() => releaseNotes("## [1x1x0] - 2026-01-01\n\n- No.\n", "1.1.0"),
		/no "## \[1\.1\.0\]/,
	);
	const result = cli(changelog, "1.2.0");
	assert.equal(result.status, 1);
	assert.equal(result.stdout, "");
	assert.match(result.stderr, /1\.2\.0/);
});

test("fails when the section is empty", () => {
	assert.throws(
		() =>
			releaseNotes(
				"## [1.0.0] - 2026-01-01\n\n## [0.9.0] - 2025-01-01\n",
				"1.0.0",
			),
		/section for 1\.0\.0 is empty/,
	);
});

test("fails on a version that is not x.y.z", () => {
	for (const version of [
		"",
		"1.0",
		"v1.0.0",
		"1.0.0-rc.1",
		"1.0.0+build",
		"1.0.x",
	]) {
		assert.throws(() => releaseNotes(changelog, version), /is not x\.y\.z/);
	}
	const result = cli(changelog, "v1.0.0");
	assert.equal(result.status, 1);
	assert.equal(result.stdout, "");
	assert.match(result.stderr, /is not x\.y\.z/);
});
