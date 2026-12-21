import { gameStateCollection } from "@/lib/db/repositories/gameState";
import {
  producerMarketCompanyBooksCollection,
  type ProducerMarketCompanyBooksDoc,
} from "@/lib/db/repositories/producerMarketCompanyBooks";
import type { CommodityOutputBasis } from "@/lib/corporations/corpCommoditySnapshot";
import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { CommodityType } from "@/lib/constants/commodities";
import { marketAtLeast } from "@/lib/market/featureFlag";
import { buildCommodityFlowDocs, COMMODITY_FLOW_RETENTION_TURNS } from "@/lib/market/flowLedger";
import { clearAllCommodities } from "@/lib/trade/snapshot";
import { valueTradeSnapshot } from "@/lib/trade/snapshot";
import { computeArbitrageShadow } from "@/lib/trade/rules/arbitrageShadow";
import { serializeReachableBooks } from "@/lib/trade/reachableBook";
import type { buildReachableBooks } from "@/lib/trade/reachableBook";
import type { PlantsUnits } from "./ledgerTypes";
import type { CountryLedger, GlobalLedger } from "./ledgerTypes";
import { buildPriceHistoryDocs } from "./pricing";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import { commodityFlowsCollection } from "@/lib/db/repositories/commodityFlows";
import type { Document } from "mongodb";
import { commodityPriceHistoryCollection } from "@/lib/db/repositories/commodityPriceHistory";
import { tradeFlowSnapshotsCollection } from "@/lib/db/repositories/tradeFlowSnapshots";
import { deferAfterTurn } from "@/lib/turn/deferredTurnWork";

export interface TurnPersistenceInputs {
  marketSystemMode: Parameters<typeof marketAtLeast>[0];
  worldEpoch?: string | null;
  prevFlowsRead: Promise<PromiseSettledResult<readonly Document[]>>;
  global: GlobalLedger;
  byCountry: CountryLedger;
  corporationIds: readonly ObjectId[];
  supplyByCorporation: ReadonlyMap<string, ReadonlyMap<CommodityType, number>>;
  demandTruncated: Map<CommodityType, number>;
  appliedGlobalPrices: Map<CommodityType, number>;
  appliedStatePrices: Map<CommodityType, Record<string, number>>;
  appliedNationalPrices: Map<CommodityType, Record<string, number>>;
  scarcityMultByCommodity: Map<CommodityType, number>;
  ledgerBasePrices: Record<CommodityType, number>;
  commodityNominalPriceIndex: number;
  stockCoverCapEnabled: boolean;
  /** Per-commodity cover cap in turns (commodity treadmill fix stage 5). */
  coverCapTurnsFor?: (commodity: CommodityType) => number;
  plantsUnitsByCommodity?: Map<CommodityType, PlantsUnits>;
  tradeClearing: ReturnType<typeof clearAllCommodities>;
  reachableBooks: ReturnType<typeof buildReachableBooks>;
  countries: CountryId[];
  persistSourcing?: () => Promise<void>;
  /** Lane rules for the price-gap routing shadow (#4379); absent skips it. */
  tradeLanes?: {
    affinityFor: (commodity: CommodityType, exporter: CountryId, importer: CountryId) => number;
    importCostMultiplierFor?: (
      commodity: CommodityType,
      exporter: CountryId,
      importer: CountryId
    ) => number | undefined;
  };
}

export function serializeCorporationCommodityOutput(
  supply: ReadonlyMap<CommodityType, number> | undefined
): Record<string, number> {
  const output: Record<string, number> = {};
  if (!supply) return output;
  for (const [commodity, units] of supply) {
    if (!Number.isFinite(units) || units <= 0) continue;
    const rounded = Math.round(units * 100) / 100;
    if (rounded > 0) output[commodity] = rounded;
  }
  return output;
}

export function serializeCorporationCommodityOutputByCountry(
  supplyByCountry: ReadonlyMap<string, ReadonlyMap<CommodityType, number>> | undefined
): Record<string, Record<string, number>> {
  const output: Record<string, Record<string, number>> = {};
  if (!supplyByCountry) return output;
  for (const [countryId, supply] of supplyByCountry) {
    const serialized = serializeCorporationCommodityOutput(supply);
    if (Object.keys(serialized).length > 0) output[countryId] = serialized;
  }
  return output;
}

export function buildCorporationCommodityOutputOps(
  corporationIds: readonly ObjectId[],
  supplyByCorporation: ReadonlyMap<string, ReadonlyMap<CommodityType, number>>,
  turn: number,
  basis: CommodityOutputBasis = "plants-ledger-v1",
  supplyByCorporationCountry?: ReadonlyMap<
    string,
    ReadonlyMap<string, ReadonlyMap<CommodityType, number>>
  >
) {
  return corporationIds.map((corporationId) => {
    const idStr = corporationId.toString();
    const byCountry = supplyByCorporationCountry
      ? serializeCorporationCommodityOutputByCountry(supplyByCorporationCountry.get(idStr))
      : undefined;
    return {
      updateOne: {
        filter: { corporationId, turn },
        update: {
          $set: {
            commodityOutput: serializeCorporationCommodityOutput(supplyByCorporation.get(idStr)),
            commodityOutputBasis: basis,
            ...(byCountry && Object.keys(byCountry).length > 0
              ? { commodityOutputByCountry: byCountry }
              : {}),
          },
        },
      },
    };
  });
}

