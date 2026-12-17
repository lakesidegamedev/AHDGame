import { describe, expect, it } from "vitest";
import { brokenPledges, pledgeOutcome, tallyPledges } from "./pledges";

const at = new Date(0);

describe("public vote pledges", () => {
  it("tallies each stance", () => {
    expect(
      tallyPledges({
        a: { stance: "for", at },
        b: { stance: "against", at },
        c: { stance: "undecided", at },
      })
    ).toEqual({ for: 1, against: 1, undecided: 1, total: 3 });
  });

  it("flags a committed pledge contradicted by the recorded vote", () => {
    const broken = brokenPledges(
      {
        a: { stance: "for", at },
        b: { stance: "against", at },
        c: { stance: "undecided", at },
      },
      { a: "against", b: "against", c: "for" }
    );
    expect(broken).toEqual([{ characterId: "a", stance: "for", vote: "against" }]);
  });

  it("counts an abstention against a committed pledge as broken", () => {
    expect(brokenPledges({ a: { stance: "for", at } }, { a: "abstain" })).toEqual([
      { characterId: "a", stance: "for", vote: "abstain" },
    ]);
  });

  it("reports kept, broken and pending outcomes", () => {
    expect(pledgeOutcome({ stance: "for", at }, "for")).toBe("kept");
    expect(pledgeOutcome({ stance: "for", at }, "against")).toBe("broken");
    expect(pledgeOutcome({ stance: "for", at }, undefined)).toBe("pending");
    expect(pledgeOutcome(undefined, "for")).toBe("none");
  });
});
