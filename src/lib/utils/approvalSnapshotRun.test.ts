import { describe, it, expect, beforeEach, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { ConflictDoc } from "@/lib/db/types/conflict";

vi.mock("@/lib/utils/governmentApproval", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/utils/governmentApproval")>()),
  snapshotApprovalHistory: vi.fn().mockResolvedValue(undefined),
  loadElectorateGroups: vi.fn().mockResolvedValue(new Map()),
}));

vi.mock("@/lib/news", () => ({
  createSystemNewsPost: vi.fn(async () => {}),
}));

import { createSystemNewsPost } from "@/lib/news";
import { drainDeferredTurnWork } from "@/lib/turn/deferredTurnWork";
import { snapshotApprovalsForTurn } from "./approvalSnapshotRun";
import { snapshotApprovalHistory } from "@/lib/utils/governmentApproval";

function cursorOf<T>(data: T[]) {
  return {
    toArray: vi.fn().mockResolvedValue(data),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  };
}

const conflict = (over: Partial<ConflictDoc> = {}): ConflictDoc =>
  ({
    _id: "war_us_dd_415",
    status: "active",
    hostCountry: "DE",
    sideA: { label: "US", countries: ["US"], kind: "state" },
    sideB: { label: "East", countries: ["DD", "RU"], kind: "coalition" },
    startTurn: 415,
    ...over,
  }) as unknown as ConflictDoc;

let db: MockDb;

/**
 * `governmentApprovals` is read twice with different filters: once with no
 * filter to find every country that already has a document, and once scoped to
 * the guests when deciding who to release. The mock answers on the filter so a
 * test can drive the two independently.
 */
function wire(options: {
  conflicts?: ConflictDoc[];
  documented?: string[];
  exhaustion?: Record<string, number>;
  seeded?: string[];
  ratingsBefore?: Record<string, number>;
  ratingsAfter?: Record<string, number>;
}) {
  const {
    conflicts = [],
    documented = [],
    exhaustion = {},
    seeded = [],
    ratingsBefore = {},
    ratingsAfter = {},
  } = options;
  db.collection("conflicts").find.mockReturnValue(cursorOf(conflicts));
  db.collection("governmentApprovals").find.mockImplementation(
    (filter: Record<string, unknown>) => {
      const scoped = filter && Object.keys(filter).length > 0;
      if (!scoped)
        return cursorOf(documented.map((id) => ({ _id: id, approvalRating: ratingsBefore[id] })));
      const ids = (filter._id as { $in: string[] })?.$in ?? [];
      return cursorOf(
        ids.map((id) => ({
          _id: id,
          warExhaustion: exhaustion[id] ?? 0,
          approvalRating: ratingsAfter[id],
        }))
      );
    }
  );
  db.collection("states").find.mockReturnValue(
    cursorOf(seeded.map((countryId) => ({ _id: countryId + "_1", countryId })))
  );
}

const ACTIVE = ["US", "UK", "JP", "DE", "IE", "CN"];

beforeEach(() => {
  vi.clearAllMocks();
  db = createMockDb();
  vi.mocked(snapshotApprovalHistory).mockResolvedValue(undefined);
});

