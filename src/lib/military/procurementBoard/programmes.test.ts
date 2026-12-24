import { describe, it, expect } from "vitest";
import { BOARD_PROGRAMMES, programmesFor } from "./programmes";

describe("BOARD_PROGRAMMES platform domains", () => {
  // An aircraft ordered in the marine component cannot be built by an air plant: the
  // delivery sweep refuses the contract with "This plant's current production line does
  // not supply the component this order requires." Airframes belong in the air arm.
  it.each([
    ["uh1-huey", "UH-1 Huey"],
    ["a4-skyhawk", "A-4 Skyhawk"],
    ["ah64-apache", "AH-64 Apache"],
    ["a6-intruder", "A-6 Intruder"],
    ["f4-phantom", "F-4 Phantom II"],
  ])("files %s (%s) under the air domain", (id, name) => {
    const programme = BOARD_PROGRAMMES.find((p) => p.id === id);
    expect(programme, id).toBeDefined();
    expect(programme?.name).toBe(name);
    expect(programme?.domain).toBe("air");
  });

  it("keeps aircraft out of the marine pool", () => {
    const marine = programmesFor(2027, "marine", 3).map((p) => p.id);
    expect(marine).not.toContain("ah64-apache");
    expect(marine).not.toContain("a4-skyhawk");
  });

  it("offers the AH-64 Apache to air plants", () => {
    const air = programmesFor(1986, "air", 3).map((p) => p.id);
    expect(air).toContain("ah64-apache");
  });
});
