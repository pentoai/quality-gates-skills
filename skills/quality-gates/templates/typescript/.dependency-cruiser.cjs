// Architecture gate (dependency-cruiser): fails on circular imports and on imports that
// point up the layer stack. Run by `pnpm metrics:deps`, `pnpm verify`, the pre-commit and
// pre-push hooks and CI.
//
// LAYERS is the placeholder to fill in: path prefixes (regex fragments) ordered from the
// top layer to the bottom one, for example ["^src/app", "^src/features", "^src/lib"]. A layer
// may import itself and the layers below it, never one above. With LAYERS left empty the
// layer rule is inactive and only `no-circular` can fail.
const LAYERS = [];

const layerRules = LAYERS.flatMap((layer, index) => {
	const above = LAYERS.slice(0, index);
	if (above.length === 0) return [];
	return [
		{
			name: "layer-violation",
			comment: `${layer} must not import from a layer above it (${above.join(", ")}).`,
			severity: "error",
			from: { path: layer },
			to: { path: above },
		},
	];
});

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
	forbidden: [
		{
			name: "no-circular",
			comment: "Circular imports tangle modules so none can change or load alone.",
			severity: "error",
			from: {},
			to: { circular: true },
		},
		...layerRules,
	],
	options: {
		// Agent folders stay out of every gate.
		doNotFollow: { path: "node_modules" },
		exclude: { path: ["^\\.agents/", "^\\.claude/"] },
		tsConfig: { fileName: "tsconfig.json" },
		// swc parses the TypeScript: dependency-cruiser does not support the typescript 7 API
		// and would cruise 0 modules (a green gate that checks nothing) without it.
		parser: "swc",
		tsPreCompilationDeps: true,
	},
};
