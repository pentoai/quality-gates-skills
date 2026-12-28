/**
 * Tests for the Python template's check_test_assertions.py. It runs under python3 as a child
 * process on a temp `tests/` folder. The TypeScript half of the gate is a Vitest option, so
 * scripts/test-fixtures.sh proves it on a real run.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const script = join(
	import.meta.dirname,
	"../skills/quality-gates/templates/python/scripts/check_test_assertions.py",
);

function check(source: string, file = "test_x.py", args: string[] = []) {
	const dir = mkdtempSync(join(tmpdir(), "test-assertions-"));
	try {
		mkdirSync(join(dir, "tests"));
		writeFileSync(join(dir, "tests", file), source);
		return spawnSync("python3", ["-I", script, ...args], {
			cwd: dir,
			encoding: "utf8",
		});
	} finally {
		rmSync(dir, { recursive: true });
	}
}

const refused: Record<string, string> = {
	"a test that only runs code": "def test_a():\n    run()\n",
	"an empty test": "def test_a(): ...\n",
	"an async test": "async def test_a():\n    await run()\n",
	"a method of a Test class":
		"class TestRun:\n    def test_a(self):\n        run()\n",
	"a TestCase method":
		"class RunCase(unittest.TestCase):\n    def test_a(self):\n        run()\n",
	"a test inside an if": "if sys.platform:\n    def test_a():\n        run()\n",
	"a constant assert": "def test_a():\n    run()\n    assert True\n",
	"a mock assertion that is not called":
		"def test_a():\n    m.assert_called_once\n",
	"raises on something other than pytest":
		"def test_a():\n    parser.raises(ValueError)\n",
	"an expect with no matcher": "def test_a():\n    expect(page)\n",
	"an assert only in a decorator argument":
		"@parametrize(assert_all())\ndef test_a():\n    run()\n",
};

for (const [name, source] of Object.entries(refused)) {
	test(`refuses ${name}`, () => {
		const result = check(source);
		assert.equal(result.status, 1, result.stdout + result.stderr);
		assert.match(
			result.stdout,
			/^tests\/test_x\.py:\d+: test_a has no assertion$/m,
		);
		assert.match(result.stdout, /1 test\(s\) without an assertion\. Assert/);
	});
}

const accepted: Record<string, string> = {
	assert: "def test_a():\n    assert run() == 1\n",
	"assert inside a loop":
		"def test_a():\n    for x in run():\n        assert x\n",
	"assert False on an unreachable branch":
		"def test_a():\n    if run():\n        assert False\n",
	"pytest.raises": "def test_a():\n    with pytest.raises(E):\n        run()\n",
	"raises imported from pytest":
		"def test_a():\n    with raises(E):\n        run()\n",
	"pytest.warns": "def test_a():\n    with pytest.warns(W):\n        run()\n",
	"pytest.fail": "def test_a():\n    if run():\n        pytest.fail('ran')\n",
	"a mock assertion": "def test_a():\n    m.assert_called_once_with(1)\n",
	"a unittest assertion":
		"class RunCase(TestCase):\n    def test_a(self):\n        self.assertEqual(run(), 1)\n",
	"an assert_ helper": "def test_a():\n    _assert_valid(run())\n",
	"a Playwright matcher":
		"def test_a(page):\n    expect(page).to_have_title('x')\n",
	"a fixture named test_*":
		"@pytest.fixture(scope='module')\ndef test_client():\n    return run()\n",
	"a helper that is not a test": "def run_all():\n    run()\n",
	"a test_* method of a class pytest does not collect":
		"class FakeClient:\n    def test_connection(self):\n        return True\n",
	"a nested test_* function":
		"def test_a():\n    def test_inner():\n        run()\n    assert test_inner() is None\n",
};

for (const [name, source] of Object.entries(accepted)) {
	test(`accepts ${name}`, () => {
		const result = check(source);
		assert.equal(result.status, 0, result.stdout + result.stderr);
		assert.equal(result.stdout, "");
	});
}

test("lists every offending test with its own line", () => {
	const result = check(
		"def test_a():\n    run()\n\ndef test_b():\n    assert run()\n\ndef test_c():\n    run()\n",
	);
	assert.equal(result.status, 1);
	assert.match(result.stdout, /:1: test_a has.*\n.*:7: test_c has/);
	assert.doesNotMatch(result.stdout, /test_b/);
});

test("reads *_test.py and leaves other files alone", () => {
	const source = "def test_a():\n    run()\n";
	assert.equal(check(source, "x_test.py").status, 1);
	assert.equal(check(source, "conftest.py").status, 0);
});

test("exits 2 naming a file it cannot parse or find", () => {
	const broken = check("def broken(:\n");
	assert.equal(broken.status, 2);
	assert.match(broken.stderr, /test_x\.py: cannot be parsed/);
	const missing = check("", "test_x.py", ["test/typo.py"]);
	assert.equal(missing.status, 2);
	assert.match(missing.stderr, /typo\.py: cannot be parsed/);
});
