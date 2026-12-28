import { configDefaults, defineConfig } from "vitest/config";

/**
 * Coverage is gated where unit tests are the proof: the logic layers. Files whose only job is
 * to drive an external service are integration surfaces and are listed out here. The visual
 * and routing layers are pinned by the build and by e2e tests, so they are not counted.
 */
const EXTERNAL_SERVICE_DRIVERS: string[] = [];

export default defineConfig({
	resolve: { tsconfigPaths: true },
	test: {
		environment: "node",
		passWithNoTests: true,
		// A test that asserts nothing raises coverage and proves nothing, so it fails.
		expect: { requireAssertions: true },
		exclude: [
			...configDefaults.exclude,
			".agents/**",
			".claude/**",
			".next/**",
		],
		coverage: {
			provider: "v8",
			// lcov writes coverage/lcov.info, which the diff coverage step in verify.yml reads.
			reporter: ["text-summary", "json-summary", "lcov"],
			include: ["src/lib/**/*.ts"],
			exclude: ["**/*.test.ts", "**/*.d.ts", ...EXTERNAL_SERVICE_DRIVERS],
			thresholds: {
				"src/lib/**": { lines: 85, functions: 85 },
			},
		},
	},
});
