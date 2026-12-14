"""Fail a pull request that adds a dependency PyPI does not have, or one not pinned with `==`.

Agents sometimes add a package that does not exist (a hallucinated name) or a loose range
(`>=1.2`, `~=1.2`, `==1.*`, no version at all); the templates pin with `==` (import-linter,
pip-audit, diff-cover, mutmut).

Usage: python scripts/check_new_deps.py --base <ref> [--index-url <url>]

It compares `[project] dependencies`, `[project.optional-dependencies]`,
`[dependency-groups]` and `[tool.uv] dev-dependencies` of every pyproject.toml the pull
request changes (`git diff <base>...HEAD`) with the same file on the merge base. A name (PEP
503 normalised) that was not there is added; a changed version of an existing dependency is
not. A uv workspace member is left out. Each added dependency must be pinned with `==x.y.z`
(or `===`), without a wildcard, to a version that exists on the index (`--index-url`, a PEP
691 simple index, default https://pypi.org/simple). A direct URL (`name @ git+https://...`)
or another `[tool.uv.sources]` entry is not a PyPI version and fails.

With no dependency added it prints one line and exits 0. Otherwise it prints a table (also
written to the GitHub job summary) and exits 1 when a row fails. A script absent on the base
passes with a notice (first adoption: the pull request that adds the gates adds the tools).
Exit 2 means the base ref, git, a pyproject.toml or the index could not be read: never a
silent pass. Standard library only, so the runner's python3 (3.11+) runs it.
"""

import json
import os
import re
import subprocess
import sys
import tomllib
import urllib.error
import urllib.request
from typing import Any, NamedTuple

SCRIPT = "scripts/check_new_deps.py"
SKIPPED_DIRS = re.compile(r"(?:^|/)(?:\.venv|node_modules|\.agents|\.claude)/")
REQUIREMENT = re.compile(r"^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(.*)$")
PIN = re.compile(r"^\(?\s*===?\s*([^\s,;*()]+)\s*\)?$")
FIX = (
    "Remove a package PyPI does not have and use the real one (check its name on pypi.org). "
    'Pin each added dependency with `uv add "name==x.y.z"`; never use a range, a wildcard, a '
    "URL or a git source to pass."
)


class NewDepsError(Exception):
    pass


class Added(NamedTuple):
    manifest: str
    section: str
    name: str
    spec: str


class Row(NamedTuple):
    dep: Added
    registry: str
    pinned: str
    ok: bool


def git(*args: str) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            ["git", *args], capture_output=True, text=True, check=False
        )
    except OSError as error:
        raise NewDepsError(f"git cannot be run ({error})") from error


def merge_base(base: str) -> str:
    result = git("merge-base", base, "HEAD")
    if result.returncode != 0:
        raise NewDepsError(
            f"base ref {base} cannot be read; fetch it first "
            "(actions/checkout fetch-depth: 0)"
        )
    return result.stdout.strip()


def changed_manifests(base: str) -> list[str]:
    result = git("diff", "--name-only", "-z", "--diff-filter=ACMR", f"{base}...HEAD")
    if result.returncode != 0:
        raise NewDepsError(f"git diff against {base} failed")
    return [
        path
        for path in result.stdout.split("\0")
        if path.rsplit("/", 1)[-1] == "pyproject.toml" and not SKIPPED_DIRS.search(path)
    ]


