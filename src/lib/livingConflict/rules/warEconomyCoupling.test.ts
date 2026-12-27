import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { RUSSIA_UKRAINE_DEF } from "../defs/russiaUkraine";
import { normalizeConflictState } from "../engine";
import {
  advanceRussiaUkraineCouplingTurn,
  loadBackerLiveEconomySnapshot,
} from "../warEconomyLoader";
import { evaluateWarEconomyCoupling } from "./warEconomyCoupling";

function warState(tracks: Record<string, number> = {}, status: "active" | "closed" = "active") {
  return normalizeConflictState(RUSSIA_UKRAINE_DEF, {
    defKey: RUSSIA_UKRAINE_DEF.key,
    hasOpened: status === "active",
    status,
    phaseLevel: 5,
    tracks: {
      sanctionsPressure: 60,
      warWeariness: 55,
      westernAid: 55,
      coercivePressure: 65,
      russianEconomicStrain: 40,
      ...tracks,
    },
  });
}

describe("war economy coupling rules", () => {
  it("raises strain and war weariness under acute NPP fiscal, macro, and readiness stress", () => {
    const result = evaluateWarEconomyCoupling(warState({ sanctionsPressure: 80 }), {
      mode: "npp",
      treasuryPctGdp: -0.15,
      debtToGdpRatio: 0.95,
      gdpGrowthPct: -3,
      inflationRatePct: 16,
      militaryReadiness: 35,
      domesticStability: 35,
    });
    expect(result.observedStrain).toBeGreaterThanOrEqual(65);
    expect(result.trackDeltas.russianEconomicStrain).toBe(8);
    expect(result.trackDeltas.warWeariness).toBe(3);
    expect(result.trackDeltas.coercivePressure).toBe(-2);
  });

  it("supports coercive capacity when the NPP economy remains resilient", () => {
    const result = evaluateWarEconomyCoupling(
      warState({
        sanctionsPressure: 10,
        warWeariness: 15,
        westernAid: 15,
        russianEconomicStrain: 30,
      }),
      {
        mode: "npp",
        treasuryPctGdp: 0.08,
        debtToGdpRatio: 0.2,
        gdpGrowthPct: 3.5,
        inflationRatePct: 3,
        militaryReadiness: 85,
        domesticStability: 75,
      }
    );
    expect(result.observedStrain).toBeLessThanOrEqual(35);
    expect(result.trackDeltas.coercivePressure).toBe(2);
    expect(result.trackDeltas.warWeariness).toBe(-1);
  });

  it("falls back cleanly to Tier-2 background macro indicators", () => {
    const result = evaluateWarEconomyCoupling(
      warState({ sanctionsPressure: 75, warWeariness: 70, westernAid: 65 }),
      {
        mode: "background",
        domesticStability: 38,
        macroOutputFactor: 0.72,
        gdpGrowthPct: -2,
        treasuryPctGdp: 0.14,
      }
    );
    expect(result.observedStrain).toBeGreaterThan(50);
    expect(result.trackDeltas.russianEconomicStrain).toBeGreaterThan(0);
  });

  it("no-ops when snapshot is unavailable or conflict is closed", () => {
    expect(evaluateWarEconomyCoupling(warState(), { mode: "unavailable" }).trackDeltas).toEqual({});
    expect(
      evaluateWarEconomyCoupling(warState({}, "closed"), {
        mode: "npp",
        treasuryPctGdp: -0.2,
      }).trackDeltas
    ).toEqual({});
  });
});

describe("war economy loader", () => {
  it("loads projected NPP documents when federalBudget exists", async () => {
    const db = createMockDb();
    db.collection("federalBudget");
    db.collection("governmentApprovals");
    db.collection("militaryUnits");
    db.collection("macroCountries");

    db.collectionMocks.federalBudget!.findOne.mockResolvedValue({
      gdp: 2_000_000,
      gdpSmoothed: 2_000_000,
      treasuryBalance: -200_000,
      debtToGdpRatio: 0.65,
      economicFactors: { gdpGrowth: -1.5, inflationRate: 12 },
    });
    db.collectionMocks.governmentApprovals!.findOne.mockResolvedValue({ approvalRating: 48 });
    db.collectionMocks.militaryUnits!.find.mockReturnValue({
      toArray: async () => [
        { personnel: 1000, readiness: 60 },
        { personnel: 3000, readiness: 40 },
      ],
    });

    const snapshot = await loadBackerLiveEconomySnapshot(db as unknown as Db, "RU");
    expect(snapshot).toEqual({
      mode: "npp",
      treasuryPctGdp: -0.1,
      debtToGdpRatio: 0.65,
      gdpGrowthPct: -1.5,
      inflationRatePct: 12,
      militaryReadiness: 45,
      domesticStability: 48,
    });
    expect(db.collectionMocks.federalBudget!.findOne).toHaveBeenCalledWith(
      { countryId: "RU" },
      expect.objectContaining({ projection: expect.any(Object) })
    );
    expect(db.collectionMocks.macroCountries!.findOne).not.toHaveBeenCalled();
  });

  it("falls back to projected macroCountries when federalBudget is absent", async () => {
    const db = createMockDb();
    db.collection("federalBudget");
    db.collection("governmentApprovals");
    db.collection("militaryUnits");
    db.collection("macroCountries");

    db.collectionMocks.federalBudget!.findOne.mockResolvedValue(null);
    db.collectionMocks.governmentApprovals!.findOne.mockResolvedValue(null);
    db.collectionMocks.militaryUnits!.find.mockReturnValue({ toArray: async () => [] });
    db.collectionMocks.macroCountries!.findOne.mockResolvedValue({
      entityId: "RU",
      stability: 0.42,
      fiscalCapacity: 0.22,
      realizedOutputFactor: 0.85,
      trendGrowth: -0.01,
    });

    const snapshot = await loadBackerLiveEconomySnapshot(db as unknown as Db, "RU");
    expect(snapshot).toEqual({
      mode: "background",
      domesticStability: 42,
      macroOutputFactor: 0.85,
      gdpGrowthPct: -1,
      treasuryPctGdp: 0.22,
    });
    expect(db.collectionMocks.macroCountries!.findOne).toHaveBeenCalledWith(
      { entityId: "RU", retiredAt: null },
      expect.objectContaining({ projection: expect.any(Object) })
    );
  });

  it("skips DB queries off the 12-turn coupling cadence", async () => {
    const db = createMockDb();
    db.collection("federalBudget");
    const state = warState();
    const out = await advanceRussiaUkraineCouplingTurn(
      db as unknown as Db,
      RUSSIA_UKRAINE_DEF,
      state,
      {
        belligerents: ["UKR"],
        backerA: "RU",
        backerB: "US",
        strategicPartners: ["CN"],
        neighbors: [],
        blocMembers: [],
      },
      1249
    );
    expect(out).toBe(state);
    expect(db.collectionMocks.federalBudget!.findOne).not.toHaveBeenCalled();
  });
});
