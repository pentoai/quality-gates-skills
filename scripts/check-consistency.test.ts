import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "..");

/** Run the check in a scratch repo that shares the docs and templates with this one. */
function runCheck(files: Record<string, string | null>) {
	const dir = mkdtempSync(join(tmpdir(), "consistency-"));
	try {
		symlinkSync(join(root, "skills"), join(dir, "skills"));
		cpSync(join(root, "README.md"), join(dir, "README.md"));
		mkdirSync(join(dir, ".claude-plugin"));
		for (const [name, content] of Object.entries(files)) {
			if (content !== null) writeFileSync(join(dir, name), content);
		}
		return spawnSync(
			process.execPath,
			[join(root, "scripts/check-consistency.ts")],
			{ cwd: dir, encoding: "utf8" },
		);
	} finally {
		rmSync(dir, { recursive: true });
	}
}

const manifest = (version?: string) =>
	JSON.stringify(version === undefined ? {} : { version });

test("passes when the version has a changelog heading", () => {
	const result = runCheck({
		".claude-plugin/plugin.json": manifest("1.2.3"),
		"CHANGELOG.md": "# Changelog\n\n## [1.2.3] - 2026-01-02\n\n- Added.\n",
	});
	assert.equal(result.status, 0, result.stderr);
});

test("fails naming the version and CHANGELOG.md when the heading is missing", () => {
	const result = runCheck({
		".claude-plugin/plugin.json": manifest("1.2.3"),
		"CHANGELOG.md": "# Changelog\n\n## [1.2.2] - 2026-01-01\n",
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /CHANGELOG\.md.*1\.2\.3/);
});

test("fails naming plugin.json when the file is missing", () => {
	const result = runCheck({ "CHANGELOG.md": "## [1.2.3] - 2026-01-02\n" });
	assert.equal(result.status, 1);
	assert.match(result.stderr, /\.claude-plugin\/plugin\.json/);
});

test("fails naming plugin.json when it has no version field", () => {
	const result = runCheck({
		".claude-plugin/plugin.json": manifest(),
		"CHANGELOG.md": "## [1.2.3] - 2026-01-02\n",
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /\.claude-plugin\/plugin\.json.*version/);
});
