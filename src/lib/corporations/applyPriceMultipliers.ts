/**
 * Corporation share prices combine fundamental value, market sentiment and order flow.
 * Regional sentiment follows the corporation's operating sector model and geography:
 * see applyPriceMultipliers.
 */
import type { Db, AnyBulkWriteOperation } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { Corporation } from "@/lib/db/types/corporation";

import {
  computeSentimentMultiplier,
  getHqConfidenceSentiment,
  indexSentimentPulses,
} from "./sentimentEngine";
import { computeOrderFlowMultiplier } from "./orderFlowEngine";
import { ceoOusterPriceMultiplier } from "./board/ceoOusterRules";
import { loadActiveFtaPairs } from "@/lib/tariffs/ftaOverrides";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import type { Document } from "mongodb";
import { sentimentPulsesCollection } from "@/lib/db/repositories/sentimentPulses";

export interface ApplyPriceMultipliersResult {
  updated: number;
  pulseCount: number;
}

export type PriceMultiplierOperation = Extract<
  AnyBulkWriteOperation<Corporation>,
  { updateOne: unknown }
>;

/**
 * Applies sentiment and order-flow multipliers to each corp's fundamentalSharePrice
 * and writes the result to sharePrice. Called by the 5-minute stock-exchange-refresh
 * cron before rebuilding snapshots so both share the same price state.
 */
// The TTL index only needs creating once per process, not on every 5-minute
// cron run. createIndex is a no-op server-side when the index exists, but it
// still costs a round-trip; memo it per process.
let sentimentTtlEnsured = false;
async function ensureSentimentPulseTtlIndex(database: Db): Promise<void> {
  if (sentimentTtlEnsured) return;
  await sentimentPulsesCollection<Document>(database).createIndex(
    { createdAt: 1 },
    { expireAfterSeconds: 86400, name: "ttl_createdAt" }
  );
  sentimentTtlEnsured = true;
}

export async function loadPriceMultiplierContext(database: Db) {
  await ensureSentimentPulseTtlIndex(database);
  const [pulses, confidenceDocs, activeFtaPairs] = await Promise.all([
    sentimentPulsesCollection(database).find({}).toArray(),
    macroMetricsCollection<Document>(database)
      .find({}, { projection: { "economic.investorConfidence.value": 1 } })
      .toArray(),
    loadActiveFtaPairs(database),
  ]);
  return { pulses, confidenceDocs, activeFtaPairs };
}

