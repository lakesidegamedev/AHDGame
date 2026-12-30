import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

/** Switches whose systems were removed or always run. Split so this file never matches itself. */
const RETIRED = [
  ["politicalEconomyV2", "Enabled"],
  ["sprawlSizeWeighted", "Enabled"],
].map((parts) => parts.join(""));

it.each(RETIRED)("keeps the retired switch %s out of the source", (flag) => {
  let matches = "";
  try {
    matches = execFileSync("git", ["grep", "-lF", flag, "--", "src", "scripts"], {
      encoding: "utf8",
    });
  } catch (error) {
    // git grep exits 1 when nothing matches.
    if ((error as { status?: number }).status !== 1) throw error;
  }
  expect(matches).toBe("");
});
