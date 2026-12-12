import { describe, expect, it } from "vitest";
import { assortmentProfile } from "./assortment";

describe("assortmentProfile", () => {
  it("gives single-good specialists higher service, lower elasticity, lower spoilage, and zero complexity", () => {
    const spec = assortmentProfile(1, 3);
    const mid = assortmentProfile(2, 3);
    const gen = assortmentProfile(3, 3);

    expect(spec.focusStyle).toBe("specialist");
    expect(mid.focusStyle).toBe("focused");
    expect(gen.focusStyle).toBe("generalist");

    expect(spec.serviceMultiplier).toBeGreaterThan(mid.serviceMultiplier);
    expect(mid.serviceMultiplier).toBeGreaterThan(gen.serviceMultiplier);

    expect(spec.elasticityMultiplier).toBeLessThan(mid.elasticityMultiplier);
    expect(mid.elasticityMultiplier).toBeLessThan(gen.elasticityMultiplier);

    expect(spec.spoilageMultiplier).toBeLessThan(gen.spoilageMultiplier);
    expect(spec.complexityCostPerUnit).toBe(0);
    expect(gen.complexityCostPerUnit).toBeGreaterThan(mid.complexityCostPerUnit);
  });
});
