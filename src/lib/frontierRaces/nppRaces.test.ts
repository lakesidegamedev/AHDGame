import { describe, expect, it, vi } from "vitest";
import { createMockDb } from "@/lib/test-utils/mockDb";

const tiers = vi.hoisted(() => ({ map: new Map<string, string>() }));
const era = vi.hoisted(() => ({ year: 2042 }));

vi.mock("@/lib/country/countryTier", () => ({
  loadCountryTiers: async () => ({
    tierOf: (id: string) => tiers.map.get(id) ?? "absent",
    registeredIds: [...tiers.map.keys()],
    backgroundIds: [],
  }),
}));
vi.mock("@/lib/era/context", () => ({ getEraContext: async () => ({ year: era.year }) }));

import { advanceNppFrontierRaces } from "./nppRaces";

describe("advanceNppFrontierRaces", () => {
  it("opens active 2027/2040s races and lets solvent NPP governments bid once per cadence turn", async () => {
    tiers.map = new Map([
      ["CN", "npp"],
      ["DE", "npp"],
      ["US", "player"],
    ]);
    const db = createMockDb();
    db.collection("governmentFormations")
      .find()
      .toArray.mockResolvedValue([{ _id: "CN" }, { _id: "DE" }, { _id: "US" }]);
    db.collection("federalBudget")
      .find()
      .toArray.mockResolvedValue([
        { countryId: "CN", treasuryBalance: 50_000_000_000_000, gdp: 20_000_000_000_000 },
        { countryId: "DE", treasuryBalance: 20_000_000_000_000, gdp: 6_000_000_000_000 },
        { countryId: "US", treasuryBalance: 30_000_000_000_000, gdp: 30_000_000_000_000 },
      ]);
    db.collection("frontierRaces").find().toArray.mockResolvedValue([]);
    db.collection("frontierRaces").bulkWrite.mockResolvedValue({
      modifiedCount: 1,
      upsertedCount: 0,
    });

    const fund = vi.fn(async (_req: { entityId: string }) => ({
      ok: true as const,
      points: 30,
      total: 30,
      progress: 0.01,
    }));
    const quoteCost = vi.fn(async () => ({
      anchor: 750_000_000,
      local: 750_000_000,
      currency: "USD" as const,
    }));

    const placed = await advanceNppFrontierRaces(db as never, 816, { fund, quoteCost });
    expect(placed).toBe(4);
    expect(fund).toHaveBeenCalled();
    expect(fund.mock.calls.every((call) => call[0].entityId !== "US")).toBe(true);
  });

  it("skips non-cadence turns and pre-2027 eras", async () => {
    const db = createMockDb();
    const fund = vi.fn();
    const quoteCost = vi.fn();
    expect(await advanceNppFrontierRaces(db as never, 815, { fund, quoteCost })).toBe(0);
    era.year = 2020;
    expect(await advanceNppFrontierRaces(db as never, 816, { fund, quoteCost })).toBe(0);
    era.year = 2042;
    expect(fund).not.toHaveBeenCalled();
  });
});
