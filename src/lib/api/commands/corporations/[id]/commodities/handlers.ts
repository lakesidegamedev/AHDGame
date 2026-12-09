import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError } from "@/lib/api/errors";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import { isCeoActor } from "@/lib/corporations/ceoActor";
import { getAuthUser } from "@/lib/auth";
import {
  isSittingCeoOfControllingParent,
  shouldRedactCorporationForViewer,
} from "@/lib/corporations/reservedCorporateHoldings";
import { computeCorpCommodityFlows } from "@/lib/corporations/corpCommodityFlows";
import { consumerEconomyShare } from "@/lib/market/producerMarket/consumerEconomyRules";
import {
  inputDemandRealPhaseProgress,
  inputDemandRealPhaseStartTurnFrom,
  sectorPriceLeg,
} from "@/lib/market/inputDemandRealPhase";
import { computeCorpMarketShare } from "@/lib/corporations/corpMarketShare";
import { getMarketSystemMode, marketAtLeast } from "@/lib/market/featureFlag";
import { buildMarketContext } from "@/lib/market/marketContext";
import { loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import {
  fxRateForSectorHostFromMap,
  resolveSectorHostCurrencyCode,
  withAuthoredEraRates,
} from "@/lib/currency/corporationCapital";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import type { CorporateSector } from "@/lib/db/types/corporation";

import type { CommodityFlow } from "@/lib/db/types/commodityFlow";
import type { CommodityType } from "@/lib/constants/commodities";

import type { SupplyAgreement } from "@/lib/db/types/supplyAgreement";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { matchingSiteReceipt } from "@/lib/corporations/rules/siteStatement";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { commodityFlowsCollection } from "@/lib/db/repositories/commodityFlows";
import { supplyAgreementsCollection } from "@/lib/db/repositories/supplyAgreements";

interface RouteParams {
  params: Promise<{ id: string }>;
}

/** Sector fields the flow derivation reads. Mirrors the world supply ledger. */
type CommoditySector = Pick<
  CorporateSector,
  | "_id"
  | "sectorType"
  | "stateId"
  | "countryId"
  | "revenue"
  | "strategyId"
  | "transitionFromStrategyId"
  | "transitionStartTurn"
  | "producedUnits"
  | "capitalStock"
  | "operatingCapacityUnits"
  | "mothballed"
  | "productionPolicyLevel"
  | "embargoSuspended"
  | "embargoExportExposure"
  | "militaryDivertedFraction"
  | "militaryDivertedTurn"
  | "clearingFactor"
  | "soldFraction"
  | "plantsPnl"
  | "producerSettlement"
>;

// GET /api/corporations/[id]/commodities — Per-turn commodity output/consumption,
// regional breakdown, and by-industry market share for a corporation.
// Auth: public (financials of private corps are redacted from non-CEO viewers).
// Errors: 400, 404
export async function GET(request: Request, { params }: RouteParams) {
  try {
    const { id } = await params;
    const db = await getDb();

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    // Fog of war: private corps disclose no flows/share to non-CEO viewers.
    const authUser = await getAuthUser().catch(() => null);
    const modViewEnabled =
      !authUser?.isAdmin &&
      authUser?.isModerator === true &&
      new URL(request.url).searchParams.get("modView") === "1";
    const canViewPrivateSupply =
      authUser?.isAdmin === true ||
      modViewEnabled ||
      (!!authUser && isCeoActor(corporation, authUser)) ||
      (corporation.isPrivate === true &&
        (await isSittingCeoOfControllingParent(
          db,
          corporation,
          authUser?.userId,
          authUser?.activeCharacterId
        )));
    if (
      await shouldRedactCorporationForViewer(
        db,
        corporation,
        authUser?.userId,
        authUser?.isAdmin === true,
        modViewEnabled,
        authUser?.activeCharacterId
      )
    ) {
      return NextResponse.json(
        { isPrivate: true, clearingEnabled: false, commodities: [], regions: [], marketShare: [] },
        {
          headers: {
            "Cache-Control": "private, no-store",
          },
        }
      );
    }

    const mode = await getMarketSystemMode();
    const market = buildMarketContext(mode);

    const sectors = await corporateSectorsCollection(db)
      .find({ corporationId: corporation._id })
      .project<CommoditySector>({
        sectorType: 1,
        stateId: 1,
        countryId: 1,
        revenue: 1,
        strategyId: 1,
        transitionFromStrategyId: 1,
        transitionStartTurn: 1,
        // Plants tier: measured production is what actually reaches the market,
        // and the nameplate legs below need the policy/embargo/diversion chain.
        producedUnits: 1,
        capitalStock: 1,
        operatingCapacityUnits: 1,
        mothballed: 1,
        productionPolicyLevel: 1,
        embargoSuspended: 1,
        embargoExportExposure: 1,
        militaryDivertedFraction: 1,
        militaryDivertedTurn: 1,
        // Realized price leg, the input-demand deflator's input.
        clearingFactor: 1,
        soldFraction: 1,
        "plantsPnl.source": 1,
        "plantsPnl.turn": 1,
        "producerSettlement.turn": 1,
        "producerSettlement.inputsConsumed": 1,
        _id: 1,
      })
      .toArray();

    const stateIds = [...new Set(sectors.map((s) => s.stateId))];

    const [
      gameState,
      states,
      latestFlows,
      marketShare,
      gameConfig,
      exchangeRateDocs,
      stateResourceCapacityDocs,
      worldPreset,
      supplyAgreements,
      commodityPriceDocs,
    ] = await Promise.all([
      gameStateCollection(db).findOne(
        { _id: "current" },
        { projection: { currentTurn: 1, currentYear: 1, hardwareInputReliefStartTurn: 1 } }
      ),
      statesCollection(db)
        .find({ _id: { $in: stateIds } })
        .project<{ _id: string; name: string; region: string }>({ _id: 1, name: 1, region: 1 })
        .toArray(),
      // Latest global flow ledger row per commodity (market context).
      commodityFlowsCollection(db)
        .aggregate<CommodityFlow>([
          { $sort: { turn: -1 } },
          { $group: { _id: "$commodity", doc: { $first: "$$ROOT" } } },
          { $replaceRoot: { newRoot: "$doc" } },
        ])
        .toArray(),
      computeCorpMarketShare(db, corporation, sectors),
      gameConfigCollection(db).findOne(
        { _id: "default" },
        {
          projection: {
            brandLoyaltyEnabled: 1,
            brandLoyaltySliceEnabled: 1,
            sectorQualityEnabled: 1,
            supplyAgreementsEnabled: 1,
            marketSystemMode: 1,
            commandEconomyEnabled: 1,
            inputDemandRealPhaseStartTurn: 1,
            producerConsumerEconomyStage: 1,
            producerConsumerEconomyStartTurn: 1,
          },
        }
      ),
      exchangeRatesCollection(db)
        .find({}, { projection: { currencyCode: 1, rate: 1 } })
        .toArray(),
      stateResourceCapacityCollection(db)
        .find({ stateId: { $in: stateIds } }, { projection: { stateId: 1, resources: 1 } })
        .toArray(),
      loadWorldPreset(db),
      canViewPrivateSupply
        ? supplyAgreementsCollection(db)
            .find({
              buyerCorpId: corporation._id,
              status: { $in: ["active", "cancelling"] },
            })
            .project<
              Pick<
                SupplyAgreement,
                | "commodity"
                | "volumeCap"
                | "lastDeliveryTurn"
                | "lastDeliveredUnits"
                | "lastBuyerConsumptionUnits"
                | "previousDeliveryTurn"
                | "previousDeliveredUnits"
                | "previousBuyerConsumptionUnits"
              >
            >({
              commodity: 1,
              volumeCap: 1,
              lastDeliveryTurn: 1,
              lastDeliveredUnits: 1,
              lastBuyerConsumptionUnits: 1,
              previousDeliveryTurn: 1,
              previousDeliveredUnits: 1,
              previousBuyerConsumptionUnits: 1,
            })
            .toArray()
        : Promise.resolve([]),
      commodityPricesCollection(db)
        .find({}, { projection: { commodity: 1, globalPrice: 1 } })
        .toArray(),
    ]);

    const currentTurn = gameState?.currentTurn ?? 0;
    const stateInfoById = new Map(
      states.map((s) => [s._id, { name: s.name, region: s.region ?? null }])
    );
    const latestFlowByCommodity = new Map<CommodityType, CommodityFlow>(
      latestFlows.map((f) => [f.commodity, f])
    );
    const privateSupplyRollup = new Map<
      CommodityType,
      {
        contractedUnits: number;
        deliveredUnits: number;
        consumptionUnits: number | null;
        latestTurn: number | null;
        previousDeliveredUnits: number;
        previousConsumptionUnits: number | null;
        previousTurn: number | null;
      }
    >();
    if (gameConfig?.supplyAgreementsEnabled === true) {
      for (const agreement of supplyAgreements) {
        const existing = privateSupplyRollup.get(agreement.commodity) ?? {
          contractedUnits: 0,
          deliveredUnits: 0,
          consumptionUnits: null,
          latestTurn: null,
          previousDeliveredUnits: 0,
          previousConsumptionUnits: null,
          previousTurn: null,
        };
        existing.contractedUnits += Math.max(0, agreement.volumeCap);
        const deliveryTurn = agreement.lastDeliveryTurn;
        if (Number.isFinite(deliveryTurn)) {
          if (existing.latestTurn === null || deliveryTurn! > existing.latestTurn) {
            existing.latestTurn = deliveryTurn!;
            existing.deliveredUnits = Math.max(0, agreement.lastDeliveredUnits ?? 0);
            existing.consumptionUnits =
              agreement.lastBuyerConsumptionUnits !== undefined
                ? Math.max(0, agreement.lastBuyerConsumptionUnits)
                : null;
          } else if (deliveryTurn === existing.latestTurn) {
            existing.deliveredUnits += Math.max(0, agreement.lastDeliveredUnits ?? 0);
            if (agreement.lastBuyerConsumptionUnits !== undefined) {
              existing.consumptionUnits = Math.max(
                existing.consumptionUnits ?? 0,
                agreement.lastBuyerConsumptionUnits
              );
            }
          }
        }
        const previousTurn = agreement.previousDeliveryTurn;
        if (Number.isFinite(previousTurn)) {
          if (existing.previousTurn === null || previousTurn! > existing.previousTurn) {
            existing.previousTurn = previousTurn!;
            existing.previousDeliveredUnits = Math.max(0, agreement.previousDeliveredUnits ?? 0);
            existing.previousConsumptionUnits =
              agreement.previousBuyerConsumptionUnits !== undefined
                ? Math.max(0, agreement.previousBuyerConsumptionUnits)
                : null;
          } else if (previousTurn === existing.previousTurn) {
            existing.previousDeliveredUnits += Math.max(0, agreement.previousDeliveredUnits ?? 0);
            if (agreement.previousBuyerConsumptionUnits !== undefined) {
              existing.previousConsumptionUnits = Math.max(
                existing.previousConsumptionUnits ?? 0,
                agreement.previousBuyerConsumptionUnits
              );
            }
          }
        }
        privateSupplyRollup.set(agreement.commodity, existing);
      }
    }
    const privateSupplyByCommodity = new Map<
      CommodityType,
      {
        contractedUnits: number;
        deliveredUnits: number;
        consumptionUnits?: number;
        turn: number;
        previousDeliveredUnits?: number;
        previousConsumptionUnits?: number;
        previousTurn?: number;
      }
    >();
    for (const [commodity, rollup] of privateSupplyRollup) {
      if (rollup.latestTurn === null) continue;
      privateSupplyByCommodity.set(commodity, {
        contractedUnits: rollup.contractedUnits,
        deliveredUnits: rollup.deliveredUnits,
        turn: rollup.latestTurn,
        ...(rollup.consumptionUnits !== null ? { consumptionUnits: rollup.consumptionUnits } : {}),
        ...(rollup.previousTurn !== null
          ? {
              previousTurn: rollup.previousTurn,
              previousDeliveredUnits: rollup.previousDeliveredUnits,
              ...(rollup.previousConsumptionUnits !== null
                ? { previousConsumptionUnits: rollup.previousConsumptionUnits }
                : {}),
            }
          : {}),
      });
    }

    // Revenue is booked in each sector's HOST currency; the derivation
    // runs in ₳, the basis COMMODITY_BASE_PRICES use. Normalize here like
    // the world supply ledger does, or a sector reports its FX rate as output.
    const fxByCurrency = new Map<CurrencyCode, number>(
      exchangeRateDocs.map((r) => [r.currencyCode as CurrencyCode, r.rate])
    );
    // Some command-economy currencies are deliberately not player-traded and
    // have no exchangeRates row, but their sectors still book revenue in local
    // units. Falling back to 1.0 inflates them 13.5x to 27x, so fill only the
    // absent ones from the authored preset — exactly what the turn path does
    // in `buildLookups`. Live rates are never overwritten.
    withAuthoredEraRates(fxByCurrency, worldPreset);
    const flowSectors = sectors.map((sector) => ({
      ...sector,
      revenueAnchor: readCorpEconomicAnchor(
        sector.revenue,
        resolveSectorHostCurrencyCode(sector, corporation),
        fxRateForSectorHostFromMap(sector, corporation, fxByCurrency)
      ),
      capacityUnits: sector.operatingCapacityUnits ?? sector.capitalStock ?? null,
      priceLeg: sectorPriceLeg(sector.clearingFactor, sector.soldFraction),
      // Same booked bill the sector page shows; null until a turn has settled.
      inputsBookedPerDay: (() => {
        const receipt = matchingSiteReceipt(sector);
        return receipt ? receipt.inputsConsumed * TURNS_PER_DAY : null;
      })(),
    }));
    const globalPriceByCommodity = new Map(
      commodityPriceDocs.map((p) => [p.commodity, p.globalPrice])
    );
    const stateResourcesByState = new Map(
      stateResourceCapacityDocs.map((doc) => [doc.stateId, doc.resources])
    );

    const { commodities, regions } = computeCorpCommodityFlows(
      flowSectors,
      currentTurn,
      latestFlowByCommodity,
      stateInfoById,
      privateSupplyByCommodity,
      {
        plantsEnabled: marketAtLeast(mode, "plants"),
        isNatcorp: !!corporation.countryOwnerId,
        eraUnitScale: getEraUnitScale(worldPreset),
        preset: worldPreset,
        hardwareInputReliefStartTurn: gameState?.hardwareInputReliefStartTurn,
        inputDemandRealPhase: inputDemandRealPhaseProgress(
          inputDemandRealPhaseStartTurnFrom(gameConfig),
          currentTurn
        ),
        stateResourcesByState,
        currentYear: gameState?.currentYear,
        commandEconomyEnabled: gameConfig?.commandEconomyEnabled === true,
        consumerShare: consumerEconomyShare(
          gameConfig?.producerConsumerEconomyStage,
          gameConfig?.producerConsumerEconomyStartTurn,
          currentTurn
        ),
        globalPriceOf: (commodity) => globalPriceByCommodity.get(commodity),
      }
    );

    return NextResponse.json(
      {
        clearingEnabled: market.clearingEnabled,
        ledgerEnabled: marketAtLeast(mode, "ledger"),
        brandLoyaltyEnabled: gameConfig?.brandLoyaltyEnabled === true,
        brandLoyaltySliceEnabled: gameConfig?.brandLoyaltySliceEnabled === true,
        sectorQualityEnabled: gameConfig?.sectorQualityEnabled === true,
        supplyAgreementsEnabled: gameConfig?.supplyAgreementsEnabled === true,
        commodities,
        regions,
        marketShare,
      },
      {
        headers: {
          "Cache-Control": "private, no-store",
        },
      }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
