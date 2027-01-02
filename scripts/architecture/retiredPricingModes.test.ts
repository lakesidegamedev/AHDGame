import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SOURCE = join(import.meta.dirname, "../../src");
const RETIRED = ["costPlus", "autoPricingStance", "AutoPricingStance"];
/** The migration names the fields it clears. */
const ALLOWED = ["lib/migrations/entries/2027-01-02-one-pricing-system.ts"];

describe("retired pricing modes", () => {
  it("leaves one way to price a site: a target, a lowest price and two tolerances", () => {
    const found = readdirSync(SOURCE, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"))
      .filter((file) => !file.includes(".test.") && !ALLOWED.includes(file))
      .filter((file) => {
        const text = readFileSync(join(SOURCE, file), "utf8");
        return RETIRED.some((name) => text.includes(name));
      });
    expect(found).toEqual([]);
  });
});
