import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { seedRURegions, seedRUStateMetrics, seedRUBaselines } from "@/lib/countries/ru/seedRU";
import { buildColdWarUnionStates } from "@/lib/countries/ru/data/coldWarRepublicStates";
import { buildColdWarUnionBalanceSheet } from "@/lib/countries/ru/data/coldWarUnionBalanceSheet";
import { reconcileStateGdpWithNationalSeeds } from "./reconcileStateGdp";
import { purgeColdWarRepublicCountries } from "./purgeColdWarRepublicCountries";
import { seedRuBudgets } from "@/lib/countries/ru/seedRuBudgets";

describe.each([
  ["1953-default", ["SU_UKR", "SU_BLR", "SU_EE", "SU_LV", "SU_LT"]],
  // Ukraine is a country of its own in 1979.
  ["1979-default", ["SU_BLR", "SU_EE", "SU_LV", "SU_LT"]],
] as const)("%s Union seed integration", (preset, republics) => {
  it("writes the canonical RU regions only when the new world mode is selected", async () => {
    for (const enabled of [false, true]) {
      const db = createMockDb();
      await seedRURegions(db as unknown as Db, false, () => {}, preset, enabled);
      const operations = db.collectionMocks.states.bulkWrite.mock.calls[0][0];
      const ids = operations.map(
        (operation: { updateOne: { filter: { _id: string } } }) => operation.updateOne.filter._id
      );
      expect(ids.filter((id: string) => id.startsWith("SU_"))).toEqual(enabled ? republics : []);
      expect(ids).toHaveLength(14 + (enabled ? republics.length : 0));
    }
  });
  it("seeds metrics and baseline targets for every new republic", async () => {
    const db = createMockDb();
    await seedRUStateMetrics(db as unknown as Db, false, () => {}, preset, true);
    await seedRUBaselines(db as unknown as Db, false, () => {}, preset, true);
    const updateBaseline = db.collectionMocks.stateBaselines.updateOne;
    for (const id of republics) {
      expect(updateBaseline).toHaveBeenCalledWith({ _id: id }, expect.any(Object), {
        upsert: true,
      });
    }
    expect(db.collection("macroMetrics").bulkWrite).toHaveBeenCalledTimes(14 + republics.length);
  });
  it("does not re-scale the combined regions back to the old RU GDP", async () => {
    const db = createMockDb();
    const rows = buildColdWarUnionStates(preset);
    db.collection("states").find.mockReturnValue({ toArray: async () => rows });
    const results = await reconcileStateGdpWithNationalSeeds(
      db as unknown as Db,
      () => {},
      preset,
      ["RU"]
    );
    const union = results.find((result) => result.countryId === "RU");
    expect(union?.nationalGdp).toBe(buildColdWarUnionBalanceSheet(preset).gdp);
    expect(union?.applied).toBe(false);
    expect(db.collection("states").bulkWrite).not.toHaveBeenCalled();
  });
  it("writes one Union national budget with the combined balance sheet", async () => {
    const db = createMockDb();
    db.collection("states").find.mockReturnValue({
      toArray: async () => buildColdWarUnionStates(preset),
    });
    db.collection("gameConfig").findOne.mockResolvedValue(null);
    await seedRuBudgets(db as unknown as Db, false, () => {}, preset, true);
    const writes = db.collection("federalBudget").updateOne.mock.calls;
    expect(writes).toHaveLength(1);
    const budget = writes[0][1].$set;
    const expected = buildColdWarUnionBalanceSheet(preset);
    expect(budget.countryId).toBe("RU");
    expect(budget.gdp).toBe(expected.gdp);
    expect(budget.debt.principal).toBe(expected.debt.principal);
    expect(budget.treasuryBalance).toBe(expected.treasuryBalance);
  });
});

it("keeps Ukraine when it is a country of its own", async () => {
  const db = createMockDb();
  await purgeColdWarRepublicCountries(db as unknown as Db, "1979-default");
  expect(db.collection("federalBudget").deleteMany).toHaveBeenCalledWith({
    countryId: { $in: ["BLR", "BAL"] },
  });
});

it("purges only the replaced countries and their old source region records", async () => {
  const db = createMockDb();
  await purgeColdWarRepublicCountries(db as unknown as Db, "1953-default");
  expect(db.collection("federalBudget").deleteMany).toHaveBeenCalledWith({
    countryId: { $in: ["UKR", "BLR", "BAL"] },
  });
  expect(db.collection("enactedLaws").deleteMany).toHaveBeenCalledWith({
    countryId: { $in: ["UKR", "BLR", "BAL"] },
  });
  expect(db.collection("macroMetrics").deleteMany).toHaveBeenCalledWith(
    expect.objectContaining({
      _id: { $in: expect.arrayContaining(["UKR_KYI", "BLR_MIN", "BAL_EST"]) },
    })
  );
  expect(db.collection("states").deleteMany).toHaveBeenCalledWith({
    _id: { $in: ["SU_UKR", "SU_BLR", "SU_EE", "SU_LV", "SU_LT"] },
  });
});