const indexedFlowDbs = new WeakSet<Db>();
const indexedTradeDbs = new WeakSet<Db>();

/**
 * Persistence tail: price history snapshots, the commodity flow ledger, and
 * the valued trade-flow snapshot. Write shapes are unchanged (upsert by
 * {commodity, turn} / {turn} so cron retries overwrite rather than append).
 * Returns the total cleared trade value for the turn result.
 */
export async function persistTurnOutputs(
  db: Db,
  inputs: TurnPersistenceInputs,
  turn: number,
  now: Date
): Promise<{ tradeClearedVolume: number }> {
  const {
    marketSystemMode,
    global,
    byCountry,
    corporationIds,
    supplyByCorporation,
    demandTruncated,
    appliedGlobalPrices,
    appliedStatePrices,
    appliedNationalPrices,
    scarcityMultByCommodity,
    ledgerBasePrices,
    commodityNominalPriceIndex,
    stockCoverCapEnabled,
    coverCapTurnsFor,
    plantsUnitsByCommodity,
    tradeClearing,
    reachableBooks,
    countries,
    worldEpoch,
  } = inputs;

  // Store price history snapshots using the actual applied price
  // (including drift, pegs, and nudges) so charts match what players see.
  const historyDocs = buildPriceHistoryDocs({
    global,
    demandTruncated,
    appliedGlobalPrices,
    appliedStatePrices,
    appliedNationalPrices,
    scarcityMultByCommodity,
    ledgerBasePrices,
    commodityNominalPriceIndex,
    turn,
    now,
  });
  // Upsert by {commodity, turn} so cron retries overwrite rather than append.
  // Run price history, commodity flow ledger, and trade snapshot persistence concurrently.
  const priceHistoryTask = (async () => {
    if (historyDocs.length > 0) {
      await commodityPriceHistoryCollection<Document>(db).bulkWrite(
        historyDocs.map((doc) => ({
          replaceOne: {
            filter: { commodity: doc.commodity, turn: doc.turn },
            replacement: doc,
            upsert: true,
          },
        })),
        { ordered: false }
      );
    }
  })();

  const flowLedgerTask = marketAtLeast(marketSystemMode, "ledger")
    ? (async () => {
        // Prior turn's stock rows seed this turn's inventory accumulation.
        const prevFlows = await inputs.prevFlowsRead;
        if (prevFlows.status === "rejected") throw prevFlows.reason;
        const prevStockByCommodity = new Map<CommodityType, number>(
          prevFlows.value
            .filter((f) => typeof f.stockUnits === "number")
            .map((f) => [f.commodity as CommodityType, f.stockUnits as number])
        );
        const flowDocs = buildCommodityFlowDocs({
          global,
          byCountry,
          globalPriceByCommodity: appliedGlobalPrices,
          nationalPricesByCommodity: appliedNationalPrices,
          prevStockByCommodity,
          coverCapEnabled: stockCoverCapEnabled,
          coverCapTurnsFor,
          plantsUnitsByCommodity,
          turn,
          now,
        });
        if (flowDocs.length > 0) {
          if (!indexedFlowDbs.has(db)) {
            indexedFlowDbs.add(db);
            void commodityFlowsCollection<Document>(db)
              .createIndex({ commodity: 1, turn: -1 })
              .catch(() => indexedFlowDbs.delete(db));
          }
          await commodityFlowsCollection<Document>(db).bulkWrite(
            flowDocs.map((doc) => ({
              replaceOne: {
                filter: { commodity: doc.commodity, turn: doc.turn },
                replacement: doc,
                upsert: true,
              },
            })),
            { ordered: false }
          );
        }
      })()
    : Promise.resolve();

  // Value the trade flows (computed before pricing, above) at the national
  // prices just produced, and persist the per-turn snapshot.
  const tradeSnapshot = valueTradeSnapshot(
    countries,
    tradeClearing,
    appliedNationalPrices,
    appliedGlobalPrices,
    turn,
    now
  );
  if (!indexedTradeDbs.has(db)) {
    indexedTradeDbs.add(db);
    void tradeFlowSnapshotsCollection<Document>(db)
      .createIndex({ turn: -1 })
      .catch(() => indexedTradeDbs.delete(db));
  }
  const tradeSnapshotTask = tradeFlowSnapshotsCollection<Document>(db).updateOne(
    { turn },
    { $set: { ...tradeSnapshot, books: serializeReachableBooks(reachableBooks) } },
    { upsert: true }
  );

  await Promise.all([
    priceHistoryTask,
    flowLedgerTask,
    tradeSnapshotTask,
    inputs.persistSourcing?.(),
  ]);

  const lanes = inputs.tradeLanes;
  if (turn % 4 === 0 && lanes) {
    // Inflation and crisis spillover need current-turn market data. The
    // arbitrage shadow is a diagnostic on the already-published snapshot.
    const arbitrageShadow = computeArbitrageShadow({
      countries,
      clearing: tradeClearing,
      priceOf: (commodity, country) =>
        appliedNationalPrices.get(commodity)?.[country] ?? appliedGlobalPrices.get(commodity),
      laneOpen: (commodity, exporter, importer) =>
        lanes.affinityFor(commodity, exporter, importer) > 0,
      importCostMultiplier: lanes.importCostMultiplierFor,
    });
    deferAfterTurn("commodityPrices.arbitrageShadow", async () => {
      await tradeFlowSnapshotsCollection<Document>(db).updateOne(
        { turn, updatedAt: now },
        { $set: { arbitrageShadow } }
      );
    });
  }

  if (corporationIds.length > 0) {
    deferAfterTurn("commodityPrices.corporationOutput", async () => {
      // Funded turns chart the settled market's offers in per-turn units.
      const settled = await settledCompanyOutput(db, turn, worldEpoch);
      const output = settled?.global ?? supplyByCorporation;
      const producingIds = corporationIds.filter((id) =>
        [...(output.get(id.toString())?.values() ?? [])].some((units) => units > 0)
      );
      if (producingIds.length === 0) return;
      await corporationHistoryCollection(db).bulkWrite(
        buildCorporationCommodityOutputOps(
          producingIds,
          output,
          turn,
          settled ? "market-receipts-per-turn-v1" : "plants-ledger-v1",
          settled?.byCountry
        ),
        { ordered: false }
      );
    });
  }

  if (turn % 24 === 0) {
    const pricePruneCutoff = turn - 240;
    if (pricePruneCutoff > 0) {
      deferAfterTurn("commodityPrices.priceHistoryRetention", async () => {
        await commodityPriceHistoryCollection<Document>(db).deleteMany({
          turn: { $lt: pricePruneCutoff },
        });
      });
    }
    const flowPruneCutoff = turn - COMMODITY_FLOW_RETENTION_TURNS;
    if (flowPruneCutoff > 0 && marketAtLeast(marketSystemMode, "ledger")) {
      deferAfterTurn("commodityPrices.flowRetention", async () => {
        await commodityFlowsCollection<Document>(db).deleteMany({
          turn: { $lt: flowPruneCutoff },
        });
      });
    }
  }

  return { tradeClearedVolume: tradeSnapshot.world.clearedVolume };
}

