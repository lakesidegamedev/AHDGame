import type { ElectricityNetwork } from "@/lib/electricityNetwork/rules/types";
import type { Db } from "mongodb";
import type { State } from "@/lib/db/types/state";
import type { CommodityPrice, GameConfig } from "@/lib/db/types";
import type { CountryId } from "@/lib/constants/countries";
import type { Tariff } from "@/lib/db/types/tariff";
import {
  crossBorderFreightCost,
  lawLever,
  type LawLevers,
} from "@/lib/resetLegislation/rules/lawLevers";
import { marketAtLeast } from "@/lib/market/featureFlag";
import {
  settleFreightNetwork,
  freightSettlementRampFraction,
  type FreightSettlement,
} from "@/lib/logistics/settlement";
import { buildSourcingDocs, SOURCING_FLOW_RETENTION_TURNS } from "@/lib/logistics/sourcingLedger";
import { stateHops } from "@/lib/logistics/stateDistance";
import { importerTariffOnFlow } from "@/lib/trade/tariffDrag";
import { PRIMARY_SECTOR_BY_COMMODITY } from "@/lib/trade/commoditySector";
import { applyFreightHaulDemand } from "@/lib/logistics/freightDemand";
import type { CommodityType } from "@/lib/constants/commodities";
import type { DemandUsesByState } from "@/lib/logistics/rules/purchaseExposure";
import type { SourcingOwnRoute } from "@/lib/logistics/sourcing";
import { NATIONAL_SCOPE_IDS } from "@/lib/constants/nationalScope";
import type { CountryLedger, GlobalLedger, StateLedger } from "./ledgerTypes";
import { commoditySourcingFlowsCollection } from "@/lib/db/repositories/commoditySourcingFlows";
import type { Document } from "mongodb";
import { sourcingNetworkLoadCollection } from "@/lib/db/repositories/sourcingNetworkLoad";
import { deferAfterTurn } from "@/lib/turn/deferredTurnWork";

export interface FreightSettlementInputs {
  electricityNetworkRead: Promise<PromiseSettledResult<ElectricityNetwork | undefined>>;
  /** National customs and export laws, by country. Absent means neutral. */
  lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>;
  config: Pick<
    GameConfig,
    | "canonicalFreightBillingEnabled"
    | "shortageResponsiveSourcingEnabled"
    | "freightSettlementRampStartTurn"
    | "freightSettlementRampTurns"
    | "ownFreightFirstStage"
  > | null;
  marketSystemMode: Parameters<typeof marketAtLeast>[0];
  allStates: Pick<State, "_id" | "countryId">[];
  stateToCountry: Map<string, string>;
  roadConditionByState: Map<string, number>;
  existingPriceMap: Map<string, CommodityPrice>;
  ledgerBasePrices: Record<CommodityType, number>;
  ledgerEraUnitScale: number;
  tariffDocs: Tariff[];
  ftaPairs: Parameters<typeof importerTariffOnFlow>[1];
  affinityFor: (commodity: CommodityType, exporter: CountryId, importer: CountryId) => number;
  demandUsesByState?: DemandUsesByState;
  ownRoutes?: readonly SourcingOwnRoute[];
  /** Freight capacity per owner and state; used only while gameConfig.ownFreightFirstStage >= 1. */
  ownFreightCapacityByState?: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /** Owner output per commodity and state; used only while gameConfig.ownFreightFirstStage >= 2. */
  ownFreightMarketSupply?: ReadonlyMap<
    CommodityType,
    ReadonlyMap<string, ReadonlyMap<string, number>>
  >;
}

/** Raw extractive commodities subject to L78 rawExportFrictionMult on cross-border exports. */
export const RAW_EXTRACTIVE_EXPORT_COMMODITIES: ReadonlySet<CommodityType> = new Set([
  "oil",
  "natural_gas",
  "coal",
  "iron",
  "rare_earth",
  "timber",
]);

/** Cross-border freight multiplier combining general trade freight and L78 raw export friction. */
export function crossBorderCommodityFreightCost(
  lawLeversByCountry: ReadonlyMap<string, Partial<LawLevers>> | undefined,
  commodity: CommodityType,
  origin: string | undefined,
  destination: string | undefined
): number {
  if (!origin || !destination || origin === destination) return 1;
  const base = crossBorderFreightCost(lawLeversByCountry, origin, destination);
  if (!RAW_EXTRACTIVE_EXPORT_COMMODITIES.has(commodity)) return base;
  return base * lawLever(lawLeversByCountry?.get(origin), "rawExportFrictionMult");
}

