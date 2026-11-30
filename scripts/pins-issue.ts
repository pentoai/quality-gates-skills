/**
 * Keep one "Outdated pins" issue in step with `pnpm pins`. Run by the `pins` workflow:
 * `node scripts/pins-issue.ts`. Needs the `gh` CLI and GH_TOKEN (issues: write); GITHUB_TOKEN
 * is read by check-pins for the action lookups.
 * The run fails, and the issue is left alone, when any row is `unknown` or `unparsed`: a
 * network or registry problem must not close the issue or report a partial list.
 */
import { execFileSync } from "node:child_process";
import { collectRows, type Row } from "./check-pins.ts";

export const title = "Outdated pins";

export type Issue = {
	number: number;
	title: string;
	state: "OPEN" | "CLOSED";
	body: string;
};

export type Action =
	| { kind: "open"; body: string }
	| { kind: "update"; number: number; body: string }
	| { kind: "reopen"; number: number; body: string }
	| { kind: "close"; number: number; comment: string }
	| { kind: "nothing" };

export const closeComment = "All pins are up to date, closing.";

/** One line per outdated pin. Throws when any row could not be checked. */
export function outdatedLines(rows: Row[]): string[] {
	const bad = rows.filter(
		(row) => row.status !== "ok" && row.status !== "outdated",
	);
	if (bad.length > 0) {
		const list = bad.map((row) => `${row.where} ${row.status}`).join("; ");
		throw new Error(`pins could not be checked: ${list}`);
	}
	return rows
		.filter((row) => row.status === "outdated")
		.map((row) => `${row.pin} ${row.where} ${row.pinned} -> ${row.latest}`);
}

/**
 * Decide what to do with the issue. An open issue wins over a closed one; among closed
 * issues the newest (highest number) is reopened.
 */
export function decide(lines: string[], issues: Issue[]): Action {
	const same = issues.filter((issue) => issue.title === title);
	const open = same.find((issue) => issue.state === "OPEN");
	const closed = same
		.filter((issue) => issue.state === "CLOSED")
		.sort((a, b) => b.number - a.number)[0];
	if (lines.length === 0) {
		if (!open) return { kind: "nothing" };
		return { kind: "close", number: open.number, comment: closeComment };
	}
	const body = lines.join("\n");
	if (open) return { kind: "update", number: open.number, body };
	if (closed) return { kind: "reopen", number: closed.number, body };
	return { kind: "open", body };
}

function gh(args: string[]): string {
	return execFileSync("gh", args, { encoding: "utf8" });
}

/** Search is fuzzy and capped, so the exact title is filtered in `decide`. */
function listIssues(): Issue[] {
	const out = gh([
		"issue",
		"list",
		"--state",
		"all",
		"--search",
		`"${title}" in:title`,
		"--json",
		"number,title,state,body",
		"--limit",
		"200",
	]);
	return JSON.parse(out) as Issue[];
}

export function apply(action: Action): void {
	switch (action.kind) {
		case "open":
			gh(["issue", "create", "--title", title, "--body", action.body]);
			break;
		case "update":
			gh(["issue", "edit", String(action.number), "--body", action.body]);
			break;
		case "reopen":
			gh(["issue", "edit", String(action.number), "--body", action.body]);
			gh(["issue", "reopen", String(action.number)]);
			break;
		case "close":
			gh([
				"issue",
				"close",
				String(action.number),
				"--comment",
				action.comment,
			]);
			break;
		case "nothing":
			break;
	}
}

if (process.argv[1] === import.meta.filename) {
	const env = { fetch, token: process.env.GITHUB_TOKEN || undefined };
	const rows = await collectRows("skills/quality-gates/templates", env);
	const action = decide(outdatedLines(rows), listIssues());
	console.log(action.kind);
	apply(action);
}