export async function applyPriceMultipliers(
  db?: Db,
  options?: {
    preloadedSectors?: ReadonlyArray<{
      corporationId: { toString(): string };
      countryId: string;
      sectorType: string;
    }>;
    preloadedCorps?: ReadonlyArray<Corporation>;
    preloadedContext?: Awaited<ReturnType<typeof loadPriceMultiplierContext>>;
    operations?: PriceMultiplierOperation[];
    fundamentalPrices?: ReadonlyMap<string, number>;
    currentTurn?: number;
  }
): Promise<ApplyPriceMultipliersResult> {
  const database = db ?? (await getDb());
  const now = new Date();

  const [multiplierContext, corps, sectors] = await Promise.all([
    options?.preloadedContext ?? loadPriceMultiplierContext(database),
    options?.preloadedCorps ??
      corporationsCollection(database)
        .find(
          { fundamentalSharePrice: { $exists: true } },
          {
            projection: {
              _id: 1,
              countryId: 1,
              headquartersState: 1,
              type: 1,
              secondaryType: 1,
              fundamentalSharePrice: 1,
              sharePrice: 1,
              publicFloat: 1,
              totalShares: 1,
              priceMultiplierRevision: 1,
              orderFlowMultiplier: 1,
              orderFlowWindowBuyValue: 1,
              orderFlowWindowSellValue: 1,
              ceoOusterPricePenalty: 1,
            },
          }
        )
        .toArray(),
    options?.preloadedSectors
      ? Promise.resolve(options.preloadedSectors)
      : corporateSectorsCollection(database)
          .find(
            {},
            {
              projection: {
                corporationId: 1,
                countryId: 1,
                sectorType: 1,
              },
            }
          )
          .toArray(),
  ]);
  const { pulses, confidenceDocs, activeFtaPairs } = multiplierContext;

  const investorConfidenceByState = new Map<string, number>();
  for (const doc of confidenceDocs) {
    const value = (doc as { economic?: { investorConfidence?: { value?: number } } }).economic
      ?.investorConfidence?.value;
    if (typeof value === "number" && Number.isFinite(value)) {
      investorConfidenceByState.set(String(doc._id), value);
    }
  }

  if (corps.length === 0) return { updated: 0, pulseCount: pulses.length };

  const operatingSectorKeysByCorpId = new Map<string, Set<string>>();
  const operatingSectorTypesByCorpId = new Map<string, Set<string>>();
  for (const sector of sectors) {
    const corpId = sector.corporationId.toString();
    const operatingType = sector.sectorType;
    const sectorKeys = operatingSectorKeysByCorpId.get(corpId) ?? new Set<string>();
    sectorKeys.add(`${sector.countryId}:${operatingType}`);
    operatingSectorKeysByCorpId.set(corpId, sectorKeys);
    const sectorTypes = operatingSectorTypesByCorpId.get(corpId) ?? new Set<string>();
    sectorTypes.add(operatingType);
    operatingSectorTypesByCorpId.set(corpId, sectorTypes);
  }

  const ops: PriceMultiplierOperation[] = [];
  const pulsesForCorp = indexSentimentPulses(pulses);

  for (const corp of corps) {
    const corpId = corp._id.toString();
    const sectorTypes = [
      ...(operatingSectorTypesByCorpId.get(corpId) ?? new Set<string>()),
      ...(corp.type ? [corp.type] : []),
      ...(corp.secondaryType ? [corp.secondaryType] : []),
    ];
    const operatingSectorKeys = operatingSectorKeysByCorpId.get(corpId) ?? new Set<string>();

    const plannedPrice = options?.fundamentalPrices?.get(corpId);
    const fundamentalPrice = plannedPrice ?? corp.fundamentalSharePrice ?? 0;
    if (fundamentalPrice <= 0) continue;

    const sentimentMultiplier = computeSentimentMultiplier(
      pulsesForCorp(corpId, corp.countryId, sectorTypes, operatingSectorKeys),
      now,
      corpId,
      corp.countryId,
      sectorTypes,
      operatingSectorKeys,
      activeFtaPairs
    );

    const prevOrderFlowMultiplier = corp.orderFlowMultiplier ?? 1.0;
    const newOrderFlowMultiplier = computeOrderFlowMultiplier(
      corp.orderFlowWindowBuyValue ?? 0,
      corp.orderFlowWindowSellValue ?? 0,
      corp.publicFloat ?? 0,
      corp.sharePrice ?? fundamentalPrice,
      corp.totalShares ?? 10_000_000,
      prevOrderFlowMultiplier
    );

    // HQ-state investor confidence: heavy for the home state, bounded (±12%).
    const hqConfidenceMultiplier = getHqConfidenceSentiment(
      corp.headquartersState != null
        ? investorConfidenceByState.get(corp.headquartersState)
        : undefined
    );

    const ousterPenaltyMultiplier = ceoOusterPriceMultiplier(
      corp.ceoOusterPricePenalty,
      options?.currentTurn ?? 0
    );
    const newPrice =
      Math.round(
        fundamentalPrice *
          sentimentMultiplier *
          hqConfidenceMultiplier *
          newOrderFlowMultiplier *
          ousterPenaltyMultiplier *
          100
      ) / 100;

    ops.push({
      updateOne: {
        // A pricing pass consumes only its observed flow window and observed valuation.
        filter: {
          _id: corp._id,
          fundamentalSharePrice: corp.fundamentalSharePrice,
          priceMultiplierRevision:
            corp.priceMultiplierRevision === undefined
              ? { $exists: false }
              : corp.priceMultiplierRevision,
          sharePrice: corp.sharePrice === undefined ? { $exists: false } : corp.sharePrice,
          publicFloat: corp.publicFloat === undefined ? { $exists: false } : corp.publicFloat,
          totalShares: corp.totalShares === undefined ? { $exists: false } : corp.totalShares,
        },
        update: {
          $inc: {
            priceMultiplierRevision: 1,
            orderFlowWindowBuyValue: -(corp.orderFlowWindowBuyValue ?? 0),
            orderFlowWindowSellValue: -(corp.orderFlowWindowSellValue ?? 0),
          },
          $set: {
            ...(plannedPrice !== undefined ? { fundamentalSharePrice: plannedPrice } : {}),
            sharePrice: newPrice,
            orderFlowMultiplier: newOrderFlowMultiplier,
            updatedAt: now,
          },
        },
      },
    });
  }

  if (options?.operations) {
    options.operations.push(...ops);
    return { updated: ops.length, pulseCount: pulses.length };
  }
  const result =
    ops.length > 0
      ? await corporationsCollection(database).bulkWrite(ops, { ordered: false })
      : null;
  return { updated: result?.matchedCount ?? 0, pulseCount: pulses.length };
}
