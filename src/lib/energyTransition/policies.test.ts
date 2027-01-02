import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { NEUTRAL_TECH_EFFECTS } from "@/lib/constants/techTree/effects";
import { RESET_V2_SEED_REVISION } from "@/lib/resetVersions/rules";
import {
  foldTransitionPolicies,
  foldV2TransitionPolicies,
  loadTransitionPolicies,
  renewablesReliabilityEntries,
  sectorVintageYear,
  summarisePowerFleet,
  withEnergyTransition,
} from "./policies";
import { computeDisasterPenaltySplit } from "@/lib/crises/disasterMarginPenalty";
import { depositProspectCostMultiplier } from "./prospecting";
import { DEPOSIT_RESERVE_TURNS } from "@/lib/extraction/depletion";

describe("foldTransitionPolicies", () => {
  it("reads both law books into one policy per country", () => {
    const policies = foldTransitionPolicies([
      { legislationTypeId: "us.sec.carbonPrice", policyOptionIndex: 3, scope: "national" },
      { legislationTypeId: "uk.sec.coalPhaseOut", policyOptionIndex: 4, scope: "national" },
      { legislationTypeId: "uk.sec.criticalMineralsStockpile", policyOptionIndex: 4 },
      // Legacy ladder: index 0 is the strongest reform, index 3 no statute.
      { legislationTypeId: "ie_carbon_price", policyOptionIndex: 1, scope: "national" },
      { legislationTypeId: "ie_clean_power_standard", policyOptionIndex: 5, scope: "national" },
      { legislationTypeId: "ie_coal_phase_out", policyOptionIndex: 0, scope: "national" },
      { legislationTypeId: "de.sec.carbonPrice", policyOptionIndex: 2, scope: "national" },
      { legislationTypeId: "jp.sec.cleanPowerStandard", policyOptionIndex: 1, scope: "national" },
      { legislationTypeId: "cn.sec.coalPhaseOut", policyOptionIndex: 4, scope: "national" },
      { legislationTypeId: "us.sec.cleanPowerStandard", policyOptionIndex: 4, scope: "state" },
      { legislationTypeId: "us.sec.automationTax", policyOptionIndex: 4, scope: "national" },
    ]);
    expect(policies.get("US")).toEqual({
      carbonPrice: 3,
      coalPhaseOut: 0,
      cleanPowerStandard: 0,
      mineralsRecycling: 0,
    });
    expect(policies.get("UK")?.coalPhaseOut).toBe(4);
    expect(policies.get("UK")?.mineralsRecycling).toBe(4);
    expect(policies.get("IE")?.carbonPrice).toBe(3);
    expect(policies.get("IE")?.cleanPowerStandard).toBe(0);
    expect(policies.get("IE")?.coalPhaseOut).toBe(4);
    expect(policies.get("DE")?.carbonPrice).toBe(2);
    expect(policies.get("JP")?.cleanPowerStandard).toBe(1);
    expect(policies.get("CN")?.coalPhaseOut).toBe(4);
  });
});

describe("summarisePowerFleet", () => {
  const sectors = [
    {
      sectorType: "energy",
      strategyId: "wind",
      stateId: "a",
      countryId: "US",
      capitalStock: 90,
    },
    {
      sectorType: "energy",
      strategyId: "standard",
      stateId: "b",
      countryId: "US",
      capitalStock: 110,
    },
    {
      sectorType: "energy",
      strategyId: "wind",
      stateId: "c",
      countryId: "UK",
      capitalStock: 50,
    },
    {
      sectorType: "energy",
      strategyId: "grid_storage_utility",
      stateId: "c",
      countryId: "UK",
      capitalStock: 20,
    },
    { sectorType: "retail", strategyId: null, stateId: "a", countryId: "US", capitalStock: 999 },
  ];

  it("prices clean shares nationally and the renewables penalty by region", () => {
    const fleet = summarisePowerFleet(sectors);
    expect(fleet.cleanShareByCountry.get("US")).toBeCloseTo(0.45);
    expect(fleet.cleanShareByCountry.get("UK")).toBe(1);
    expect(fleet.renewablesPenaltyByState.get("a")).toBeGreaterThan(0);
    expect(fleet.renewablesPenaltyByState.has("b")).toBe(false);
    // Firmed at the target ratio.
    expect(fleet.renewablesPenaltyByState.has("c")).toBe(false);
  });

  it("lands the penalty on wind and solar output only, through the disaster channel", () => {
    const entries = renewablesReliabilityEntries(0.15);
    for (const strategyId of ["wind", "solar"]) {
      const hit = computeDisasterPenaltySplit(
        entries,
        { sectorType: "energy", strategyId },
        10,
        true
      );
      expect(hit.productionPenalty, strategyId).toBeCloseTo(-15);
    }
    for (const strategyId of ["nuclear", "hydroelectric", "gas_fired"]) {
      const miss = computeDisasterPenaltySplit(
        entries,
        { sectorType: "energy", strategyId },
        10,
        true
      );
      expect(miss.productionPenalty, strategyId).toBe(0);
    }
  });
});