/** What each company offered on this turn's settled market, per turn, or null off a funded turn. */
async function settledCompanyOutput(
  db: Db,
  turn: number,
  preloadedEpoch?: string | null
): Promise<{
  global: Map<string, Map<CommodityType, number>>;
  byCountry: Map<string, Map<string, Map<CommodityType, number>>>;
} | null> {
  const epoch =
    preloadedEpoch !== undefined
      ? preloadedEpoch
      : (
          await gameStateCollection(db).findOne(
            { _id: "current" },
            { projection: { worldEpochId: 1 } }
          )
        )?.worldEpochId;
  if (!epoch) return null;
  const docs = await producerMarketCompanyBooksCollection<ProducerMarketCompanyBooksDoc>(db)
    .find(
      { worldEpoch: epoch, turn },
      {
        projection: {
          _id: 0,
          commodity: 1,
          "rows.countryId": 1,
          "rows.accountId": 1,
          "rows.offered": 1,
        },
      }
    )
    .toArray();
  if (docs.length === 0) return null;
  const global = new Map<string, Map<CommodityType, number>>();
  const byCountry = new Map<string, Map<string, Map<CommodityType, number>>>();
  for (const doc of docs) {
    const commodity = doc.commodity as CommodityType;
    for (const row of doc.rows) {
      if (!(row.offered > 0)) continue;
      const corpCommodities = global.get(row.accountId) ?? new Map<CommodityType, number>();
      corpCommodities.set(commodity, (corpCommodities.get(commodity) ?? 0) + row.offered);
      global.set(row.accountId, corpCommodities);
      if (row.countryId) {
        const corpCountries =
          byCountry.get(row.accountId) ?? new Map<string, Map<CommodityType, number>>();
        const countryCommodities =
          corpCountries.get(row.countryId) ?? new Map<CommodityType, number>();
        countryCommodities.set(commodity, (countryCommodities.get(commodity) ?? 0) + row.offered);
        corpCountries.set(row.countryId, countryCommodities);
        byCountry.set(row.accountId, corpCountries);
      }
    }
  }
  return { global, byCountry };
}
