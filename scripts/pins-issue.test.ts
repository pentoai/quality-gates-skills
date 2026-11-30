/**
 * Tests for the "Outdated pins" issue logic. Nothing calls `gh` or the network.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { Row } from "./check-pins.ts";
import {
	closeComment,
	decide,
	type Issue,
	outdatedLines,
} from "./pins-issue.ts";

const issue = (
	number: number,
	state: Issue["state"],
	t = "Outdated pins",
): Issue => ({
	number,
	title: t,
	state,
	body: "old",
});
const lines = ["jscpd a:1 4.0.0 -> 4.1.0"];

describe("decide", () => {
	test("opens when no issue exists, ignoring other titles", () => {
		const other = issue(9, "OPEN", "Outdated pins and more");
		assert.deepEqual(decide(lines, [other]), { kind: "open", body: lines[0] });
	});
	test("updates the open issue, even when a closed one exists", () => {
		assert.deepEqual(decide(lines, [issue(5, "CLOSED"), issue(3, "OPEN")]), {
			kind: "update",
			number: 3,
			body: lines[0],
		});
	});
	test("reopens the newest closed issue", () => {
		assert.deepEqual(decide(lines, [issue(2, "CLOSED"), issue(7, "CLOSED")]), {
			kind: "reopen",
			number: 7,
			body: lines[0],
		});
	});
	test("closes the open issue with a comment when nothing is outdated", () => {
		assert.deepEqual(decide([], [issue(3, "OPEN")]), {
			kind: "close",
			number: 3,
			comment: closeComment,
		});
	});
	test("does nothing when nothing is outdated and no issue is open", () => {
		assert.deepEqual(decide([], [issue(3, "CLOSED")]), { kind: "nothing" });
		assert.deepEqual(decide([], []), { kind: "nothing" });
	});
});

describe("outdatedLines", () => {
	const row = (status: string): Row => ({
		pin: "jscpd",
		where: "a:1",
		pinned: "4.0.0",
		latest: "4.1.0",
		status,
	});
	test("one line per outdated row", () => {
		assert.deepEqual(outdatedLines([row("outdated"), row("ok")]), [
			"jscpd a:1 4.0.0 -> 4.1.0",
		]);
	});
	test("throws on unknown or unparsed rows", () => {
		assert.throws(() => outdatedLines([row("outdated"), row("unknown (x)")]));
		assert.throws(() => outdatedLines([row("unparsed")]));
	});
});