describe("withEnergyTransition", () => {
  const context = {
    startingYear: 2027,
    policyByCountry: new Map([
      ["US", { carbonPrice: 4, coalPhaseOut: 0, cleanPowerStandard: 0, mineralsRecycling: 0 }],
    ]),
    cleanShareByCountry: new Map([["US", 0.4]]),
  };

  it("is neutral outside opted-in worlds", () => {
    expect(
      withEnergyTransition(NEUTRAL_TECH_EFFECTS, undefined, { countryId: "US" }, "energy", 2040)
    ).toBe(NEUTRAL_TECH_EFFECTS);
  });

  it("charges a coal plant under a carbon price and spares one abroad without laws", () => {
    const us = withEnergyTransition(
      NEUTRAL_TECH_EFFECTS,
      context,
      { countryId: "US", strategyId: "standard", capacityVintageYear: 2020 },
      "energy",
      2030
    );
    expect(us.inputRateMult.coal).toBeGreaterThan(1);
    const elsewhere = withEnergyTransition(
      NEUTRAL_TECH_EFFECTS,
      context,
      { countryId: "FR", strategyId: "standard", capacityVintageYear: 2020 },
      "energy",
      2030
    );
    expect(elsewhere).toBe(NEUTRAL_TECH_EFFECTS);
  });

  it("uses a stored vintage before the opening default", () => {
    expect(sectorVintageYear({ capacityVintageYear: 2031 }, "energy", 2027)).toBe(2031);
    expect(sectorVintageYear({ strategyId: "standard" }, "energy", 2027)).toBe(1999);
  });
});

describe("depositProspectCostMultiplier", () => {
  const cap = { resources: { iron: 10 }, extractedUnits: { iron: 5 * DEPOSIT_RESERVE_TURNS } };

  it("prices a half worked-out deposit at double from 2035 in the 2027 world only", () => {
    expect(depositProspectCostMultiplier(cap, "iron", { year: 2036, startingYear: 2027 })).toBe(2);
    expect(depositProspectCostMultiplier(cap, "iron", { year: 2030, startingYear: 2027 })).toBe(1);
    expect(depositProspectCostMultiplier(cap, "iron", { year: 2036, startingYear: 2007 })).toBe(1);
    expect(depositProspectCostMultiplier(null, "iron", { year: 2036, startingYear: 2027 })).toBe(1);
  });
});

describe("v2 energy transition policies (L30 / L63)", () => {
  it("maps enacted L30 and L63 levels into transition policy scores", () => {
    const clean = foldV2TransitionPolicies([
      { country: "US", familyId: "L30", choice: "far_left" },
    ]);
    expect(clean.get("US")).toEqual({
      carbonPrice: 4,
      coalPhaseOut: 4,
      cleanPowerStandard: 4,
      mineralsRecycling: 3,
    });

    const fossil = foldV2TransitionPolicies([
      { country: "US", familyId: "L30", choice: "far_right" },
      { country: "US", familyId: "L63", choice: "far_right" },
    ]);
    expect(fossil.get("US")).toEqual({
      carbonPrice: 0,
      coalPhaseOut: 0,
      cleanPowerStandard: 0,
      mineralsRecycling: 0,
    });

    const mixed = foldV2TransitionPolicies([
      { country: "US", familyId: "L30", choice: "far_left" },
      { country: "US", familyId: "L63", choice: "far_right" },
    ]);
    expect(mixed.get("US")).toEqual({
      carbonPrice: 2,
      coalPhaseOut: 2,
      cleanPowerStandard: 2,
      mineralsRecycling: 2,
    });
  });

  it("loads v2 L30/L63 transition policies when legislation v2 is active", async () => {
    const db = createMockDb();
    db.collection("statePolicies").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      preset: "2027-default",
      resetWorldId: "w-2027",
      currentTurn: 12,
      metricsSystemVersion: "v2",
      legislationSystemVersion: "v2",
      resetVersionSeeds: {
        metrics: {
          worldId: "w-2027",
          revision: RESET_V2_SEED_REVISION.metrics,
          countries: ["US"],
          sourceTurn: 1,
          completedAt: "2026-10-11T00:00:00.000Z",
          verificationHash: "m",
        },
        legislation: {
          worldId: "w-2027",
          revision: RESET_V2_SEED_REVISION.legislation,
          countries: ["US"],
          sourceTurn: 1,
          completedAt: "2026-10-11T00:00:00.000Z",
          verificationHash: "l",
        },
      },
    });
    db.collection("resetLawPrograms").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ country: "US", familyId: "L30", choice: "far_left" }]),
    });

    const policies = await loadTransitionPolicies(db as unknown as Db);
    expect(policies.get("US")).toEqual({
      carbonPrice: 4,
      coalPhaseOut: 4,
      cleanPowerStandard: 4,
      mineralsRecycling: 3,
    });
  });
});
