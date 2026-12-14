/**
 * Path globs for the file-length and pr-size gates: `*`, `**`, `?` and `{a,b}`, matched
 * against a path relative to the repo root.
 */
const GLOB_TOKENS: Record<string, string> = {
	"**/": "(?:.*/)?",
	"**": ".*",
	"*": "[^/]*",
	"?": "[^/]",
	"{": "(?:",
	"}": ")",
	",": "|",
};

/** A glob as an anchored regex: `**` crosses folders, `*` and `?` stay inside one. */
export function globToRegExp(glob: string): RegExp {
	const source = glob
		.split(/(\*\*\/|\*\*|[*?{},])/)
		.map((part) => GLOB_TOKENS[part] ?? part.replace(/[.+^$()|[\]\\]/g, "\\$&"))
		.join("");
	return new RegExp(`^${source}$`);
}

export function isStringList(value: unknown): value is string[] {
	return (
		Array.isArray(value) && value.every((item) => typeof item === "string")
	);
}
