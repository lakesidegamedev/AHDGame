// The turn schedule lives in its own process so web restarts leave turns running.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const BUNDLE_RELATIVE_PATH = ".next/turn-worker.cjs";

interface TurnWorkerRuntime {
  main: () => Promise<void>;
}

/** Runs the prebuilt production worker bundle when present, falling back to TypeScript runtime. */
export async function main(): Promise<void> {
  const bundlePath = resolve(process.cwd(), BUNDLE_RELATIVE_PATH);
  if (
    !process.env.VITEST &&
    process.env.AHD_TURN_WORKER_NO_BUNDLE !== "1" &&
    existsSync(bundlePath)
  ) {
    const require = createRequire(import.meta.url);
    const runtime = require(bundlePath) as TurnWorkerRuntime;
    return runtime.main();
  }
  const runtime = await import("./turn-worker-runtime");
  return runtime.main();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error("[turn-worker] fatal:", error);
    process.exit(1);
  });
}
