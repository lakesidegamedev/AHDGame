import { ObjectId } from "mongodb";
import { expect, it } from "vitest";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import {
  withAnnualSubsidyCostMapsCache,
  loadAnnualSubsidyCostMaps,
  SUBSIDY_COST_MULTIPLIER,
} from "./subsidyBudgetCosts";

it.skipIf(!REAL_MONGO_ENABLED)(
  "preserves overlapping grants, headquarters restrictions and revenue order",
  async () => {
    const mongo = await startIsolatedMongod("ahd-subsidy-budget-", { monitorCommands: true });
    try {
      const { db } = mongo;
      await db.collection("exchangeRates").insertOne({ currencyCode: "USD", rate: 1 });
      const us = new ObjectId(),
        publicOwner = new ObjectId();
      await db.collection("corporations").insertMany([
        { _id: us, headquartersState: "CA", countryId: "US" },
        { _id: publicOwner, headquartersState: "", countryId: "US" },
      ]);
      const base = { active: true, countryId: "US", scopeType: "economy_wide" };
      await db.collection("subsidies").insertMany([
        { ...base, scope: "state", stateId: "CA", domesticOnly: true },
        { ...base, scope: "national" },
        { ...base, scope: "state", stateId: "CA", intensityPercent: 50 },
        { ...base, scope: "state", stateId: "TX" },
      ]);
      const site = {
        corporationId: us,
        stateId: "CA",
        countryId: "US",
        sectorType: "manufacturing",
        revenue: 100,
      };
      await db.collection("corporateSectors").insertMany([
        { ...site, realizedRevenue: 0.1 },
        { ...site, stateId: "NY", realizedRevenue: 0.2 },
        { ...site, corporationId: publicOwner, realizedRevenue: 0.3 },
        { ...site, stateId: "ON", countryId: "CA", realizedRevenue: 500 },
      ]);
      const sectors = db.collection("corporateSectors");
      await sectors.createIndex({ stateId: 1 });
      await sectors.createIndex({ countryId: 1 });
      const counts: number[] = [];
      mongo.client.on("commandSucceeded", ({ commandName, reply }) => {
        if (commandName !== "find") return;
        const { cursor } = reply as { cursor?: { ns: string; firstBatch: unknown[] } };
        if (cursor?.ns === db.databaseName + ".corporateSectors")
          counts.push(cursor.firstBatch.length);
      });
      const maps = await loadAnnualSubsidyCostMaps(db);
      const cost = (n: number) => n * TURNS_PER_YEAR * SUBSIDY_COST_MULTIPLIER;
      expect([...maps.stateCostByStateId]).toEqual([["CA", cost(0.1) + cost(0.1 + 0.3) * 0.5]]);
      expect([...maps.nationalCostByBudgetId]).toEqual([
        [getNationalBudgetId("US"), cost(0.1 + 0.2 + 0.3)],
      ]);
      await db
        .collection("subsidies")
        .updateMany({ scope: "national" }, { $set: { active: false } });
      const stateOnly = await loadAnnualSubsidyCostMaps(db);
      expect(stateOnly.stateCostByStateId).toEqual(maps.stateCostByStateId);
      expect(stateOnly.nationalCostByBudgetId.size).toBe(0);
      await db.collection("subsidies").updateMany({}, { $set: { active: false } });
      expect((await loadAnnualSubsidyCostMaps(db)).stateCostByStateId.size).toBe(0);
      expect(counts).toEqual([3, 2]);
    } finally {
      await stopIsolatedMongod(mongo);
    }
  }
);

it.skipIf(!REAL_MONGO_ENABLED)(
  "shares only sibling budget reads, including those started after an await",
  async () => {
    const mongo = await startIsolatedMongod("ahd-early-subsidy-");
    try {
      const { db } = mongo;
      const start = () => Promise.resolve().then(() => loadAnnualSubsidyCostMaps(db));
      const early = withAnnualSubsidyCostMapsCache(db, () => [start(), start()]);
      const later = withAnnualSubsidyCostMapsCache(db, () => [start(), start()]);
      const [jp, cn, deferred, national, unrelated] = await Promise.all([
        ...early,
        ...later,
        start(),
      ]);
      expect(jp).toBe(cn);
      expect(deferred).toBe(national);
      expect(jp).not.toBe(deferred);
      expect(unrelated).not.toBe(deferred);
      expect(unrelated).not.toBe(jp);
      expect(jp).toEqual(national);
    } finally {
      await stopIsolatedMongod(mongo);
    }
  }
);
