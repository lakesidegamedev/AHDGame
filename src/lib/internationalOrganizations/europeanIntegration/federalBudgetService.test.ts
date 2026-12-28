import { beforeEach, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { getDb } from "@/lib/mongodb";
import { collectBalances } from "@/lib/ledger/balanceSnapshot";
import { reconcileLedger } from "@/lib/ledger/reconcile";
import type { LedgerEntry } from "@/lib/ledger/types";
import { loadFederalBudgetPosition, settleFederalBudgets } from "./federalBudgetService";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

const PRESET = "1953-default";
const TURN = 300;
const MEMBERS = [
  { countryId: "FR", currencyCode: "FRF", rate: 350, gdp: 16_450_000, population: 42_000_000 },
  { countryId: "IT", currencyCode: "ITL", rate: 625, gdp: 10_600_000, population: 47_000_000 },
];

function world(options: { inForce?: boolean; cash?: number } = {}) {
  const { memory } = createTransactionalMemoryDb();
  const db = memory as unknown as Db;
  vi.mocked(getDb).mockResolvedValue(db);
  memory.seed("gameConfig", [
    { _id: "default", ledgerShadow: true, treasuryCashLedgerEnabled: true },
  ]);
  memory.seed("gameState", [
    {
      _id: "current",
      currentTurn: TURN - 1,
      preset: PRESET,
      europeanLadder: {
        revision: 1,
        treaties:
          options.inForce === false
            ? {}
            : {
                federal_constitution: {
                  status: "in_force",
                  parties: ["FR", "IT"],
                  decisions: {},
                  openedTurn: 1,
                  effectiveTurn: 200,
                },
              },
      },
    },
  ]);
  memory.seed(
    "exchangeRates",
    MEMBERS.map(({ currencyCode, rate }) => ({ currencyCode, rate }))
  );
  memory.seed(
    "federalBudget",
    MEMBERS.map(({ countryId, currencyCode }) => ({
      _id: new ObjectId(),
      countryId,
      currencyCode,
      treasuryBalance: 0,
      treasuryCashLocal: options.cash ?? 1e12,
    }))
  );
  memory.seed(
    "states",
    MEMBERS.map(({ countryId, gdp, population }) => ({
      _id: `${countryId}_ALL`,
      countryId,
      gdp,
      population,
    }))
  );
  return db;
}

const cashOf = async (db: Db, countryId: string) =>
  (await db.collection("federalBudget").findOne({ countryId }))!.treasuryCashLocal as number;

beforeEach(() => vi.clearAllMocks());

it("moves the richer member's money to the poorer one, once, and creates none", async () => {
  const db = world();
  const opening = await collectBalances(db, { treasuryCashLedgerEnabled: true });
  const quoted = await loadFederalBudgetPosition(db, "IT", PRESET);

  expect(await settleFederalBudgets(db, TURN, PRESET)).toBe(2);
  await settleFederalBudgets(db, TURN, PRESET);

  const paid = 1e12 - (await cashOf(db, "FR"));
  const received = (await cashOf(db, "IT")) - 1e12;
  expect(paid).toBeGreaterThan(0);
  expect(received / 625).toBeCloseTo(paid / 350, 2);
  // The budget page shows the amount that then moves.
  expect(quoted).toEqual({ bloc: "western", perTurn: expect.closeTo(received, 2) });

  const entries = await db.collection<LedgerEntry>("ledgerEntries").find({ turn: TURN }).toArray();
  const report = reconcileLedger({
    turn: TURN,
    entries,
    openingBalances: opening,
    closingBalances: await collectBalances(db, { treasuryCashLedgerEnabled: true }),
  });
  expect(report.stockVsFlow.findings).toEqual([]);
  expect(report.trialBalance.unbalancedCount).toBe(0);
});

it("leaves a member that cannot pay alone", async () => {
  const db = world({ cash: 0 });
  expect(await settleFederalBudgets(db, TURN, PRESET)).toBe(0);
  expect(await cashOf(db, "FR")).toBe(0);
});

it("does nothing without a federation, or in a world without treaties", async () => {
  expect(await settleFederalBudgets(world({ inForce: false }), TURN, PRESET)).toBe(0);
  const db = world();
  expect(await settleFederalBudgets(db, TURN, "2027-default")).toBe(0);
  expect(await loadFederalBudgetPosition(db, "FR", "2027-default")).toBeNull();
});
