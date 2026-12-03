import { gameStateCollection } from "@/lib/db/repositories/gameState";
import {
  producerMarketCompanyBooksCollection,
  type ProducerMarketCompanyBooksDoc,
} from "@/lib/db/repositories/producerMarketCompanyBooks";
import type { CommodityOutputBasis } from "@/lib/corporations/corpCommoditySnapshot";
import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { CommodityType } from "@/lib/constants/commodities";
import type { CorporationHistory } from "@/lib/db/types";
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

export interface TurnPersistenceInputs {
  marketSystemMode: Parameters<typeof marketAtLeast>[0];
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

export function buildCorporationCommodityOutputOps(
  corporationIds: readonly ObjectId[],
  supplyByCorporation: ReadonlyMap<string, ReadonlyMap<CommodityType, number>>,
  turn: number,
  basis: CommodityOutputBasis = "plants-ledger-v1"
) {
  return corporationIds.map((corporationId) => ({
    updateMany: {
      filter: { corporationId, turn },
      update: {
        $set: {
          commodityOutput: serializeCorporationCommodityOutput(
            supplyByCorporation.get(corporationId.toString())
          ),
          commodityOutputBasis: basis,
        },
      },
    },
  }));
}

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
  } = inputs;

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
  async function writePriceHistory() {
    // Store price history snapshots for charting — uses the actual applied price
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
    if (historyDocs.length > 0) {
      await commodityPriceHistoryCollection<Document>(db).bulkWrite(
        historyDocs.map((doc) => ({
          replaceOne: {
            filter: { commodity: doc.commodity, turn: doc.turn },
            replacement: doc,
            upsert: true,
          },
        }))
      );
    }

    // Prune history older than 5 game years (240 turns) to cap storage
    const pruneCutoff = turn - 240;
    if (pruneCutoff > 0) {
      await commodityPriceHistoryCollection<Document>(db).deleteMany({
        turn: { $lt: pruneCutoff },
      });
    }
  }

  async function writeCommodityFlows() {
    // ── Commodity flow ledger (marketSystemMode >= "ledger", audit t806 Fix 3/D0) ──
    // Shadow of the flows the current model implies: units supplied/demanded,
    // what would clear, unmet demand and unsold surplus, globally and per
    // country. Pure observability — no behaviour change; later ledger phases
    // (inventory, throughput coupling) build on these rows.
    if (marketAtLeast(marketSystemMode, "ledger")) {
      // Prior turn's stock rows seed this turn's inventory accumulation.
      const prevFlows = await commodityFlowsCollection<Document>(db)
        .find({ turn: turn - 1 }, { projection: { commodity: 1, stockUnits: 1 } })
        .toArray();
      const prevStockByCommodity = new Map<CommodityType, number>(
        prevFlows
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
        // Lazy index for the {commodity} + latest-turn read path (commodity page)
        // and the upsert filter below. Fire-and-forget, same as wireEvent.
        void commodityFlowsCollection<Document>(db)
          .createIndex({ commodity: 1, turn: -1 })
          .catch(() => {});
        // Upsert by {commodity, turn} so cron retries overwrite rather than append.
        await commodityFlowsCollection<Document>(db).bulkWrite(
          flowDocs.map((doc) => ({
            replaceOne: {
              filter: { commodity: doc.commodity, turn: doc.turn },
              replacement: doc,
              upsert: true,
            },
          }))
        );
      }
      const flowPruneCutoff = turn - COMMODITY_FLOW_RETENTION_TURNS;
      if (flowPruneCutoff > 0) {
        await commodityFlowsCollection<Document>(db).deleteMany({ turn: { $lt: flowPruneCutoff } });
      }
    }
  }

  async function writeTradeSnapshot() {
    // Read path for the reachable books is "latest turn that has them", so the
    // descending-turn index is what keeps it O(1) as the snapshot history grows.
    // Fire-and-forget, mirroring commodityFlows/commoditySourcingFlows above.
    void tradeFlowSnapshotsCollection<Document>(db)
      .createIndex({ turn: -1 })
      .catch(() => {});
    await tradeFlowSnapshotsCollection<Document>(db).updateOne(
      { turn },
      {
        $set: {
          ...tradeSnapshot,
          books: serializeReachableBooks(reachableBooks),
          ...(inputs.tradeLanes
            ? {
                arbitrageShadow: computeArbitrageShadow({
                  countries,
                  clearing: tradeClearing,
                  priceOf: (commodity, country) =>
                    appliedNationalPrices.get(commodity)?.[country] ??
                    appliedGlobalPrices.get(commodity),
                  laneOpen: (commodity, e, i) =>
                    inputs.tradeLanes!.affinityFor(commodity, e, i) > 0,
                  importCostMultiplier: inputs.tradeLanes.importCostMultiplierFor,
                }),
              }
            : {}),
        },
      },
      { upsert: true }
    );
  }

  async function writeCorporationOutput() {
    // The ledger is the sole authority for corporation commodity output. It has
    // now applied real plant production, extraction realization/capacity, output
    // mixes, embargoes, policy, and diversions. Overwrite every current-turn row,
    // including non-producers with {}, so retries cannot retain a stale snapshot.
    if (corporationIds.length > 0) {
      // On a funded turn the settled market says what each company offered, per
      // turn, the same units the market screens show (perTurnUnits).
      const settled = await settledCompanyOutput(db, turn);
      await corporationHistoryCollection(db).bulkWrite(
        settled
          ? buildCorporationCommodityOutputOps(
              corporationIds,
              settled,
              turn,
              "market-receipts-per-turn-v1"
            )
          : buildCorporationCommodityOutputOps(corporationIds, supplyByCorporation, turn),
        {
          ordered: false,
        }
      );
    }
  }

  const writes = await Promise.allSettled([
    writePriceHistory(),
    writeCommodityFlows(),
    writeTradeSnapshot(),
    writeCorporationOutput(),
  ]);
  for (const write of writes) {
    if (write.status === "rejected") throw write.reason;
  }
  return { tradeClearedVolume: tradeSnapshot.world.clearedVolume };
}

/** What each company offered on this turn's settled market, per turn, or null off a funded turn. */
async function settledCompanyOutput(
  db: Db,
  turn: number
): Promise<Map<string, Map<CommodityType, number>> | null> {
  const epoch = (
    await gameStateCollection(db).findOne({ _id: "current" }, { projection: { worldEpochId: 1 } })
  )?.worldEpochId;
  if (!epoch) return null;
  const docs = await producerMarketCompanyBooksCollection<ProducerMarketCompanyBooksDoc>(db)
    .find({ worldEpoch: epoch, turn })
    .toArray();
  if (docs.length === 0) return null;
  const out = new Map<string, Map<CommodityType, number>>();
  for (const doc of docs)
    for (const row of doc.rows) {
      if (!(row.offered > 0)) continue;
      const byCommodity = out.get(row.accountId) ?? new Map<CommodityType, number>();
      byCommodity.set(
        doc.commodity as CommodityType,
        (byCommodity.get(doc.commodity as CommodityType) ?? 0) + row.offered
      );
      out.set(row.accountId, byCommodity);
    }
  return out;
}
