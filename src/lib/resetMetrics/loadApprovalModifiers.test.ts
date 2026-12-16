import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { buildOpeningMetricSnapshots1991 } from "./seedOpening1991";
import { loadPoliticalApprovalBases } from "@/lib/politicalLegislation/politicalApprovalProvider";
import { loadResetApprovalModifiers } from "./loadApprovalModifiers";
import { RESET_V2_SEED_REVISION } from "@/lib/resetVersions/rules";
import type { GameState } from "@/lib/db/types/gameState";
import type { ResetMetricSnapshot } from "./rules/snapshot";
const boards = buildOpeningMetricSnapshots1991("approval-test", 1).filter(
  (board) => board.countryId === "UK"
);
const states = boards
  .filter((board) => board.regionId)
  .map((board) => ({ _id: board.regionId!, countryId: "UK", population: 100 }));
const game = {
  _id: "current",
  currentTurn: 1,
  preset: "1991-default",
  currentYear: 1991,
  startingYear: 1991,
  metricsSystemVersion: "v2",
  resetWorldId: "approval-test",
  resetVersionSeeds: {
    metrics: {
      worldId: "approval-test",
      revision: RESET_V2_SEED_REVISION.metrics,
      sourceTurn: 1,
      completedAt: "2026-10-09T00:00:00Z",
      verificationHash: "verified",
    },
  },
} as GameState;
let db: ReturnType<typeof createMockDb>;
beforeEach(() => {
  db = createMockDb();
  db.collection("gameState").findOne.mockResolvedValue(game);
  db.collection("states").find().toArray.mockResolvedValue(states);
  db.collection("resetMetricSnapshots").find().toArray.mockResolvedValue(boards);
  db.collectionMocks.resetMetricSnapshots!.find.mockClear();
});
describe("Metrics v2 approval source", () => {
  it.each(["US", "UK", "JP", "IE", "SCO", "WAL"] as const)(
    "reads BSON-null national region ids for %s without accepting invalid regional identities",
    async (countryId) => {
      const rows = boards.map((board) => ({
        ...board,
        _id: `${countryId}:${board.regionId ?? "national"}`,
        countryId,
        ...(board.scope === "national" ? { regionId: null } : {}),
      }));
      const active = {
        ...game,
        resetVersionSeeds: {
          metrics: { ...game.resetVersionSeeds!.metrics!, countries: [countryId] },
        },
      } as GameState;
      const read = (source: unknown) =>
        loadResetApprovalModifiers(
          db as unknown as Db,
          countryId,
          ["SCO"],
          active,
          undefined,
          source as ResetMetricSnapshot[],
          []
        );
      expect((await read(rows))!.metrics).toHaveLength(1);
      await expect(
        read(rows.map((row) => (row.scope === "regional" ? { ...row, regionId: null } : row)))
      ).rejects.toThrow();
      await expect(
        read(rows.map((row) => (row.scope === "national" ? { ...row, regionId: "SCO" } : row)))
      ).rejects.toThrow();
    }
  );
  it("loads bases and named conditions without consulting the v1 political board", async () => {
    const result = await loadPoliticalApprovalBases(db as unknown as Db, "UK");
    expect(result!.byRegion.size).toBe(states.length);
    expect(result!.modifiersByRegion!.get("SCO")!.length).toBeGreaterThan(0);
    expect(db.collectionMocks.politicalMetrics).toBeUndefined();
    expect(db.collectionMocks.resetMetricSnapshots!.find).toHaveBeenCalledOnce();
  });
  it("keeps national debt and deficit out of every regional approval input", async () => {
    const before = await loadPoliticalApprovalBases(db as unknown as Db, "UK");
    const changed = structuredClone(boards);
    const national = changed.find((board) => board.scope === "national")!;
    national.observations["09"].value = -20;
    national.observations["10"].value = 180;
    db.collection("resetMetricSnapshots").find().toArray.mockResolvedValue(changed);
    const after = await loadPoliticalApprovalBases(db as unknown as Db, "UK");
    expect(after!.byRegion).toEqual(before!.byRegion);
    expect(after!.modifiersByRegion).toEqual(before!.modifiersByRegion);
    expect(after!.nationalModifiers).toContainEqual(
      expect.objectContaining({ id: "nationalDebt", effect: -1 })
    );
    expect(after!.nationalModifiers).toContainEqual(
      expect.objectContaining({ id: "nationalDeficit", effect: -3 })
    );
  });
  it("lets every region improve against its own frozen opening reference", async () => {
    const before = await loadPoliticalApprovalBases(db as unknown as Db, "UK");
    const changed = structuredClone(boards);
    for (const board of changed.filter((row) => row.scope === "regional")) {
      const metric = Object.values(board.observations).find(
        (observation) => observation.path === "healthcare.lifeExpectancy"
      )!;
      metric.value = metric.value! * 1.2;
    }
    db.collection("resetMetricSnapshots").find().toArray.mockResolvedValue(changed);
    const after = await loadPoliticalApprovalBases(db as unknown as Db, "UK");
    for (const [id, base] of before!.byRegion)
      expect(after!.byRegion.get(id)).toBeGreaterThan(base);
    // Performance reaches approval once, through the regional bases only.
    expect((after!.nationalModifiers ?? []).map((modifier) => modifier.id)).not.toContain(
      "national_performance"
    );
  });
  it("rejects a missing, mismatched, incomplete or stale owner board", async () => {
    for (const rows of [
      [],
      boards.map((board) => ({ ...board, worldId: "other" })),
      boards.map((board) => ({ ...board, observations: {} })),
      boards.map((board) => ({ ...board, asOfTurn: 0 })),
    ]) {
      db.collection("resetMetricSnapshots").find().toArray.mockResolvedValue(rows);
      await expect(loadPoliticalApprovalBases(db as unknown as Db, "UK")).rejects.toThrow();
    }
  });
  it("accepts the refreshed next-turn boards during a turn snapshot", async () => {
    db.collection("resetMetricSnapshots")
      .find()
      .toArray.mockResolvedValue(boards.map((board) => ({ ...board, asOfTurn: 2 })));
    expect((await loadPoliticalApprovalBases(db as unknown as Db, "UK", 2))!.byRegion.size).toBe(
      states.length
    );
    await expect(loadPoliticalApprovalBases(db as unknown as Db, "UK")).rejects.toThrow();
  });
  it("serves current/next boards only within a verified processing window, while snapshots stay exact", async () => {
    const mixed = boards.map((board, i) => ({
      ...board,
      asOfTurn: i % 2 ? 2 : 1,
      lastRefreshFromTurn: 1,
    }));
    db.collection("resetMetricSnapshots").find().toArray.mockResolvedValue(mixed);
    const processing = {
      ...game,
      isProcessing: true,
      processingKind: "turn" as const,
      processingTargetTurn: 2,
    };
    db.collection("gameState").findOne.mockResolvedValue(processing);
    expect((await loadPoliticalApprovalBases(db as unknown as Db, "UK"))!.byRegion.size).toBe(
      states.length
    );
    await expect(loadPoliticalApprovalBases(db as unknown as Db, "UK", 2)).rejects.toThrow();
    db.collection("gameState").findOne.mockResolvedValue({
      ...processing,
      processingKind: "forexMigration",
    });
    await expect(loadPoliticalApprovalBases(db as unknown as Db, "UK")).rejects.toThrow();
    db.collection("gameState").findOne.mockResolvedValue(processing);
    db.collection("resetMetricSnapshots")
      .find()
      .toArray.mockResolvedValue(mixed.map((board) => ({ ...board, asOfTurn: 3 })));
    await expect(loadPoliticalApprovalBases(db as unknown as Db, "UK")).rejects.toThrow();
  });
  it("reads a whole country a few refreshes behind, but not a partial or too-old refresh", async () => {
    const later = { ...game, currentTurn: 4 } as GameState;
    db.collection("gameState").findOne.mockResolvedValue(later);
    const behind = boards.map((board) => ({ ...board, asOfTurn: 2 }));
    db.collection("resetMetricSnapshots").find().toArray.mockResolvedValue(behind);
    expect((await loadPoliticalApprovalBases(db as unknown as Db, "UK"))!.byRegion.size).toBe(
      states.length
    );
    expect((await loadPoliticalApprovalBases(db as unknown as Db, "UK", 4))!.byRegion.size).toBe(
      states.length
    );
    db.collection("resetMetricSnapshots")
      .find()
      .toArray.mockResolvedValue(
        behind.map((board, i) => (i === 0 ? { ...board, asOfTurn: 4 } : board))
      );
    await expect(loadPoliticalApprovalBases(db as unknown as Db, "UK")).rejects.toThrow();
    db.collection("gameState").findOne.mockResolvedValue({ ...game, currentTurn: 9 } as GameState);
    db.collection("resetMetricSnapshots").find().toArray.mockResolvedValue(behind);
    await expect(loadPoliticalApprovalBases(db as unknown as Db, "UK")).rejects.toThrow();
  });
  it("judges lag per country when prefetched boards span several countries", async () => {
    const later = { ...game, currentTurn: 4 } as GameState;
    const ids = states.map((state) => state._id);
    const other = boards.map((board) => ({
      ...board,
      _id: board._id.replace("UK:", "DE:"),
      countryId: "DE",
      asOfTurn: 3,
    }));
    const uk = (rows: readonly unknown[]) =>
      loadResetApprovalModifiers(
        db as unknown as Db,
        "UK",
        ids,
        later,
        undefined,
        rows as ResetMetricSnapshot[],
        []
      );
    const behind = boards.map((board) => ({ ...board, asOfTurn: 2 }));
    expect((await uk([...behind, ...other]))!.metrics.length).toBe(ids.length);
    const mixed = behind.map((board, i) => (i === 0 ? { ...board, asOfTurn: 3 } : board));
    await expect(uk([...mixed, ...other])).rejects.toThrow();
  });
  it("does not query the v2 collection when the country is not activated", async () => {
    const count = db.collection("resetMetricSnapshots").find.mock.calls.length;
    expect(await loadResetApprovalModifiers(db as unknown as Db, "DE", [], game)).toBeNull();
    expect(db.collection("resetMetricSnapshots").find.mock.calls.length).toBe(count);
  });
  it("judges a region on its own budget and the treasury's deficit on national approval", async () => {
    const indebted = boards.map((board) =>
      board.scope === "national"
        ? {
            ...board,
            observations: {
              ...board.observations,
              "09": { ...board.observations["09"], value: -18.4 },
              "10": { ...board.observations["10"], value: 131.9 },
            },
          }
        : board
    );
    db.collection("resetMetricSnapshots").find().toArray.mockResolvedValue(indebted);
    db.collection("states")
      .find()
      .toArray.mockResolvedValue(states.map((state) => ({ ...state, gdp: 100_000 })));
    db.collection("stateBudgets").find().toArray.mockResolvedValue([]);
    db.collection("regionalBudgets")
      .find()
      .toArray.mockResolvedValue([{ _id: "SCO", surplus: 2e9, financing: { principal: 0 } }]);
    const result = await loadPoliticalApprovalBases(db as unknown as Db, "UK");
    const fiscal = new Set(["government_deficit", "fiscal_crisis", "heavy_public_debt"]);
    const national = result!.nationalModifiers!.map((m) => m.id);
    expect(national).toContain("nationalDeficit");
    for (const id of states.map((state) => state._id))
      expect(result!.modifiersByRegion!.get(id)!.filter((m) => fiscal.has(m.id))).toEqual([]);
    // Its own 2% surplus earns both regional bonuses; the national deficit never reaches it.
    expect(result!.regionalModifiersByRegion!.get("SCO")!.map((m) => m.id)).toEqual([
      "regionalBalancedBudget",
      "regionalFiscalDiscipline",
    ]);
  });
});

