import { describe, expect, it } from "vitest";
import { readFundedGroupCloseMeta, type FundedGroupCloseMeta } from "./fundedGroupSupplyHost";

describe("readFundedGroupCloseMeta", () => {
  it("returns null when close metadata has no group supply rebates", () => {
    expect(readFundedGroupCloseMeta(undefined)).toBeNull();
    expect(readFundedGroupCloseMeta({})).toBeNull();
  });

  it("maps paid rebates, received rebates, group inputs, and corp net deltas cleanly", () => {
    const meta: FundedGroupCloseMeta = {
      paidBySector: { "sec-seller": 100 },
      receivedBySector: { "sec-buyer": 100 },
      netDeltaByCorp: { "corp-seller": -100, "corp-buyer": 100 },
      inputsBySector: {
        "sec-buyer": [{ commodity: "energy", units: 25, grossAnchor: 100, rebateAnchor: 100 }],
        "sec-priority-only": [{ commodity: "steel", units: 10, grossAnchor: 50, rebateAnchor: 0 }],
      },
    };
    const parsed = readFundedGroupCloseMeta({ groupSupplyRebates: meta });
    expect(parsed).not.toBeNull();
    expect(parsed!.netDeltaByCorp).toEqual({ "corp-seller": -100, "corp-buyer": 100 });
    expect(parsed!.forSector("sec-seller")).toEqual({ paid: 100, received: 0 });
    expect(parsed!.forSector("sec-buyer")).toEqual({
      paid: 0,
      received: 100,
      inputs: [{ commodity: "energy", units: 25, grossAnchor: 100, rebateAnchor: 100 }],
    });
    expect(parsed!.forSector("sec-priority-only")).toEqual({
      paid: 0,
      received: 0,
      inputs: [{ commodity: "steel", units: 10, grossAnchor: 50, rebateAnchor: 0 }],
    });
    expect(parsed!.forSector("sec-unrelated")).toBeUndefined();
  });
});
