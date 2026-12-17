import { describe, expect, it } from "vitest";
import { selectExcessSectorsForOrder } from "./antitrustComply";

describe("selectExcessSectorsForOrder", () => {
  it("picks the minimum smallest sectors to drop below threshold when listing or spinning off", () => {
    const res = selectExcessSectorsForOrder({
      corpSectors: [
        { id: "s1", revenue: 100, bookValueAnchor: 1000 },
        { id: "s2", revenue: 200, bookValueAnchor: 2000 },
        { id: "s3", revenue: 400, bookValueAnchor: 4000 },
      ],
      groupRevenue: 700,
      industryTotalRevenue: 1000,
      thresholdPercent: 50,
      destroysSupply: false,
    });
    // Removing s1 (100) + s2 (200) = 300 -> 400/1000 = 40% < 50%
    expect(res.meetsThresholdAfter).toBe(true);
    expect(res.selected.map((s) => s.id)).toEqual(["s1", "s2"]);
  });

  it("accounts for shrinking industry denominator when abandoning plants", () => {
    const res = selectExcessSectorsForOrder({
      corpSectors: [
        { id: "s1", revenue: 100, bookValueAnchor: 1000 },
        { id: "s2", revenue: 200, bookValueAnchor: 2000 },
        { id: "s3", revenue: 400, bookValueAnchor: 4000 },
      ],
      groupRevenue: 700,
      industryTotalRevenue: 1000,
      thresholdPercent: 50,
      destroysSupply: true,
    });
    // After s1 (100): 600/900 = 66.7%
    // After s1+s2 (300): 400/700 = 57.1% (still >= 50%!)
    // After s1+s2+s3 (700): 0/300 = 0% < 50%
    expect(res.meetsThresholdAfter).toBe(true);
    expect(res.selected.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
  });

  it("returns empty selection when group is already below threshold", () => {
    const res = selectExcessSectorsForOrder({
      corpSectors: [{ id: "s1", revenue: 100, bookValueAnchor: 1000 }],
      groupRevenue: 400,
      industryTotalRevenue: 1000,
      thresholdPercent: 50,
      destroysSupply: false,
    });
    expect(res.meetsThresholdAfter).toBe(true);
    expect(res.selected).toEqual([]);
  });
});