it("does not compare converted currency observations with an incompatible index reference", async () => {
  const converted = boards.map((board) =>
    board.observations["02"]
      ? {
          ...board,
          observations: {
            ...board.observations,
            "02": {
              ...board.observations["02"],
              value: 25000,
              definitionVersion: 2 as const,
              unit: "GBP per person",
            },
          },
          gameplayReferences: {
            ...board.gameplayReferences,
            "02": { value: 1, definitionVersion: 2 as const, unit: "old index" },
          },
        }
      : board
  );
  const result = await loadResetApprovalModifiers(
    db as unknown as Db,
    "UK",
    states.map((s) => s._id),
    game,
    1,
    converted,
    []
  );
  expect(result!.nationalModifiers.find((m) => m.id === "national_performance")).toBeUndefined();
  expect([...result!.basesByRegion.values()]).toEqual(states.map(() => 50));
});

it("returns the same regional modifiers without discarded approval outputs", async () => {
  const ids = states.map((state) => state._id);
  const full = await loadResetApprovalModifiers(
    db as unknown as Db,
    "UK",
    ids,
    game,
    1,
    boards,
    []
  );
  const only = await loadResetApprovalModifiers(
    db as unknown as Db,
    "UK",
    ids,
    game,
    1,
    boards,
    [],
    { modifiersOnly: true }
  );
  expect(only?.modifiersByRegion).toEqual(full?.modifiersByRegion);
  expect(only?.metrics).toEqual([]);
  expect(only?.basesByRegion.size).toBe(0);
  expect(only?.nationalModifiers).toEqual([]);
});
