import { defineConfig } from "vitest/config";
import path from "path";
import { BalancedTestSequencer } from "./scripts/ci/balancedTestSequencer";
import { buildGlobPatterns, partitionTestFiles } from "./scripts/ci/testIsolation";
// TODO: Consider adding E2E test configuration support in future iterations

const { fast, isolated } = partitionTestFiles(__dirname);

const sharedResolve = {
  alias: {
    "@": path.resolve(__dirname, "./src"),
    "@shared": path.resolve(__dirname, "./src/shared"),
  },
};

export default defineConfig({
  test: {
    // Dynamic route imports can exceed 5s under parallel load on slower machines/CI.
    testTimeout: 15_000,
    environment: "node",
    // Worker threads rather than vitest's default child-process forks.
    // Forks give each worker its own heap, whereas threads share one heap inside
    // CI's runner memory limit.
    //
    // Split test files into two projects:
    // - `fast` (`isolate: false`): pure unit tests that do not mock modules,
    //   use DOM environments, stub globals, or mutate process.env share a worker
    //   module graph so shared libraries are imported and transformed once per worker.
    // - `isolated` (`isolate: true`): mocked, TSX/DOM, integration, Mongo,
    //   architecture, and stateful suites keep full per-file worker isolation.
    pool: "threads",
    sequence: { sequencer: BalancedTestSequencer },
    globals: true,
    setupFiles: ["./tests/setup.ts"],
    projects: [
      {
        extends: true,
        test: {
          name: "fast",
          isolate: false,
          include: buildGlobPatterns(fast),
          setupFiles: ["./tests/setup.ts"],
        },
        resolve: sharedResolve,
      },
      {
        extends: true,
        test: {
          name: "isolated",
          isolate: true,
          include: buildGlobPatterns(isolated),
          setupFiles: ["./tests/setup.ts"],
        },
        resolve: sharedResolve,
      },
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: ["src/lib/**/*.{ts,tsx}"],
      exclude: ["**/*.test.ts", "**/*.test.tsx", "**/test-utils/**"],
    },
  },
  resolve: sharedResolve,
});
