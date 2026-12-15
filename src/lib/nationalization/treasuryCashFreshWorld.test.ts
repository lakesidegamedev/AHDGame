import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { GET } from "@/app/api/country/[code]/pending-nationalizations/route";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { coreGameConfigUpdate } from "@/lib/admin/seed/coreGameConfigUpdate";
import { resolveBankingPolicy } from "@/lib/banking/rules/policy";
import { RESET_V2_SEED_REVISION } from "@/lib/resetVersions/rules";
import { loadTreasuryCashContext } from "./treasuryLedger";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

describe("funded Treasury cash on a fresh world", () => {
  it.each([
    ["active-world", 700],
    ["retired-world", 250],
  ])(
    "reconciles the displayed cash with the settlement target for a %s ledger",
    async (worldId, cash) => {
      const db = createInMemoryDb();
      vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
      db.seed("gameConfig", [{ _id: "default", treasuryCashLedgerEnabled: true }]);
      db.seed("gameState", [
        {
          _id: "current",
          currentTurn: 10,
          preset: "2027-default",
          resetWorldId: "active-world",
          cabinetSystemVersion: "v2",
          metricsSystemVersion: "v2",
          resetVersionSeeds: Object.fromEntries(
            (["cabinet", "metrics"] as const).map((system) => [
              system,
              {
                worldId: "active-world",
                revision: RESET_V2_SEED_REVISION[system],
                sourceTurn: 1,
                completedAt: "complete",
                verificationHash: "verified",
                countries: ["CA"],
              },
            ])
          ),
        },
      ]);
      db.seed("federalBudget", [
        {
          _id: "CA",
          countryId: "CA",
          currencyCode: "GBP",
          debt: { principal: 900 },
          treasuryCashLocal: 250,
        },
      ]);
      db.seed("resetNationalTreasuries", [{ _id: "CA", worldId, cash: 700 }]);

      const context = await loadTreasuryCashContext(db as unknown as Db, 11);
      const response = await GET(new Request("http://localhost"), {
        params: Promise.resolve({ code: "ca" }),
      });

      expect(await response.json()).toMatchObject({
        treasuryReserve: -900,
        treasuryCashLocal: cash,
        treasuryCashCurrencyCode: context?.treasuryCurrencies.get("CA"),
      });
      expect(context?.resetTreasuryTargets?.get("CA")?.cashLocal).toBe(
        worldId === "active-world" ? cash : undefined
      );
    }
  );

  it("is on for a reset world and reaches the cash writers' context", async () => {
    const db = createInMemoryDb();
    db.seed("gameConfig", [{ _id: "default", treasuryCashLedgerEnabled: false }]);
    db.seed("gameState", [{ _id: "current", currentTurn: 1, preset: "1991-default" }]);
    await db
      .collection("gameConfig")
      .updateOne({ _id: "default" }, coreGameConfigUpdate(true, 1991), { upsert: true });

    const config = db.collection("gameConfig").docs[0];
    expect(config.treasuryCashLedgerEnabled).toBe(true);
    const context = await loadTreasuryCashContext(db as never, 2);
    expect(context?.treasuryCashLedgerEnabled).toBe(true);
    const policy = resolveBankingPolicy(config as never);
    expect(policy.constructionFinance).toBe(true);
    expect(policy.sovereignPrimary).toBe(true);
  });

  it("is never switched on for a running world by a seed top-up", async () => {
    const db = createInMemoryDb();
    db.seed("gameConfig", [{ _id: "default" }]);
    db.seed("gameState", [{ _id: "current", currentTurn: 400, preset: "1991-default" }]);
    await db
      .collection("gameConfig")
      .updateOne({ _id: "default" }, coreGameConfigUpdate(false, 1991), { upsert: true });

    expect(db.collection("gameConfig").docs[0]).not.toHaveProperty("treasuryCashLedgerEnabled");
    const context = await loadTreasuryCashContext(db as never, 401);
    expect(context?.treasuryCashLedgerEnabled ?? false).toBe(false);
  });
});

it("does not select unfunded writers when an enabled cash context cannot be loaded", async () => {
  const db = createInMemoryDb();
  db.seed("gameConfig", [{ _id: "default", treasuryCashLedgerEnabled: true }]);
  db.seed("gameState", [{ _id: "current", currentTurn: 10 }]);
  db.seed("federalBudget", [
    { _id: "CA", countryId: "CA", treasuryCashLocal: 1000, treasuryBalance: 1000 },
  ]);
  vi.spyOn(db.collection("exchangeRates"), "find").mockImplementationOnce(() => {
    throw new Error("cash context read interrupted");
  });
  await expect(loadTreasuryCashContext(db as never, 11)).rejects.toThrow(
    "cash context read interrupted"
  );
  expect(db.collection("federalBudget").docs[0]).toMatchObject({
    treasuryCashLocal: 1000,
    treasuryBalance: 1000,
  });
});

it("still returns disabled accounting without requiring a currency context", async () => {
  const db = createInMemoryDb();
  db.seed("gameConfig", [
    { _id: "default", treasuryCashLedgerEnabled: false, ledgerShadow: false },
  ]);
  const rates = vi.spyOn(db.collection("exchangeRates"), "find");
  expect(await loadTreasuryCashContext(db as never, 11)).toBeNull();
  expect(rates).not.toHaveBeenCalled();
});
