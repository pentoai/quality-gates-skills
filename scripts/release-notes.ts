/**
 * Print the CHANGELOG.md section for one plugin version, for the release workflow's notes.
 * Run `node scripts/release-notes.ts <x.y.z>`. It exits 1, printing nothing to stdout, when
 * the version is not x.y.z or CHANGELOG.md has no `## [x.y.z] - YYYY-MM-DD` section for it,
 * so the workflow stops before it creates a tag.
 */
import { readFileSync } from "node:fs";

const semver = /^\d+\.\d+\.\d+$/;

/** The body under `## [version] - YYYY-MM-DD`, up to the next `## ` heading. */
export function releaseNotes(changelog: string, version: string): string {
	if (!semver.test(version)) {
		throw new Error(`version "${version}" is not x.y.z`);
	}
	const lines = changelog.split("\n");
	const heading = new RegExp(
		`^## \\[${version.replaceAll(".", "\\.")}\\] - \\d{4}-\\d{2}-\\d{2}\\s*$`,
	);
	const start = lines.findIndex((line) => heading.test(line));
	if (start === -1) {
		throw new Error(
			`CHANGELOG.md has no "## [${version}] - YYYY-MM-DD" section`,
		);
	}
	const rest = lines.slice(start + 1);
	const end = rest.findIndex((line) => line.startsWith("## "));
	const body = (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();
	if (body === "") {
		throw new Error(`CHANGELOG.md section for ${version} is empty`);
	}
	return body;
}

if (process.argv[1] === import.meta.filename) {
	try {
		const changelog = readFileSync("CHANGELOG.md", "utf8");
		console.log(releaseNotes(changelog, process.argv[2] ?? ""));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
