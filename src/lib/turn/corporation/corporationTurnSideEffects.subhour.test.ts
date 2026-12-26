import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { clearJournalForTurn, pruneJournal } from "./resume/journal";
import {
  nppDecisionsHandledSubhour,
  runNppCorporationDecisionsSubhour,
} from "./corporationTurnSideEffects";

const mocks = vi.hoisted(() => ({
  producerPath: vi.fn().mockResolvedValue("legacy"),
  decisions: vi.fn(),
  manufacturing: vi.fn().mockResolvedValue(undefined),
  divestment: vi.fn().mockResolvedValue(undefined),
  cash: vi.fn().mockResolvedValue(undefined),
  finance: vi.fn().mockResolvedValue({ funded: 0, pending: 0, failed: 0, failureReasons: {} }),
  tech: vi.fn().mockResolvedValue({}),
  audit: vi.fn(),
}));

vi.mock("@/lib/market/producerMarket/liveMode", () => ({ loadProducerPath: mocks.producerPath }));
vi.mock("@/lib/turn/nppCorporationBehavior", () => ({
  processNppCorporationDecisions: mocks.decisions,
}));
vi.mock("./persistManufacturingProjects", () => ({
  persistNppManufacturingProjects: mocks.manufacturing,
}));
vi.mock("@/lib/turn/npp/divestmentPersistence", () => ({
  deleteDivestedNppSectors: mocks.divestment,
}));
vi.mock("@/lib/turn/npp/foundingCashLedger", () => ({
  applyCorporationCashWrites: mocks.cash,
}));
vi.mock("./nppConstructionFinanceAttempts", () => ({
  attemptNppConstructionFinance: mocks.finance,
}));
vi.mock("@/lib/corporations/techTree/techUnlockLedger", () => ({
  flushNppTechUnlockLedger: mocks.tech,
  buildTechUnlockFlushAudit: vi.fn().mockReturnValue(null),
}));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAuditBulk: mocks.audit }));

const now = new Date("2026-10-09T20:12:00Z");
const worldEpoch = "world-test";
const corporationId = new ObjectId();
const sectorId = new ObjectId();

function world(nppCount: number) {
  const memory = createInMemoryDb();
  memory.seed("gameConfig", [{ _id: "default" }]);
  memory.seed("gameState", [{ _id: "current", currentTurn: 56 }]);
  memory.seed(
    "corporations",
    Array.from({ length: nppCount }, (_, index) => ({
      _id: index === 0 ? corporationId : new ObjectId(),
      ceoType: "npp",
    }))
  );
  memory.seed("corporateSectors", [{ _id: sectorId, currentGrowthRate: 1 }]);
  return { memory, db: memory as never as Db };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.producerPath.mockResolvedValue("legacy");
  mocks.decisions.mockResolvedValue({
    corpUpdates: [],
    sectorUpdates: [{ filter: { _id: sectorId }, update: { $set: { currentGrowthRate: 2 } } }],
    newSectors: [],
    divestedSectorIds: [],
    techLedger: [],
    manufacturingProductProjects: [],
    constructionFinanceRequests: [],
    constructionFinanceCandidateCount: 0,
    constructionFinanceBacklogCount: 0,
  });
});

