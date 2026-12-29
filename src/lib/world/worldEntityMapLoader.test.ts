import type { Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { getWorldEntityOrThrow } from "./worldEntityManifest";
import { loadWorldEntityMapSnapshot } from "./worldEntityMapLoader";

function splitWorld() {
  const memory = createInMemoryDb();
  const presetId = "1991-default";
  const applicationId = `${presetId}:czechoslovak-separation:1`;
  memory.seed("federationSettlementApplications", [
    {
      _id: applicationId,
      presetId,
      settlementId: "czechoslovak-separation",
      revision: 1,
      sourceEntityId: "CS",
      entityIds: ["CS", "CZ2", "SK"],
      status: "applied",
      appliedOnTurn: 100,
    },
  ]);
  memory.seed(
    "worldEntityStates",
    ["CS", "CZ2", "SK"].map((entityId) => ({
      _id: `${presetId}:${entityId}`,
      presetId,
      entityId,
      applicationId,
      appliedOnTurn: 100,
      entry: {
        ...getWorldEntityOrThrow(presetId, entityId),
        status: entityId === "CS" ? "dissolved" : "sovereign",
        parentEntityId: undefined,
      },
    }))
  );
  memory.seed("macroCountries", [
    {
      _id: "CZ2",
      presetId,
      simulationTier: "background-macro",
      retiredAt: null,
      population: 10300000,
      economicSystem: "market",
      stability: 70,
      tradeExposure: 0.4,
      lastMacroTickTurn: 101,
      contribution: { computedOnTurn: 101 },
      dataQuality: { provenance: "settled successor" },
    },
  ]);
  return memory;
}

describe("runtime world map loader", () => {
  it("shows enacted Czechoslovak separation and the successor's current aggregate economy together", async () => {
    const memory = splitWorld();
    const snapshot = await loadWorldEntityMapSnapshot(memory as unknown as Db, "1991-default");
    expect(snapshot.byEntityId!.CS.status).toBe("dissolved");
    expect(snapshot.byEntityId!.CZ2).toMatchObject({
      status: "sovereign",
      simulationTier: "background-macro",
      macroSummary: {
        population: 10300000,
        lastMacroTickTurn: 101,
        contributionComputedOnTurn: 101,
      },
    });
    expect(snapshot.byEntityId!.SK.status).toBe("sovereign");
    expect(getWorldEntityOrThrow("1991-default", "CS").status).toBe("sovereign");
  });

  it.each(["1953-default", "1979-default"])(
    "hides the separate republic entries only when the world uses the Union roster (%s)",
    async (preset) => {
      const memory = createInMemoryDb();
      const db = memory as unknown as Db;
      const legacy = await loadWorldEntityMapSnapshot(db, preset);
      expect(legacy.byEntityId?.UKR).toBeDefined();
      memory.seed("countryGameStates", [{ _id: "RU", ruColdWarRepublicRegions: true }]);

      const unified = await loadWorldEntityMapSnapshot(db, preset);
      expect(unified.byEntityId?.RU).toBeDefined();
      // Ukraine is a country of its own in 1979.
      expect(unified.byEntityId?.UKR === undefined).toBe(preset === "1953-default");
      expect(unified.byEntityId?.BLR).toBeUndefined();
      expect(unified.byEntityId?.BAL).toBeUndefined();
    }
  );

  it("fails closed when a settlement receipt lacks a successor state", async () => {
    const memory = splitWorld();
    memory.collection("worldEntityStates").docs.pop();
    await expect(
      loadWorldEntityMapSnapshot(memory as unknown as Db, "1991-default")
    ).rejects.toThrow("missing entity states");
  });

  it("demotes CA, PL, and SE to background-macro with live macroSummary in 2027 RP mode", async () => {
    const memory = createInMemoryDb();
    memory.seed("macroCountries", [
      {
        _id: "CA",
        presetId: "2027-default",
        simulationTier: "background-macro",
        retiredAt: null,
        population: 40000000,
        economicSystem: "market",
        stability: 80,
        tradeExposure: 0.6,
        lastMacroTickTurn: 5,
        contribution: { computedOnTurn: 5 },
        dataQuality: { provenance: "estimated-background" },
      },
    ]);
    const explicit = await loadWorldEntityMapSnapshot(
      memory as unknown as Db,
      "2027-default",
      "rp"
    );
    for (const id of ["CA", "PL", "SE"]) {
      expect(explicit.byEntityId?.[id]).toMatchObject({
        simulationTier: "background-macro",
        autonomousReady: false,
        playerReady: false,
      });
    }
    expect(explicit.byEntityId?.CA?.macroSummary).toMatchObject({
      population: 40000000,
      lastMacroTickTurn: 5,
      contributionComputedOnTurn: 5,
    });

    memory.seed("gameState", [{ _id: "current", regionMode: "rp" }]);
    const inferred = await loadWorldEntityMapSnapshot(memory as unknown as Db, "2027-default");
    expect(inferred.byEntityId?.CA?.simulationTier).toBe("background-macro");
    expect(inferred.byEntityId?.PL?.simulationTier).toBe("background-macro");
    expect(inferred.byEntityId?.SE?.simulationTier).toBe("background-macro");
  });
});
