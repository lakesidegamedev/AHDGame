import { ObjectId, type CommandStartedEvent } from "mongodb";
import { expect, it, vi } from "vitest";
import { corpExitEquityAnchor } from "@/lib/bonds/corpExitEquity";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import type { Bond, Corporation, CorporateSector } from "@/lib/db/types";
import * as market from "@/lib/market/featureFlag";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { loadCorporateUnderwritingMetrics } from "./corporateUnderwritingLoader";

it.skipIf(!REAL_MONGO_ENABLED)(
  "values projected collateral like complete documents on both book and earnings bases",
  async () => {
    const mongo = await startIsolatedMongod("ahd-valuation-", { monitorCommands: true });
    const mode = vi.spyOn(market, "getMarketSystemModeForDb");
    try {
      const { db, client } = mongo;
      const id = new ObjectId();
      const preset = "1991-default";
      await db
        .collection<{ _id: string; currencyCode: string; rate: number }>("exchangeRates")
        .insertOne({ _id: "US", currencyCode: "USD", rate: 1 });
      await db
        .collection<{ _id: string; currentYear: number; currentTurn: number; preset: string }>(
          "gameState"
        )
        .insertOne({
          _id: "current",
          currentTurn: 15,
          currentYear: 1991,
          preset,
        });
      await db
        .collection("corporations")
        .insertOne({ _id: id, countryId: "US", liquidCapital: 100 });
      const corp = await db.collection<Corporation>("corporations").findOne({ _id: id });
      if (!corp) throw new Error("Missing test borrower");
      const sector = {
        corporationId: id,
        countryId: "US",
        sectorType: "retail",
        capitalStock: 10,
        revenue: 200,
        realizedRevenue: 120,
        effectiveProfitMargin: 23,
        profitMargin: 30,
        currentGrowthRate: 1,
        constructionInProgressAnchor: 9000,
        buildQueue: [
          { unitsOrdered: 10, costPaidAnchor: 1000, startTurn: 10, onlineTurn: 20, smooth: true },
        ],
      };
      await db.collection("corporateSectors").insertMany([
        { ...sector, capacityBookAnchor: 123 },
        { ...sector, buildQueue: [], effectiveProfitMargin: null, realizedRevenue: null },
      ]);
      const holders = [
        { corporationId: id, units: 2 },
        { corporationId: id, units: 1 },
        { corporationId: new ObjectId(), units: 50 },
      ];
      await db.collection("bonds").insertMany([
        { matured: false, currencyCode: "USD", holders },
        { matured: false, currencyCode: "USD", holders, defaulted: true },
      ]);
      const sectors = await db.collection<CorporateSector>("corporateSectors").find().toArray();
      const bonds = await db.collection<Bond>("bonds").find().toArray();
      const reads: CommandStartedEvent["command"][] = [];
      client.on("commandStarted", (event) => {
        if (["corporateSectors", "bonds", "gameState"].includes(event.command.find))
          reads.push(event.command);
      });
      for (const tier of ["plants", "capital"] as const) {
        mode.mockResolvedValue(tier);
        const full = corpExitEquityAnchor({
          corporationId: id,
          corp,
          liquidCapitalAnchor: 100,
          sectors,
          bonds,
          primeRateByCountry: new Map(),
          fxByCurrency: new Map([["USD", 1]]),
          plantsEnabled: tier === "plants",
          currentYear: 1991,
          currentTurn: 15,
          eraUnitScale: getEraUnitScale(preset),
        });
        expect(full.heldBondFaceAnchor).toBe(3000);
        const quote = await loadCorporateUnderwritingMetrics(db, corp, "USD", 15, 0);
        expect(quote.netBookEquity).toBe(full.exitEquityAnchor);
      }
      expect(reads.filter((c) => c.find === "corporateSectors")).toHaveLength(2);
      for (const read of reads) expect(read.projection).toBeDefined();
    } finally {
      mode.mockRestore();
      await stopIsolatedMongod(mongo);
    }
  }
);