export interface FreightSettlementOutcome {
  freightSettlement: FreightSettlement | null;
  freightRampFraction: number;
  persistSourcing?: () => Promise<void>;
}

/**
 * Landed-price freight settlement, run on PRE-clearing balances (preserving
 * those raw balances for aggregate clearing). Determines which sellers each
 * state can buy from at landed price (ask + per-hop freight + tariff), bounded
 * by origin freight capacity. Persists routes and the delivered input
 * availability used by the following corporation turn.
 *
 * Ordering constraint: stays above clearAllCommodities/applyTradeConvergence,
 * which relieve byCountry in place. Freight demand (including final requests
 * refused by local capacity) is booked before clearing.
 */
export async function runFreightSettlementPhase(
  db: Db,
  inputs: FreightSettlementInputs,
  turn: number,
  now: Date,
  global: GlobalLedger,
  byState: StateLedger,
  byCountry: CountryLedger
): Promise<FreightSettlementOutcome> {
  const {
    marketSystemMode,
    allStates,
    stateToCountry,
    roadConditionByState,
    existingPriceMap,
    ledgerBasePrices,
    ledgerEraUnitScale,
    tariffDocs,
    ftaPairs,
    affinityFor,
    demandUsesByState,
    ownRoutes,
    ownFreightCapacityByState,
    ownFreightMarketSupply,
    config: freightSettlementConfig,
  } = inputs;
  // Gradual freight-settlement ramp: fade the effect in over a
  // configured window instead of a hard balance step. R scales the cap here and
  // the persisted billing money below; unset window → 1 (instant, unchanged).
  const freightRampFraction = freightSettlementRampFraction(freightSettlementConfig, turn);
  // While on, the sourcing pass's per-state shipping money aggregates are
  // persisted on the network doc for the next corporation turn to apportion.
  // Off (the default) writes nothing.
  const canonicalFreightBillingEnabled =
    freightSettlementConfig?.canonicalFreightBillingEnabled === true;
  let freightSettlement: FreightSettlement | null = null;
  let persistSourcing: (() => Promise<void>) | undefined;

  if (marketAtLeast(marketSystemMode, "ledger")) {
    const electricityNetwork = await inputs.electricityNetworkRead;
    if (electricityNetwork.status === "rejected") throw electricityNetwork.reason;
    const sourcingStates = allStates
      .filter((s) => !NATIONAL_SCOPE_IDS.has(s._id) && stateToCountry.has(s._id))
      .map((s) => ({ stateId: s._id, countryId: s.countryId as CountryId }));
    const tariffCache = new Map<string, number>();
    const blockedCache = new Map<string, boolean>();
    freightSettlement = settleFreightNetwork({
      electricityNetwork: electricityNetwork.value,
      states: sourcingStates,
      byState,
      byCountry,
      demandUsesByState,
      statePricesFor: (commodity) => existingPriceMap.get(commodity)?.statePrices,
      nationalPricesFor: (commodity) => existingPriceMap.get(commodity)?.nationalPrices,
      basePriceFor: (commodity) => ledgerBasePrices[commodity],
      freightPrice: existingPriceMap.get("freight")?.globalPrice ?? ledgerBasePrices.freight,
      eraUnitScale: ledgerEraUnitScale,
      hops: stateHops,
      shippingCostMultiplier: (_country, from, to) => {
        const average =
          ((roadConditionByState.get(from) ?? 60) + (roadConditionByState.get(to) ?? 60)) / 2;
        const roads = Math.max(0.97, Math.min(1.03, 1 - ((average - 60) / 40) * 0.03));
        return (
          roads *
          crossBorderFreightCost(
            inputs.lawLeversByCountry,
            stateToCountry.get(from),
            stateToCountry.get(to)
          )
        );
      },
      foreignShippingCostMultiplier: (commodity, exporter, importer) =>
        crossBorderCommodityFreightCost(inputs.lawLeversByCountry, commodity, exporter, importer),
      tariffRatePct: (commodity, exporter, importer) => {
        const key = `${commodity}\0${exporter}\0${importer}`;
        const cached = tariffCache.get(key);
        if (cached !== undefined) return cached;
        const sectorType = PRIMARY_SECTOR_BY_COMMODITY[commodity];
        const rate = sectorType
          ? importerTariffOnFlow(tariffDocs, ftaPairs, importer, exporter, sectorType)
          : 0;
        tariffCache.set(key, rate);
        return rate;
      },
      // affinity 0 <=> a blocking embargo matches the directed flow.
      isBlocked: (commodity, exporter, importer) => {
        const key = `${commodity}\0${exporter}\0${importer}`;
        const cached = blockedCache.get(key);
        if (cached !== undefined) return cached;
        const blocked = affinityFor(commodity, exporter, importer) === 0;
        blockedCache.set(key, blocked);
        return blocked;
      },
      shortageResponsiveSourcingEnabled:
        freightSettlementConfig?.shortageResponsiveSourcingEnabled === true,
      ownRoutes,
      ownFreightCapacityByState:
        (freightSettlementConfig?.ownFreightFirstStage ?? 0) >= 1
          ? (ownFreightCapacityByState ?? new Map())
          : undefined,
      ownFreightMarketSupply:
        (freightSettlementConfig?.ownFreightFirstStage ?? 0) >= 2
          ? (ownFreightMarketSupply ?? new Map())
          : undefined,
    });
    const { commodityDocs, networkDoc } = buildSourcingDocs(freightSettlement.sourcing, turn, now, {
      includeFreightBilling: canonicalFreightBillingEnabled,
      billingBalancesByState: byState,
      billingRampFraction: freightRampFraction,
      purchaseExposureMode: "active_delivered",
    });
    // Player/telemetry indicator: expose the ramp fraction while it is mid-flight
    // so the phase-in is legible on the markets tracker and admin view.
    if (freightRampFraction > 0 && freightRampFraction < 1) {
      networkDoc.freightSettlementRampFraction = Math.round(freightRampFraction * 10000) / 10000;
    }
    const ownRouteBillingScale = canonicalFreightBillingEnabled
      ? Math.max(0, Math.min(1, freightRampFraction))
      : 0;
    networkDoc.ownRouteDelivered = freightSettlement.sourcing.ownRouteDelivered.map((r) => ({
      ...r,
      units: Math.round(r.units * 10000) / 10000,
      freightCharge: Math.round((r.freightCharge ?? 0) * ownRouteBillingScale * 100) / 100,
    }));
    const sourcingPruneCutoff = turn - SOURCING_FLOW_RETENTION_TURNS;
    if (commodityDocs.length > 0) {
      // Lazy index for the {commodity} + latest-turn read path, mirroring
      // commodityFlows. Fire-and-forget.
      void commoditySourcingFlowsCollection<Document>(db)
        .createIndex({ commodity: 1, turn: -1 })
        .catch(() => {});
    }
    persistSourcing = async () => {
      const sourcingWrites: Promise<unknown>[] = [
        sourcingNetworkLoadCollection<Document>(db).updateOne(
          { turn },
          { $set: networkDoc },
          { upsert: true }
        ),
      ];
      if (commodityDocs.length > 0) {
        sourcingWrites.push(
          commoditySourcingFlowsCollection<Document>(db).bulkWrite(
            commodityDocs.map((doc) => ({
              replaceOne: {
                filter: { commodity: doc.commodity, turn: doc.turn },
                replacement: doc,
                upsert: true,
              },
            })),
            { ordered: false }
          )
        );
      }
      await Promise.all(sourcingWrites);
      if (turn % 24 === 0 && sourcingPruneCutoff > 0) {
        deferAfterTurn("commodityPrices.sourcingRetention", async () => {
          await Promise.all([
            commoditySourcingFlowsCollection<Document>(db).deleteMany({
              turn: { $lt: sourcingPruneCutoff },
            }),
            sourcingNetworkLoadCollection<Document>(db).deleteMany({
              turn: { $lt: sourcingPruneCutoff },
            }),
          ]);
        });
      }
    };

    // Freight demand wiring (ticket #1039): price-tolerant haul TEU, including
    // the final requests refused by local capacity, is booked before clearing.
    // Observed network load remains separately available as freightTeuByState.
    applyFreightHaulDemand(freightSettlement.sourcing.freightDemandTeuByState, {
      global,
      byState,
      byCountry,
      stateToCountry,
    });
  }

  return { freightSettlement, freightRampFraction, persistSourcing };
}