def normalise(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def read_toml(ref: str, path: str) -> dict[str, Any]:
    result = git("show", f"{ref}:./{path}")
    if result.returncode != 0:
        return {}
    try:
        return tomllib.loads(result.stdout)
    except tomllib.TOMLDecodeError as error:
        raise NewDepsError(f"{path} at {ref}: not valid TOML ({error})") from error


def table_at(doc: dict[str, Any], *keys: str) -> dict[str, Any]:
    for key in keys:
        value = doc.get(key)
        doc = value if isinstance(value, dict) else {}
    return doc


def sections(doc: dict[str, Any]) -> list[tuple[str, list[Any]]]:
    project = table_at(doc, "project")
    found = [("project.dependencies", project.get("dependencies", []))]
    for extra, deps in table_at(project, "optional-dependencies").items():
        found.append((f"optional-dependencies.{extra}", deps))
    for group, deps in table_at(doc, "dependency-groups").items():
        found.append((f"dependency-groups.{group}", deps))
    found.append(
        (
            "tool.uv.dev-dependencies",
            table_at(doc, "tool", "uv").get("dev-dependencies", []),
        )
    )
    return [(name, deps) for name, deps in found if isinstance(deps, list)]


def dependencies(ref: str, path: str) -> dict[str, Added]:
    found: dict[str, Added] = {}
    for section, deps in sections(read_toml(ref, path)):
        # `{ include-group = "dev" }` entries in a dependency group are not packages.
        for requirement in (dep for dep in deps if isinstance(dep, str)):
            match = REQUIREMENT.match(requirement)
            if match:
                name = normalise(match.group(1))
                found[name] = Added(path, section, name, match.group(2).strip())
    return found


def sources(path: str) -> dict[str, Any]:
    raw = table_at(read_toml("HEAD", path), "tool", "uv", "sources")
    return {normalise(name): source for name, source in raw.items()}


def added(base: str) -> list[tuple[Added, Any]]:
    found: list[tuple[Added, Any]] = []
    for manifest in changed_manifests(base):
        before, uv_sources = dependencies(base, manifest), sources(manifest)
        found += [
            (dep, uv_sources.get(name))
            for name, dep in dependencies("HEAD", manifest).items()
            if name not in before
        ]
    return found


def pinned_version(spec: str) -> str | None:
    """The exact version a requirement pins (markers after `;` aside), or None."""
    match = PIN.match(spec.split(";", 1)[0].strip())
    return match.group(1) if match else None


def canonical(version: str) -> str:
    return re.sub(r"(?:\.0+)+$", "", version.lower().removeprefix("v"))


def lookup(index: str, name: str, version: str | None) -> str:
    url = f"{index.rstrip('/')}/{name}/"
    request = urllib.request.Request(
        url, headers={"Accept": "application/vnd.pypi.simple.v1+json"}
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            body = json.load(response)
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return "no such package"
        raise NewDepsError(f"{url} answered HTTP {error.code}") from error
    except (urllib.error.URLError, OSError, ValueError) as error:
        raise NewDepsError(f"{url} cannot be read ({error})") from error
    if version is None:
        return "found"
    versions = body.get("versions") if isinstance(body, dict) else None
    known = (
        {canonical(str(v)) for v in versions} if isinstance(versions, list) else set()
    )
    return "found" if canonical(version) in known else "no such version"


def check(dep: Added, source: Any, index: str) -> Row:
    if isinstance(source, dict) and source.get("workspace") is True:
        return Row(dep, "workspace", "workspace", ok=True)
    version = pinned_version(dep.spec)
    pinned = "yes" if version else "no (use ==x.y.z)"
    if source is not None or dep.spec.startswith("@"):
        return Row(dep, "not a PyPI package", pinned, ok=False)
    found = lookup(index, dep.name, version)
    return Row(dep, found, pinned, ok=found == "found" and version is not None)


def table(rows: list[Row]) -> list[str]:
    def line(values: list[str]) -> str:
        return f"| {' | '.join(values)} |"

    header = ["Package", "Spec", "Manifest", "Section", "Registry", "Pinned", "Result"]
    cells = [
        [
            r.dep.name,
            r.dep.spec or "(none)",
            r.dep.manifest,
            r.dep.section,
            r.registry,
            r.pinned,
            "ok" if r.ok else "FAIL",
        ]
        for r in rows
    ]
    return [line(header), line(["---"] * len(header)), *map(line, cells)]


def parse_args(argv: list[str]) -> tuple[str, str]:
    def value(flag: str) -> str:
        return argv[argv.index(flag) + 1] if flag in argv[:-1] else ""

    base = value("--base")
    if not base or base.startswith("--"):
        raise NewDepsError(
            "no base ref; usage: python scripts/check_new_deps.py --base <ref> "
            "[--index-url <url>]"
        )
    return base, value("--index-url") or "https://pypi.org/simple"


def summarize(lines: list[str]) -> None:
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as handle:
            handle.write("### New dependencies\n\n" + "\n".join(lines) + "\n")


def main(argv: list[str]) -> int:
    base, index = parse_args(argv)
    start = merge_base(base)
    if git("cat-file", "-e", f"{start}:./{SCRIPT}").returncode != 0:
        print(
            f"new-deps: {SCRIPT} is not on {base}; first adoption, nothing to compare."
        )
        return 0
    deps = added(start)
    if not deps:
        print("new-deps: no dependencies added.")
        return 0
    rows = [check(dep, source, index) for dep, source in deps]
    lines = table(rows)
    summarize(lines)
    failed = sum(1 for row in rows if not row.ok)
    if not failed:
        print(
            "\n".join([f"new-deps: {len(rows)} dependency(ies) added, all ok.", *lines])
        )
        return 0
    head = f"new-deps: {failed} of {len(rows)} added dependency(ies) failed."
    print("\n".join([head, *lines, FIX]), file=sys.stderr)
    return 1


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except NewDepsError as error:
        print(f"new-deps: {error}", file=sys.stderr)
        sys.exit(2)
