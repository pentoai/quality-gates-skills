/**
 * Tests for the Python template's check_test_skips.py. It runs under python3 as a child process
 * on a temp `tests/` folder holding one test file.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const script = join(
	import.meta.dirname,
	"../skills/quality-gates/templates/python/scripts/check_test_skips.py",
);

function check(source: string) {
	const dir = mkdtempSync(join(tmpdir(), "test-skips-"));
	try {
		mkdirSync(join(dir, "tests"));
		writeFileSync(join(dir, "tests", "test_x.py"), source);
		return spawnSync("python3", ["-I", script], { cwd: dir, encoding: "utf8" });
	} finally {
		rmSync(dir, { recursive: true });
	}
}

const header = "import sys\nimport pytest\nfrom pytest import mark\n\n";

const refused: Record<string, string> = {
	"bare skip": "@pytest.mark.skip\ndef test_a() -> None: ...\n",
	"skip()": "@pytest.mark.skip()\ndef test_a() -> None: ...\n",
	"empty reason": '@pytest.mark.skip(reason="")\ndef test_a() -> None: ...\n',
	skipif:
		'@pytest.mark.skipif(sys.platform == "win32")\ndef test_a() -> None: ...\n',
	xfail: "@pytest.mark.xfail(strict=True)\ndef test_a() -> None: ...\n",
	"mark imported from pytest": "@mark.skip\ndef test_a() -> None: ...\n",
	pytestmark: "pytestmark = pytest.mark.xfail\n",
	"pytest.param marks":
		'@pytest.mark.parametrize("x", [pytest.param(1, marks=pytest.mark.skip)])\ndef test_a(x: int) -> None: ...\n',
	"pytest.skip() call": "def test_a() -> None:\n    pytest.skip()\n",
};

for (const [name, body] of Object.entries(refused)) {
	test(`refuses ${name} without a reason`, () => {
		const result = check(header + body);
		assert.equal(result.status, 1, result.stdout + result.stderr);
		assert.match(result.stdout, /tests\/test_x\.py:\d+: .* has no reason/);
		assert.match(result.stdout, /Make it pass or delete it/);
	});
}

test("accepts skip, skipif, xfail and calls that give a reason", () => {
	const result = check(
		`${header}@pytest.mark.skip(reason="needs Linux")
@pytest.mark.skipif(sys.platform == "win32", reason="POSIX file modes")
@pytest.mark.xfail(reason="upstream bug #12", strict=True)
def test_a() -> None:
    pytest.skip("no network")
    pytest.xfail(reason="flaky upstream")
`,
	);
	assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("exits 2 naming a file it cannot parse", () => {
	const result = check("def broken(:\n");
	assert.equal(result.status, 2);
	assert.match(result.stderr, /test_x\.py: cannot be parsed/);
});