describe("snapshotApprovalsForTurn", () => {
  it("keeps hypothetical and stale shortages out of government approval", async () => {
    wire({ documented: ACTIVE });
    const reading = {
      turn: 554,
      stockoutRate: 0.9,
      shortageKeptShare: 0.75,
      retailCostOfLivingIndex: 150,
    };
    db.collection("macroMetrics").find.mockReturnValue(
      cursorOf([
        { _id: "TX", retailAffordability: { ...reading, source: "preview" } },
        { _id: "OH", retailAffordability: { ...reading, source: "settled", turn: 553 } },
        { _id: "CA", retailAffordability: reading },
        { _id: "PA", retailAffordability: { ...reading, source: "settled" } },
      ])
    );
    await snapshotApprovalsForTurn(db as unknown as Db, 554, undefined, false, 0, false, true);
    const world = vi.mocked(snapshotApprovalHistory).mock.calls.find((row) => row[1] === "US")?.[6];
    expect([...world!.retailAffordabilityByState!.keys()]).toEqual(["PA"]);
  });
  it("applies only the remaining sovereign penalty to the affected national government", async () => {
    wire({ documented: ACTIVE });
    const budgets = db.collection("federalBudget");
    budgets.find.mockReturnValue(
      cursorOf([
        { countryId: "US", lastDefaultTurn: 388, crisisChoice: "repudiate" },
        { countryId: "UK", lastDefaultTurn: 50, crisisChoice: "restructure" },
      ])
    );

    await snapshotApprovalsForTurn(db as unknown as Db, 554);

    const modifiersFor = (id: string) =>
      vi.mocked(snapshotApprovalHistory).mock.calls.find((row) => row[1] === id)?.[4];
    expect(modifiersFor("US")).toEqual([
      expect.objectContaining({
        id: "sovereign_default",
        effect: -12 * (410 / 576),
        sinceTurn: 388,
        expiresTurn: 964,
        marginEffect: 0,
      }),
    ]);
    expect(modifiersFor("UK")).toEqual([]);
    expect(budgets.find).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        projection: expect.objectContaining({ lastDefaultTurn: 1, crisisChoice: 1 }),
      })
    );
  });

  it("batches funded failure modifiers and passes them to the real national snapshot seam", async () => {
    wire({ documented: ACTIVE });
    db.collection("gameConfig").findOne.mockResolvedValue({
      privateBankingEnabled: true,
    });
    db.collection("bankFailurePoliticalEvents").find.mockReturnValue(
      cursorOf([
        {
          _id: "one",
          countryId: "US",
          paidTurn: 500,
          gdp: 100000,
          taxpayerPaid: 200,
          depositExposure: 1000,
        },
      ])
    );
    await snapshotApprovalsForTurn(db as unknown as Db, 500, undefined, true);
    const call = vi.mocked(snapshotApprovalHistory).mock.calls.find((row) => row[1] === "US");
    expect(call?.[4]).toEqual([
      expect.objectContaining({ source: "banking", effect: -0.2, marginEffect: 0 }),
    ]);
    expect(db.collection("bankFailurePoliticalEvents").find).toHaveBeenCalledTimes(1);
    expect(db.collection("gameConfig").findOne).not.toHaveBeenCalled();
  });
  it("retains the funding vote and tax rates on older national budgets", async () => {
    wire({ documented: ACTIVE });
    db.collection("federalBudget").find.mockReturnValue(
      cursorOf([
        {
          _id: "federal",
          taxRates: { incomeTax: 20 },
          legislativeSupply: { revision: 1, grants: [] },
        },
        { _id: "CA", taxRates: { incomeTax: 35 } },
      ])
    );
    await snapshotApprovalsForTurn(db as unknown as Db, 554, undefined, false, 0, false, true);
    const world = vi.mocked(snapshotApprovalHistory).mock.calls.find((row) => row[1] === "US")?.[6];
    expect(world?.unionBudgetsByCountry?.get("US")).toMatchObject([
      { taxRates: { incomeTax: 20 }, legislativeSupply: { revision: 1 } },
    ]);
    expect(world?.unionBudgetsByCountry?.get("CA")).toMatchObject([
      { taxRates: { incomeTax: 35 } },
    ]);
  });
  it("loads approval inputs once and groups them for each country", async () => {
    wire({ documented: ["US"], seeded: ["US"], ratingsBefore: { US: 45 } });
    const statementId = new ObjectId();
    db.collection("cabinetMembers").find.mockReturnValue(
      cursorOf([{ countryId: "US", positionId: "secretary", acting: true }])
    );
    db.collection("federalBudget").find.mockReturnValue(
      cursorOf([
        {
          countryId: "US",
          unionsBanned: true,
          unionEnforcementPosture: "normal",
          fiscalConsolidation: { lastPackage: { appliedTurn: 500, approvalCost: 2 } },
        },
      ])
    );
    db.collection("stateApprovalHistory").find.mockReturnValue(
      cursorOf([{ countryId: "US", _id: "US:TX", stateId: "TX", approvalAdjustment: 2 }])
    );
    db.collection("organizationLegislation").find.mockReturnValue(
      cursorOf([
        {
          _id: statementId,
          organizationId: "UN",
          jointStatementSubjectCountryId: "US",
          jointStatementExpiresOnTurn: 510,
          jointStatementStance: "condemn",
        },
      ])
    );

    await snapshotApprovalsForTurn(db as unknown as Db, 500);

    expect(db.collection("politicalMetrics").find).toHaveBeenCalledWith(
      {},
      {
        projection: { countryId: 1, values: 1 },
        batchSize: 10_000,
      }
    );
    expect(db.collection("congressionalDistricts").find).toHaveBeenCalledWith(
      {},
      {
        projection: { countryId: 1, stateId: 1, squares: 1 },
        batchSize: 10_000,
      }
    );
    expect(db.collection("macroMetrics").find).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        projection: expect.objectContaining({ economic: 1, governance: 1 }),
      })
    );
    expect(db.collection("states").distinct).not.toHaveBeenCalled();
    for (const name of [
      "cabinetMembers",
      "federalBudget",
      "stateApprovalHistory",
      "organizationLegislation",
    ]) {
      expect(db.collection(name).find).toHaveBeenCalledOnce();
    }
    const call = vi.mocked(snapshotApprovalHistory).mock.calls.find((args) => args[1] === "US");
    const world = call?.[6];
    expect(call?.[4]).toEqual([
      expect.objectContaining({ id: "fiscal_consolidation", effect: -2 }),
    ]);
    expect(world?.approvalsByCountry?.get("US")?.approvalRating).toBe(45);
    expect(world?.cabinetsByCountry?.get("US")?.[0]?.acting).toBe(true);
    expect(world?.unionBudgetsByCountry?.get("US")?.[0]?.unionEnforcementPosture).toBe("normal");
    expect(world?.regionalHistoryByCountry?.get("US")?.[0]?.approvalAdjustment).toBe(2);
    expect(world?.orgStatementModifiersByCountry?.get("US")).toEqual([
      expect.objectContaining({ id: `org_statement:${statementId}`, effect: -3, expiresTurn: 510 }),
    ]);
  });

  it("publishes approval swings through deferred turn work", async () => {
    wire({ documented: ["US"], ratingsBefore: { US: 45 }, ratingsAfter: { US: 51 } });
    await snapshotApprovalsForTurn(db as unknown as Db, 500);
    expect(createSystemNewsPost).not.toHaveBeenCalled();
    await drainDeferredTurnWork();
    expect(createSystemNewsPost).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("45.0% to 51.0%"),
      "general",
      expect.objectContaining({ db, id: expect.any(ObjectId) })
    );
  });

  it("uses the preloaded president and formation rows to resolve the head of government", async () => {
    wire({});
    const usPresident = new ObjectId();
    const ukPm = new ObjectId();
    db.collection("countryState").find.mockReturnValue(
      cursorOf(
        ACTIVE.map((_id) => ({
          _id,
          countryId: _id,
          governmentType: _id === "US" ? "presidential" : "parliamentary",
        }))
      )
    );
    db.collection("governmentFormations").find.mockReturnValue(
      cursorOf([{ _id: "UK", pmCharacterId: ukPm }])
    );
    db.collection("electedOfficials").find.mockReturnValue(
      cursorOf([{ countryId: "US", characterId: usPresident }])
    );

    await snapshotApprovalsForTurn(db as unknown as Db, 500);

    const world = vi.mocked(snapshotApprovalHistory).mock.calls[0]?.[6];
    expect(world?.headRefByCountry?.get("US")).toBe(usPresident);
    expect(world?.headRefByCountry?.get("UK")).toBe(ukPm);
    expect(db.collection("gameState").findOne).toHaveBeenCalledOnce();
    expect(db.collection("governmentFormations").find).toHaveBeenCalledOnce();
    expect(db.collection("electedOfficials").find).toHaveBeenCalledOnce();
  });

  it("rereads only previous ratings and guests eligible for release", async () => {
    wire({
      conflicts: [conflict({ sideB: { label: "East", countries: ["DD"], kind: "coalition" } })],
      documented: ["US", "UK", "DD", "RU"],
      ratingsBefore: { US: 45 },
      ratingsAfter: { US: 45 },
    });

    await snapshotApprovalsForTurn(db as unknown as Db, 500);

    expect(db.collection("governmentApprovals").find).toHaveBeenNthCalledWith(
      2,
      { _id: { $in: ["US", "RU"] } },
      { projection: { approvalRating: 1, warExhaustion: 1 } }
    );
  });

  const run = () => snapshotApprovalsForTurn(db as unknown as Db, 500);
  const snapshotted = () =>
    vi.mocked(snapshotApprovalHistory).mock.calls.map((call) => call[1] as string);
  const deleted = (): string[] => {
    const calls = db.collection("governmentApprovals").deleteMany.mock.calls as Array<
      [{ _id?: { $in?: string[] } }]
    >;
    return calls.flatMap((call) => call[0]?._id?.$in ?? []);
  };

  it("snapshots every active country when nothing else is going on", async () => {
    wire({ documented: ACTIVE });
    const result = await run();
    expect(snapshotted().sort()).toEqual([...ACTIVE].sort());
    expect(result.countriesProcessed).toBe(ACTIVE.length);
    expect(result.guestsReleased).toEqual([]);
    expect(db.collection("gameConfig").findOne).not.toHaveBeenCalled();
    expect(db.collection("bankFailurePoliticalEvents").find).not.toHaveBeenCalled();
  });

  it("keeps a peaceful seeded NPP country in the permanent snapshot roster", async () => {
    wire({ seeded: ["DD", "ZZ"] });
    const result = await run();
    expect(snapshotted()).toContain("DD");
    expect(snapshotted()).not.toContain("ZZ");
    expect(result.guestsReleased).toEqual([]);
  });

  it("keeps a documented seeded country stored instead of treating it as a releasable guest", async () => {
    wire({ seeded: ["DD"], documented: ["DD"] });
    const result = await run();
    expect(snapshotted()).toEqual(expect.arrayContaining(["DD"]));
    expect(result.guestsReleased).toEqual([]);
    expect(deleted()).toEqual([]);
  });

  it("pulls in a belligerent that is not a playable country", async () => {
    wire({ conflicts: [conflict()], documented: ACTIVE });
    await run();
    expect(snapshotted()).toContain("DD");
    expect(snapshotted()).toContain("RU");
  });

  it("pulls in an inactive belligerent while its defeat modifier is active", async () => {
    wire({
      conflicts: [
        conflict({
          status: "resolved",
          endTurn: 500,
          outcome: { winner: "A", note: "" },
        }),
      ],
    });
    await run();
    expect(snapshotted()).toContain("RU");
  });

  it("does not release a guest that is still fighting", async () => {
    wire({ conflicts: [conflict()], documented: [...ACTIVE, "DD", "RU"] });
    const result = await run();
    expect(result.guestsReleased).toEqual([]);
    expect(deleted()).toEqual([]);
  });

  it("keeps snapshotting a guest whose war is over but whose exhaustion remains", async () => {
    wire({ documented: [...ACTIVE, "DD"], exhaustion: { DD: -1.4 } });
    const result = await run();
    expect(snapshotted()).toContain("DD");
    expect(result.guestsReleased).toEqual([]);
  });

  /**
   * The regression. A guest whose war ended on a turn its exhaustion read
   * exactly zero used to fall out of the snapshot roster entirely - and release
   * only ever runs for countries ON that roster, so its document stayed on disk
   * with nothing left that could remove it. `loadNationalApproval` prefers a
   * stored rating over its live recompute, so that country's page would have
   * been pinned to its last wartime number for the rest of the game.
   */
  it("releases a guest whose war is over and whose exhaustion has healed", async () => {
    wire({ documented: [...ACTIVE, "DD"], exhaustion: { DD: 0 } });
    const result = await run();
    expect(snapshotted()).toContain("DD");
    expect(result.guestsReleased).toEqual(["DD"]);
    expect(deleted()).toEqual(["DD"]);
  });

  it("never releases an active country, however its document reads", async () => {
    wire({ documented: ACTIVE, exhaustion: Object.fromEntries(ACTIVE.map((id) => [id, 0])) });
    const result = await run();
    expect(result.guestsReleased).toEqual([]);
    expect(deleted()).toEqual([]);
  });

  it("ignores a belligerent that is not a country this game models", async () => {
    const withStranger = conflict({
      sideB: { label: "x", countries: ["ZZ"], kind: "state" },
    } as unknown as Partial<ConflictDoc>);
    wire({ conflicts: [withStranger], documented: ACTIVE });
    await run();
    expect(snapshotted()).not.toContain("ZZ");
  });

  it("reports the roster it actually processed, not a fixed country count", async () => {
    wire({ conflicts: [conflict()], documented: ACTIVE });
    const result = await run();
    expect(result.countriesProcessed).toBe(ACTIVE.length + 2);
    expect(snapshotted()).toHaveLength(result.countriesProcessed);
  });

  it("does not touch the collection when there is nothing to release", async () => {
    wire({ documented: ACTIVE });
    await run();
    expect(db.collection("governmentApprovals").deleteMany).not.toHaveBeenCalled();
  });
});
