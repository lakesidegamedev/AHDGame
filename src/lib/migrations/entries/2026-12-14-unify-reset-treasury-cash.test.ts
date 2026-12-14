import { migration as recover } from "./2026-12-14-recover-treasury-receipts";
import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { RESET_V2_SEED_REVISION } from "@/lib/resetVersions/rules";
import { migration } from "./2026-12-14-unify-reset-treasury-cash";

const v2Seeds = Object.fromEntries(
  (["metrics", "cabinet"] as const).map((system) => [
    system,
    {
      worldId: "world-1",
      revision: RESET_V2_SEED_REVISION[system],
      sourceTurn: 1,
      completedAt: "verified",
      verificationHash: "hash",
      countries: ["US", "UK", "JP", "CA"],
    },
  ])
);

function seedV2State(memory: ReturnType<typeof createTransactionalMemoryDb>["memory"]) {
  memory.seed("gameState", [
    {
      _id: "current",
      currentTurn: 606,
      preset: "2027-default",
      resetWorldId: "world-1",
      metricsSystemVersion: "v2",
      cabinetSystemVersion: "v2",
      resetVersionSeeds: v2Seeds,
    },
  ]);
}

describe("2026-12-14-unify-reset-treasury-cash", () => {
  it("folds remaining legacy federalBudget.treasuryCashLocal into resetNationalTreasuries.cash idempotently", async () => {
    const { memory } = createTransactionalMemoryDb();
    const db = memory as unknown as Db;
    seedV2State(memory);
    memory.seed("federalBudget", [
      {
        _id: "CA",
        countryId: "CA",
        currencyCode: "CAD",
        treasuryCashLocal: 2_656_000_000_000,
        treasuryBalance: 1_000_000_000,
      },
      {
        _id: "federal",
        countryId: "US",
        currencyCode: "USD",
        treasuryCashLocal: 500_000_000,
        treasuryBalance: 200_000_000,
      },
      {
        _id: "UK",
        countryId: "UK",
        currencyCode: "GBP",
        treasuryCashLocal: 0,
        treasuryBalance: 0,
      },
    ]);
    memory.seed("resetNationalTreasuries", [
      {
        _id: "CA",
        countryId: "CA",
        worldId: "world-1",
        cash: 4_007_000_000_000,
      },
      {
        _id: "US",
        countryId: "US",
        worldId: "world-1",
        cash: 1_500_000_000,
      },
      {
        _id: "UK",
        countryId: "UK",
        worldId: "world-1",
        cash: 800_000_000,
      },
    ]);

    const dryRun = await migration.execute(db, { dryRun: true });
    expect(dryRun.documentsUpdated).toBe(0);
    expect(dryRun.notes).toHaveLength(2);
    expect(
      memory.collection("federalBudget").docs.find((d) => d._id === "CA")?.treasuryCashLocal
    ).toBe(2_656_000_000_000);

    const first = await migration.execute(db, { dryRun: false });
    expect(first.documentsUpdated).toBe(4);

    const caBudget = memory.collection("federalBudget").docs.find((d) => d._id === "CA");
    const caTreasury = memory
      .collection("resetNationalTreasuries")
      .docs.find((d) => d._id === "CA");
    const usBudget = memory.collection("federalBudget").docs.find((d) => d._id === "federal");
    const usTreasury = memory
      .collection("resetNationalTreasuries")
      .docs.find((d) => d._id === "US");

    expect(caBudget?.treasuryCashLocal).toBe(0);
    expect(caTreasury?.cash).toBe(6_663_000_000_000);
    expect(usBudget?.treasuryCashLocal).toBe(0);
    expect(usTreasury?.cash).toBe(2_000_000_000);

    // Re-running is completely idempotent and never double-counts.
    const second = await migration.execute(db, { dryRun: false });
    expect(second.documentsUpdated).toBe(0);
    expect(
      memory.collection("resetNationalTreasuries").docs.find((d) => d._id === "CA")?.cash
    ).toBe(6_663_000_000_000);
    expect(
      memory.collection("resetNationalTreasuries").docs.find((d) => d._id === "US")?.cash
    ).toBe(2_000_000_000);
  });

  it("is a safe no-op when resetNationalTreasuries / v2 Cabinet is absent", async () => {
    const { memory } = createTransactionalMemoryDb();
    const db = memory as unknown as Db;
    memory.seed("gameState", [{ _id: "current", currentTurn: 40, preset: "1991-default" }]);
    memory.seed("federalBudget", [
      { _id: "CA", countryId: "CA", currencyCode: "CAD", treasuryCashLocal: 1_250_000 },
    ]);

    const result = await migration.execute(db, { dryRun: false });
    expect(result.documentsUpdated).toBe(0);
    expect(memory.collection("federalBudget").docs[0]?.treasuryCashLocal).toBe(1_250_000);
  });

  it("reconciles negative or sub-ULP residual treasuryCashLocal safely via fallback", async () => {
    const { memory } = createTransactionalMemoryDb();
    const db = memory as unknown as Db;
    seedV2State(memory);
    memory.seed("federalBudget", [
      { _id: "CA", countryId: "CA", currencyCode: "CAD", treasuryCashLocal: -250 },
    ]);
    memory.seed("resetNationalTreasuries", [
      { _id: "CA", countryId: "CA", worldId: "world-1", cash: 1_000 },
    ]);

    const first = await migration.execute(db, { dryRun: false });
    expect(first.documentsUpdated).toBe(2);
    expect(memory.collection("federalBudget").docs[0]?.treasuryCashLocal).toBe(0);
    expect(memory.collection("resetNationalTreasuries").docs[0]?.cash).toBe(750);

    const second = await migration.execute(db, { dryRun: false });
    expect(second.documentsUpdated).toBe(0);
  });
});

it("recovers only newly stranded receipts after an earlier consolidation in the same turn", async () => {
  const { memory, db } = createTransactionalMemoryDb();
  seedV2State(memory);
  const budgets = memory.seed("federalBudget", [
    { _id: "CA", countryId: "CA", currencyCode: "CAD", treasuryCashLocal: 100 },
  ]);
  const treasuries = memory.seed("resetNationalTreasuries", [
    { _id: "CA", countryId: "CA", worldId: "world-1", cash: 1000 },
  ]);
  await migration.execute(db, { dryRun: false });
  budgets.docs[0].treasuryCashLocal = 20;
  await recover.execute(db, { dryRun: true });
  expect(treasuries.docs[0].cash).toBe(1100);
  await recover.execute(db, { dryRun: false });
  await recover.execute(db, { dryRun: false });
  expect(treasuries.docs[0].cash).toBe(1120);
  expect(budgets.docs[0].treasuryCashLocal).toBe(0);
});
