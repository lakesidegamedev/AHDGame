import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { buildSectorDetails, type SectorRowContext } from "./sectorRows";
import { buildPhysicalPnl } from "./physicalPnl";

function context(turns: number[]): SectorRowContext {
  const sectors = turns.map((turn, i) => ({
    _id: new ObjectId(),
    corporationId: new ObjectId(),
    stateId: `S${i}`,
    countryId: "US",
    sectorType: "energy",
    revenue: 0,
    workers: 0,
    plants: [{ _id: new ObjectId() }],
    producerSettlement: { turn, offeredUnits: 100, soldUnits: i ? 20 : 80, products: [] },
  }));
  return {
    corporation: { _id: new ObjectId(), countryId: "US", type: "energy" },
    sectors,
    currentTurn: 10,
    plantsMode: true,
    revenueRealizationRatio: 1,
    restatement: { toCorpCurrency: (value: number) => value, toAnchor: (value: number) => value },
    tariffs: { allTariffs: [], activeFtaPairs: [], activeSubsidies: [] },
    tariffLookups: {
      blendPresenceKeys: new Set(),
      ftaCoverage: { byCountryEconomyWide: new Map(), bySectorType: new Map() },
    },
    stateCtx: {
      states: [],
      stateMetricsMap: new Map(),
      stateCountryMap: new Map(),
      stateNameMap: new Map(),
      stateResourceCapacityByState: new Map(),
      politicalBaseModifiersByState: new Map(),
      macroByCountry: new Map(),
      sociByCountry: new Map(),
      investorConfidenceByCountry: new Map(),
      economicModelByCountry: new Map(),
    },
    marketCtx: {
      marketShareBySectorId: new Map(),
      globalBalances: new Map(),
      nationalBalancesByCountry: new Map(),
      rawStateBalances: new Map(),
      globalPriceRatioByCommodity: new Map(),
    },
  } as unknown as SectorRowContext;
}

describe("settled sales across sector rows", () => {
  it("refuses to blend the completed turn with an older receipt", () => {
    const mixed = buildSectorDetails(context([10, 9]));
    expect(buildPhysicalPnl(true, mixed.physicalRollups, 2)?.settledSalesShare).toBeNull();
    const same = buildSectorDetails(context([10, 10]));
    expect(buildPhysicalPnl(true, same.physicalRollups, 2)?.settledSalesShare).toBe(0.5);
  });
});
