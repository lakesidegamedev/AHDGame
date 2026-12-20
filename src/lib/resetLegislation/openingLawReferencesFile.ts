import { readFileSync } from "node:fs";
import path from "node:path";

let cachedReferences: readonly unknown[] | null = null;

/** Load opening law crosswalk JSON lazily at runtime instead of bundling it statically. */
export function readOpeningLawReferencesJson<T>(): readonly T[] {
  if (!cachedReferences) {
    const filePath = path.join(
      process.cwd(),
      "src",
      "lib",
      "resetLegislation",
      "openingLawReferences.json"
    );
    cachedReferences = JSON.parse(readFileSync(filePath, "utf8")) as readonly unknown[];
  }
  return cachedReferences as readonly T[];
}