describe("NPP corporation sub-hour decisions", () => {
  it("skips completed work and falls back when the offload did not write", async () => {
    const { memory, db } = world(2);
    const journal = { db, stage: 2, turn: 57, worldEpoch };
    const completed = {
      currentTurn: 56,
      subhourNppTurns: { completed: { nppCorpDecisions: 57 } },
    } as never;
    expect(await nppDecisionsHandledSubhour(db, journal, 57, completed, null)).toBe(true);
    await memory
      .collection("gameConfig")
      .updateOne({ _id: "default" }, { $set: { simSandbox: true } });
    expect(await nppDecisionsHandledSubhour(db, journal, 57, completed, null)).toBe(false);
    expect(
      await nppDecisionsHandledSubhour(
        db,
        journal,
        57,
        {
          currentTurn: 56,
          subhourNppTurns: { attempted: { postTurn: 57 } },
        } as never,
        null
      )
    ).toBe(false);
  });

  it("refuses an interrupted offload instead of repeating its cash writes", async () => {
    const { memory, db } = world(2);
    memory.seed("corporationTurnJournal", [
      {
        _id: `${worldEpoch}:57.5`,
        kind: "header",
        turn: 57.5,
        phases: { nppCorporationDecisions: "done", nppCorporationCash: "started" },
      },
    ]);
    await expect(
      nppDecisionsHandledSubhour(
        db,
        { db, stage: 2, turn: 57, worldEpoch },
        57,
        {
          currentTurn: 56,
          subhourNppTurns: { attempted: { postTurn: 57 } },
        } as never,
        null
      )
    ).rejects.toThrow("nppCorpDecisions sub-hour incomplete");
  });

  it("uses target-turn cohort parity and journals one application", async () => {
    const { memory, db } = world(16);
    const first = await runNppCorporationDecisionsSubhour(db, 57, now, worldEpoch);
    await clearJournalForTurn({ db, stage: 2, turn: 57, worldEpoch });
    await pruneJournal({ db, stage: 2, turn: 57, worldEpoch });
    const second = await runNppCorporationDecisionsSubhour(db, 57, now, worldEpoch);
    expect(first).toEqual({ completed: true, corporations: 0, sectors: 0 });
    expect(second).toEqual(first);
    expect(mocks.decisions).toHaveBeenCalledExactlyOnceWith(db, 57, now, true, undefined, {
      cohortParity: { modulus: 4, remainder: 1 },
      batchRelocationCredit: true,
    });
    expect(mocks.manufacturing).toHaveBeenCalledTimes(1);
    expect(mocks.finance).toHaveBeenCalledTimes(1);
    expect(
      (await memory.collection("corporateSectors").findOne({ _id: sectorId }))?.currentGrowthRate
    ).toBe(2);
    expect(
      await memory.collection("corporationTurnJournal").findOne({ _id: `${worldEpoch}:57.5` })
    ).toMatchObject({
      phases: {
        nppCorporationDecisions: "done",
        nppManufacturingProjects: "done",
        nppConstructionFinance: "done",
        nppNewSectors: "done",
      },
    });
  });

  it("defers until the previous funded turn and its accounts are committed", async () => {
    const { memory, db } = world(2);
    mocks.producerPath.mockResolvedValue("funded");
    expect(await runNppCorporationDecisionsSubhour(db, 57, now, worldEpoch)).toEqual({
      completed: false,
      corporations: 0,
      sectors: 0,
    });
    expect(mocks.decisions).not.toHaveBeenCalled();
    memory.seed("producerEconomyTurns", [
      { _id: `${worldEpoch}:56`, worldEpoch, turn: 56, status: "settled" },
    ]);
    memory.seed("corporationHistory", [
      {
        _id: new ObjectId(),
        corporationId,
        turn: 56,
        revenue: 200,
        incomePreDividends: 50,
        currencyCode: "USD",
        fxRateAtWrite: 2,
      },
    ]);
    expect(await runNppCorporationDecisionsSubhour(db, 57, now, worldEpoch)).toMatchObject({
      completed: true,
    });
    expect(mocks.decisions).toHaveBeenCalledWith(db, 57, now, true, undefined, {
      cohortParity: { modulus: 2, remainder: 1 },
      batchRelocationCredit: true,
      settledBudgetBasisByCorpId: new Map([
        [corporationId.toString(), { revenue: 100, incomePreDividends: 25 }],
      ]),
    });
  });
  it("uses the compact budget basis stored beside the settled receipt", async () => {
    const { memory, db } = world(2);
    mocks.producerPath.mockResolvedValue("funded");
    memory.seed("producerEconomyTurns", [
      {
        _id: JSON.stringify([worldEpoch, 56]),
        worldEpoch,
        turn: 56,
        status: "settled",
        nppBudgetBasis: [[corporationId.toString(), 120, 30]],
      },
    ]);
    expect(await runNppCorporationDecisionsSubhour(db, 57, now, worldEpoch)).toMatchObject({
      completed: true,
    });
    expect(mocks.decisions).toHaveBeenCalledWith(db, 57, now, true, undefined, {
      cohortParity: { modulus: 2, remainder: 1 },
      batchRelocationCredit: true,
      settledBudgetBasisByCorpId: new Map([
        [corporationId.toString(), { revenue: 120, incomePreDividends: 30 }],
      ]),
    });
  });
});
