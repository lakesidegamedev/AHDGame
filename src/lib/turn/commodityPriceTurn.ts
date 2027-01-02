import { decodeSectorSnapshots } from "@/lib/db/sectorSnapshot";
import { loadFinancialCrisisDemand } from "@/lib/livingConflict/financialDemand";
import { loadLegislativeStimulusDemand } from "@/lib/stimulusChecks/disbursement";
import { commodityFlowsCollection } from "@/lib/db/repositories/commodityFlows";
import { producerEconomyTurnsCollection } from "@/lib/db/repositories/producerEconomyTurns";
import type { ElectricityNetwork } from "@/lib/electricityNetwork/rules/types";
import {
  loadCommodityTradeContext,
  loadFundedCommodityOutcomes,
  settleCommodityPrices,
} from "@/lib/market/settleCommodityPrices";
import { substepMarker } from "@/lib/observability/phaseSubsteps";

/**
 * How commodity prices move each turn. processCommodityPriceTurn sums supply
 * and demand from owned sectors, prices each commodity as 50% global + 25%
 * national + 25% state, scales retail demand by GDP growth, and books
 * extraction depletion from realized output (realizedOutputFraction). A naval
 * blockade closes a country's seaborne trade lanes for the turn.
 *
 * Orchestration only: DB reads stay here, while pricing logic lives in
 * ./commodity/.
 */

import { getDb } from "@/lib/mongodb";
import type { Corporation, CentralBank, ExchangeRate } from "@/lib/db/types";
import {
  COUNTRY_CURRENCY_MAP,
  INITIAL_RATES,
  getRuntimeInitialRates,
} from "@/lib/constants/currencies";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  fxRateForCorpFromMap,
  resolveCorpLiquidCurrencyCode,
  withAuthoredEraRates,
} from "@/lib/currency/corporationCapital";
import {
  eraScaledBasePrices,
  EXTRACTABLE_RESOURCES,
  computeRawSupplyDemand,
  type SectorUnitsOut,
  type CommodityType,
  type ExtractableResource,
  RETAIL_GDP_DEMAND_SCALE,
  RETAIL_GDP_MULTIPLIER_MAX,
} from "@/lib/constants/commodities";
import {
  loadActiveSectorDemandModifierPctMap,
  loadActiveSectorOutputDemandModifierPctMap,
} from "@/lib/events/worldEvents/sectorDemandModifierMap";
import {
  getMarketSystemMode,
  marketAtLeast,
  getExtractionOutputScaleEnabled,
  getDemographicsDemandEnabled,
  getHouseholdConsumptionEnabled,
} from "@/lib/market/featureFlag";
import { PLANTS_HOUSEHOLD_SUPPLY_CAP } from "@/lib/turn/householdConsumption";
import {
  demandSupplyCapForStage,
  normalizeCommodityFixStage,
  retailGdpParamsForStage,
} from "@/lib/market/commodityFixStages";

import {
  inputDemandRealPhaseProgress,
  inputDemandRealPhaseStartTurnFrom,
} from "@/lib/market/inputDemandRealPhase";
import { GOVERNMENT_DEMAND_SUPPLY_CAP } from "@/lib/turn/commodity/rules/healthcareDemandCap";

import { computeExtractionCapacityMultipliers } from "@/lib/turn/extraction/extractionCapacity";
import { activeExtractionContractFilter } from "@/lib/db/collections/extractionContracts";
import { extractionContractsCollection } from "@/lib/db/repositories/extractionContracts";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";
import { loadCountryTiers } from "@/lib/country/countryTier";
import type { CountryId } from "@/lib/constants/countries";
import { readCommodityPriceProducerPath } from "@/lib/market/producerMarket/liveMode";

import { applySphereRoutedMacroContributions } from "@/lib/world/spheres/apply";

import { depletedCapacityDoc, extractionOpeningDoc } from "@/lib/extraction/depletion";
import {
  buildDepositMarketHeatByResource,
  resolveLiveExtractionRebalanceShare,
  scaleCapacityDocForRebalance,
} from "@/lib/extraction/rules/extractionRebalance";
import { extractionCapacityRebased as isExtractionCapacityRebased } from "@/lib/extraction/rules/extractionCapacityRebase";
import { computeEconScaleByCountry } from "@/lib/extraction/rules/econScale";
import {
  buildSlidingDepositContextForState,
  sumActiveCorporateDailyAnchorByCountry,
} from "@/lib/extraction/slidingDepositContext";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import { resolveCommodityNominalIndices } from "@/lib/market/commodityNominalIndex";

export { realizedOutputFraction } from "@/lib/extraction/realizedOutputFraction";
import {
  buildStateLookups,
  stateGdpAnchorBlend,
  buildSectorRows,
  buildGdpGrowthData,
  buildPrimeRateByState,
  buildExtractionRevenueInputs,
  withRealizedOutputCaps,
  accumulatePlantsUnits,
} from "./commodity/sectorLedger";
import { demandCalibrationFor } from "./commodity/demandLegs";

import { bookExtractionDepletion } from "./commodity/extractionDepletion";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { statesCollection } from "@/lib/db/repositories/states";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

import { bondsCollection } from "@/lib/db/repositories/bonds";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { politicalMetricsCollection } from "@/lib/db/repositories/politicalMetrics";
import { resetMetricSnapshotsCollection } from "@/lib/db/repositories/resetMetricSnapshots";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { readPreviousCommodityPrices } from "./commodity/previousPrices";

export interface CommodityPriceTurnResult {
  commoditiesUpdated: number;
  statesWithActivity: number;
  /** Total ₳ value of inter-country trade cleared this turn. */
  tradeClearedVolume: number;
}

/**
 * Compute and store commodity prices based on current owned sector supply/demand.
 * Called each turn after corporation turn processing.
 *
 * Retail sector demand is scaled by GDP growth (50% national average + 50% regional)
 * using the previous turn's GDP growth values from stateMetrics.
 *
 * Price formula per commodity:
 *   globalPrice  = computeMarketPrice(basePrice, globalSupply, globalDemand)
 *   nationalRaw  = computeMarketPrice(basePrice, countrySupply + stab, countryDemand + stab)
 *   regionalRaw  = computeMarketPrice(basePrice, stateSupply, stateDemand)
 *   blendedPrice = 0.5 × globalPrice + 0.25 × nationalRaw + 0.25 × regionalRaw
 *
 * COMMODITIES_NATIONAL_REGIONAL_PRICE_BLEND: regionalRaw falls through to nationalRaw
 * (financial, healthcare, advertising, real estate services), making the effective
 * blend 50% global + 50% national. State-level S/D is meaningless for these markets
 * because activity is driven by nationwide budgets, campaigns, or bond issuance.
 *
 * Only OWNED sectors count for supply/demand. Unowned does not participate.
 */
/** Turns of debt issuance that feed latent financial-services demand (one game year). */
export const DEBT_ISSUANCE_WINDOW_TURNS = 48;

/**
 * Bonds counted as recent debt issuance for the turn being processed.
 *
 * The window is the completed year before this turn, [turn - 48, turn), and a
 * bond still counts if it was matured or redeemed during this turn. Both rules
 * matter because bond issuance and maturity run in parallel with commodity
 * pricing: the old `issuedAtTurn > turn - 48 && matured: false` filter dropped
 * the cohort issued a year ago before this turn's replacement issue was
 * visible, so financial-services demand dipped every quarter.
 */
export function recentDebtIssuanceFilter(turn: number) {
  return {
    issuedAtTurn: { $gte: Math.max(0, turn - DEBT_ISSUANCE_WINDOW_TURNS), $lt: turn },
    $or: [{ matured: false }, { redeemedAtTurn: { $gte: turn } }],
  };
}

async function prepareProcessCommodityPriceTurn(turn: number) {
  const db = await getDb();
  const now = new Date();
  // Window covers one game year (48 turns). Latent financial demand derives from
  // sovereign and corporate debt issuance within this window. Short windows (e.g. 12)
  // leave countries whose only bonds were seeded at game start with zero demand once
  // those bonds age out, the 1-year window keeps demand stable across countries with
  // infrequent sovereign issuance (JP, CA, DE).
  // The tier snapshot is the registry read plus the background flag, in the
  // same round trip: `registeredIds` is exactly what getRegisteredCountryIds
  // returned, and `backgroundIds` names the countries whose book comes from
  // their macro economy (#5702). Empty on every world without the flag.
  const countryTiersRead = Promise.allSettled([loadCountryTiers(db)]).then(([result]) => result);
  const ledgerConfigRead = gameConfigCollection(db).findOne(
    { _id: "default" },
    {
      projection: {
        marketSystemMode: 1,
        productLinesV2Enabled: 1,
        commandEconomyEnabled: 1,
        commodityNominalPriceIndex: 1,
        commodityNominalPriceIndexTurn: 1,
        stateGdpAnchorPhaseStartTurn: 1,
        tradeConvergenceFullStartTurn: 1,
        householdConsumptionPerCapita: 1,
        commodityScarcityDriftEnabled: 1,
        stockCoverCapEnabled: 1,
        producerFundedBookStage: 1,
        producerMarketLiveFromTurn: 1,
        simTurnPhaseMode: 1,
        canonicalFreightBillingEnabled: 1,
        shortageResponsiveSourcingEnabled: 1,
        freightSettlementRampStartTurn: 1,
        freightSettlementRampTurns: 1,
        ownFreightFirstStage: 1,
        extractionOutputScaleEnabled: 1,
        demographicsDemandEnabled: 1,
        householdConsumptionEnabled: 1,
        commodityFixStage: 1,
        marketRecoveryStage: 1,
        inputDemandRealPhaseStartTurn: 1,
        producerPriceMaxMove: 1,
        producerScarcityMaxMove: 1,
        producerPriceMaxMultiplier: 1,
        producerSoftPriceCeilingStage: 1,
        producerExtractionRebalanceStage: 1,
        producerExtractionRebalanceStartTurn: 1,
        producerExtractionCapacityRebasedTurn: 1,
      },
    }
  );
  const marketSystemModeRead = ledgerConfigRead.then(getMarketSystemMode);
  const modifierReads = Promise.allSettled([
    loadActiveSectorDemandModifierPctMap(db, turn),
    loadActiveSectorOutputDemandModifierPctMap(db, turn),
  ]);
  const prevFlowsRead = Promise.allSettled([
    commodityFlowsCollection(db)
      .find({ turn: turn - 1 }, { projection: { commodity: 1, stockUnits: 1 } })
      .toArray(),
  ]).then(([result]) => result);

  // Fetch all owned sectors, GDP growth data, corporations, central banks, states, and budgets in parallel
  const presetStateRead = gameStateCollection(db).findOne(
    { _id: "current" },
    {
      projection: {
        preset: 1,
        currentYear: 1,
        stateGdpAnchoredDemand: 1,
        hardwareInputReliefStartTurn: 1,
        worldEpochId: 1,
        resetWorldId: 1,
      },
    }
  );
  const allSectorsRead = Promise.all([ledgerConfigRead, marketSystemModeRead]).then(
    ([config, mode]) => {
      const productsEnabled =
        config?.productLinesV2Enabled === true && marketAtLeast(mode, "plants");
      return corporateSectorsCollection(db)
        .find<Buffer>(
          {},
          {
            raw: true,
            batchSize: 20_000,
            projection: {
              sectorType: 1,
              revenue: 1,
              // Realized price leg (clearing factor / sold fraction) for the
              // input-demand deflator (src/lib/market/inputDemandRealPhase.ts).
              clearingFactor: 1,
              soldFraction: 1,
              countryId: 1,
              stateId: 1,
              corporationId: 1,
              strategyId: 1,
              transitionFromStrategyId: 1,
              transitionStartTurn: 1,
              productionPolicyLevel: 1,
              // Plants tier: real production, capacity, cold/embargo state.
              producedUnits: 1,
              soldUnits: 1,
              capitalStock: 1,
              operatingCapacityUnits: 1,
              mothballed: 1,
              embargoSuspended: 1,
              embargoExportExposure: 1,
              extractionRebalanceBasisAppliedTurn: 1,
              militaryDivertedFraction: 1,
              militaryDivertedTurn: 1,
              ...(productsEnabled
                ? {
                    outputUnitsByCommodity: 1,
                    outputAnchorByCommodity: 1,
                    productQualityByCommodity: 1,
                  }
                : {}),
            },
          }
        )
        .toArray()
        .then(decodeSectorSnapshots);
    }
  );
  const extractionRead = Promise.allSettled([
    Promise.all([
      stateResourceCapacityCollection(db)
        .find(
          {},
          {
            projection: {
              stateId: 1,
              countryId: 1,
              resources: 1,
              extractedUnits: 1,
              extractionDepletionTurn: 1,
              extractionOpeningUnits: 1,
            },
          }
        )
        .toArray(),
      extractionContractsCollection(db)
        .find(activeExtractionContractFilter(), {
          projection: { stateId: 1, corporationId: 1, resource: 1, share: 1, grantedBy: 1 },
        })
        .toArray(),
    ] as const),
  ]).then(([result]) => result);
  const allCorporationsRead = corporationsCollection(db)
    .find(
      {},
      {
        batchSize: 4_000,
        projection: {
          _id: 1,
          marketingBudget: 1,
          "bankCharter.status": 1,
          "bankCharter.totalLoans": 1,
          "bankCharter.currency": 1,
          liquidCapital: 1,
          headquartersState: 1,
          countryOwnerId: 1,
          countryId: 1,
          liquidCurrencyCode: 1,
          internalSupplyPolicy: 1,
          totalShares: 1,
          // An unconfigured subsidiary can inherit its parent's group policy.
          // Personal-only share registers cannot establish that ownership link.
          shareholders: {
            $cond: {
              if: {
                $or: [
                  { $ne: [{ $ifNull: ["$internalSupplyPolicy", null] }, null] },
                  { $gt: [{ $size: { $ifNull: ["$shareholders.corporationId", []] } }, 0] },
                ],
              },
              then: {
                $map: {
                  input: { $ifNull: ["$shareholders", []] },
                  as: "holder",
                  in: { corporationId: "$$holder.corporationId", shares: "$$holder.shares" },
                },
              },
              else: "$$REMOVE",
            },
          },
        },
      }
    )
    .toArray();
  const federalBudgetsRead = federalBudgetCollection(db)
    // Project the WHOLE category map, not named paths. A pinned projection
    // silently strips legs added later (and alternate spellings like
    // `health`), so a new GOVT_SPEND_DEMAND leg would read zero.
    .find(
      {},
      {
        projection: {
          countryId: 1,
          "spending.byCategory": 1,
          economicFactors: 1,
          currencyCode: 1,
          gdp: 1,
          gdpSmoothed: 1,
          lawLevers: 1,
        },
      }
    )
    .toArray();
  const initialReads = Promise.all([
    allSectorsRead,
    macroMetricsCollection(db)
      .find(
        {},
        {
          batchSize: 10_000,
          projection: {
            "economic.gdpGrowth.value": 1,
            // Household Ledger signals (used only when householdConsumptionEnabled)
            "economic.medianIncome.value": 1,
            "economic.unemploymentRate.value": 1,
            "economic.consumerConfidence.value": 1,
          },
        }
      )
      .toArray(),
    allCorporationsRead,
    centralBanksCollection(db)
      .find({})
      .project<Pick<CentralBank, "_id" | "countryId" | "primeRate">>({ countryId: 1, primeRate: 1 })
      .toArray(),
    statesCollection(db)
      .find({}, { batchSize: 10_000, projection: { _id: 1, countryId: 1, gdp: 1, population: 1 } })
      .toArray(),
    bondsCollection(db)
      .find(recentDebtIssuanceFilter(turn), {
        batchSize: 8_000,
        projection: {
          issuerType: 1,
          countryId: 1,
          corporationId: 1,
          totalIssued: 1,
          currencyCode: 1,
        },
      })
      .toArray(),
    federalBudgetsRead,
    exchangeRatesCollection(db)
      .find({})
      .project<Pick<ExchangeRate, "_id" | "currencyCode" | "rate">>({ currencyCode: 1, rate: 1 })
      .toArray(),
    // Admin-set one-turn price nudges for this turn
    commodityPricesCollection(db)
      .find({ nudgeTurn: turn, nudgePrice: { $ne: null } } as Record<string, unknown>, {
        projection: { commodity: 1, nudgePrice: 1 },
      })
      .toArray(),
    readPreviousCommodityPrices(db, turn),
    stateBudgetsCollection(db)
      .find({}, { batchSize: 10_000, projection: { stateId: 1, stateGdp: 1 } })
      .toArray(),
    presetStateRead,
  ]);
  const tradeContextRead = Promise.allSettled([loadCommodityTradeContext(db, turn)]).then(
    ([result]) => result
  );
  // Start epoch/mode-dependent reads as soon as config + gameState resolve,
  // overlapping with the heavier initialReads collections.
  const configAndStateRead = Promise.all([ledgerConfigRead, marketSystemModeRead, presetStateRead]);
  const householdConsumptionEnabledRead = ledgerConfigRead.then(getHouseholdConsumptionEnabled);
  const financialDemandPromise = Promise.all([
    householdConsumptionEnabledRead,
    allCorporationsRead,
    federalBudgetsRead,
  ]).then(([enabled, corps, budgets]) =>
    enabled
      ? Promise.allSettled([loadFinancialCrisisDemand(db, turn, corps, budgets)]).then(
          ([result]) => result
        )
      : null
  );
  const legislativeStimulusDemandPromise = Promise.all([
    householdConsumptionEnabledRead,
    federalBudgetsRead,
  ]).then(([enabled, budgets]) =>
    enabled
      ? Promise.allSettled([loadLegislativeStimulusDemand(db, turn, budgets)]).then(
          ([result]) => result
        )
      : null
  );
  const electricityNetworkRead = Promise.allSettled([
    configAndStateRead.then(([, mode, state]) =>
      marketAtLeast(mode, "ledger") && state?.worldEpochId
        ? producerEconomyTurnsCollection<{ _id: string; electricityNetwork?: ElectricityNetwork }>(
            db
          )
            .findOne(
              { _id: `${state.worldEpochId}:${turn}` },
              { projection: { electricityNetwork: 1 } }
            )
            .then((frozen) => frozen?.electricityNetwork)
        : undefined
    ),
  ]).then(([result]) => result);
  const producerPathRead = configAndStateRead.then(([config, , state]) =>
    readCommodityPriceProducerPath(db, {
      worldEpoch: state?.worldEpochId,
      turn,
      liveFromTurn: config?.producerMarketLiveFromTurn,
      allowUnclaimedLegacy: config?.simTurnPhaseMode === "macro-only",
    })
  );
  const fundedOutcomeRead = Promise.allSettled([
    Promise.all([producerPathRead, presetStateRead]).then(([path, state]) =>
      path === "funded" ? loadFundedCommodityOutcomes(db, state?.worldEpochId, turn) : null
    ),
  ]).then(([result]) => result);
  const [
    allSectors,
    allStateMetrics,
    allCorporations,
    centralBanks,
    allStates,
    recentBonds,
    federalBudgets,
    exchangeRateDocs,
    nudgeDocs,
    existingPrices,
    allStateBudgets,
    presetState,
  ] = await initialReads;
  const ledgerConfig = await ledgerConfigRead;
  const marketSystemMode = await marketSystemModeRead;
  const plantsLedgerEnabled = marketAtLeast(marketSystemMode, "plants");
  const householdConsumptionEnabled = await householdConsumptionEnabledRead;
  const financialDemandRead = householdConsumptionEnabled
    ? financialDemandPromise.then((res) => {
        if (!res) throw new Error("Missing financial demand");
        return res;
      })
    : null;
  const legislativeStimulusDemandRead = householdConsumptionEnabled
    ? legislativeStimulusDemandPromise.then((res) => {
        if (!res) throw new Error("Missing legislative stimulus demand");
        return res;
      })
    : null;
  const countryTiers = await countryTiersRead;
  if (countryTiers.status === "rejected") throw countryTiers.reason;
  const countries = countryTiers.value.registeredIds;
  const backgroundCountryIds = new Set<string>(countryTiers.value.backgroundIds);
  // Build set of natcorp corporation IDs (country-owned enterprises)
  const natcorpIds = new Set(
    allCorporations
      .filter((c: Corporation) => !!c.countryOwnerId)
      .map((c: Corporation) => c._id.toString())
  );

  // Per-corp FX lookup: normalize corp-level fields such as marketingBudget
  // before feeding commodity-demand math, so corps in different home currencies
  // contribute correctly to shared supply/demand curves.
  // fxByCurrency is also used later for government healthcare-spending
  // normalization.
  const fxByCurrency = new Map<CurrencyCode, number>(
    exchangeRateDocs.map((r) => [r.currencyCode as CurrencyCode, r.rate])
  );
  if (!fxByCurrency.has("USD")) fxByCurrency.set("USD", 1.0);

  // Budget-only economies (the six Warsaw Pact members of #3778 §1) are not in
  // FOREX_ACTIVE_COUNTRIES, so `seedExchangeRates` never writes them a row and
  // `fxByCurrency` has no entry. Falling straight through to 1.0 reads their
  // budgets as though 1 złoty = ₳1, inflating every ₳-normalized demand they
  // contribute. The authored era rate is the correct answer, so resolve it from
  // the preset's table before conceding to 1.0. INITIAL_RATES (2019) stays as
  // the last resort for an unknown preset, matching prior behaviour.
  const activePreset = presetState?.preset ?? "";
  // One calibration lookup for the whole pass: the supply caps bound the
  // calibrated demand and `applyDemandCalibration` applies it (ticket 1370).
  const demandCalibration = demandCalibrationFor(activePreset);
  const ledgerCurrentYear = presetState?.currentYear ?? null;
  withAuthoredEraRates(fxByCurrency, activePreset);
  // Resolved here, above the supply ledger, because a command economy's media
  // produces state information rather than sold advertising. Safe to add: every
  // positional cursor the turn tests stub is already consumed by the parallel
  // block above, so reads from here on fall through to the catch-all.
  const nominalIndices = resolveCommodityNominalIndices({
    index: ledgerConfig?.commodityNominalPriceIndex,
    lastTurn: ledgerConfig?.commodityNominalPriceIndexTurn,
    currentTurn: turn,
    countryInflationRates: federalBudgets.map(
      (budget) => budget.economicFactors?.inflationRate ?? Number.NaN
    ),
  });
  const commodityNominalPriceIndex = nominalIndices.current;
  const ledgerCommandEconomyEnabled = ledgerConfig?.commandEconomyEnabled === true;
  const eraRates = getRuntimeInitialRates(activePreset);
  /** ₳-normalizing FX rate for a country's budget, era-aware. */
  const fxRateForCountry = (countryId: string | undefined): number => {
    const code = (COUNTRY_CURRENCY_MAP[countryId as keyof typeof COUNTRY_CURRENCY_MAP] ??
      "USD") as CurrencyCode;
    return (
      fxByCurrency.get(code) ??
      eraRates[countryId as CountryId] ??
      INITIAL_RATES[countryId as CountryId] ??
      1.0
    );
  };

  const currencyByCorpId = new Map<string, { code: CurrencyCode | undefined; rate: number }>();
  const corporationById = new Map<string, Corporation>();
  for (const corp of allCorporations) {
    corporationById.set(corp._id.toString(), corp);
    currencyByCorpId.set(corp._id.toString(), {
      code: resolveCorpLiquidCurrencyCode(corp),
      rate: fxRateForCorpFromMap(corp, fxByCurrency),
    });
  }

  // ── Supply-ledger inputs ──────────────────────────────────────────────
  // Worlds reset after the state GDP unit fix read anchor GDP; older worlds keep
  // the raw stored figure so their demand does not shift mid-game.
  const gdpAnchorBlend = stateGdpAnchorBlend(
    presetState?.stateGdpAnchoredDemand === true,
    ledgerConfig?.stateGdpAnchorPhaseStartTurn,
    turn
  );
  const [politicalRoadRows, resetRoadRows] = await Promise.all([
    politicalMetricsCollection<{ _id: string; values?: Record<string, number> }>(db)
      .find({}, { batchSize: 10_000, projection: { _id: 1, values: 1 } })
      .toArray()
      .catch(() => []),
    presetState?.resetWorldId
      ? resetMetricSnapshotsCollection<{
          regionId?: string | null;
          observations?: Record<string, { value?: number | null }>;
        }>(db)
          .find(
            { worldId: presetState.resetWorldId, scope: "regional" },
            { batchSize: 10_000, projection: { regionId: 1, "observations.26.value": 1 } }
          )
          .toArray()
          .catch(() => [])
      : Promise.resolve([]),
  ]);
  const { stateGdpMap, stateToCountry, roadConditionByState } = buildStateLookups(
    allStates,
    allStateMetrics,
    gdpAnchorBlend > 0 ? activePreset : null,
    gdpAnchorBlend,
    { politicalRows: politicalRoadRows, resetRows: resetRoadRows }
  );

  // Plants tier: the world ledger reads real production instead of the revenue
  // nameplate. Resolved once and reused by the flow-ledger block below.
  const worldPreset = resolvePresetIdFromGameState(presetState);
  const ledgerEraUnitScale = getEraUnitScale(worldPreset);
  // Use one era base-price table so plant supply, demand, and seed prices
  // share the units used by clearing and shortfall damages.
  const LEDGER_BASE_PRICES = eraScaledBasePrices(ledgerEraUnitScale);

  // sectorId → realized ÷ nameplate extraction output. Filled by the extraction
  // block below (plants only) and read TWICE: once to book depletion, once to
  // scale the extraction SUPPLY contribution to the world ledger. Those two must
  // use the same fraction to keep booked depletion and realized supply aligned.
  const realizedFractionBySectorId = new Map<string, number>();

  const sectorData = buildSectorRows({
    allSectors,
    corporationById,
    natcorpIds,
    fxByCurrency,
    stateToCountry,
    ledgerCurrentYear,
    ledgerCommandEconomyEnabled,
    turn,
  });

  const gdpGrowthData = buildGdpGrowthData(allStateMetrics, stateGdpMap);

  // Central bank rates by country (needed for both real estate demand and financial demand)
  const centralBankByCountry = new Map<string, number>(
    centralBanks.map((b) => [b.countryId, b.primeRate])
  );
  const primeRateByState = buildPrimeRateByState(allStates, centralBankByCountry);

  // Structural extraction-shortage stabilizer (audit t873): boosts extraction
  // supply per-resource. Read once and threaded into both the capacity-check
  // input (below) and the raw S/D accumulation so the two stay consistent.
  const [extractionOutputScaleEnabled, demographicsDemandEnabled, producerPath] = await Promise.all(
    [
      getExtractionOutputScaleEnabled(ledgerConfig),
      getDemographicsDemandEnabled(ledgerConfig),
      producerPathRead,
    ]
  );
  const fixStageCfg = ledgerConfig;
  const extractionRebalanceShare = resolveLiveExtractionRebalanceShare(fixStageCfg, turn);
  const extractionCapacityRebased = isExtractionCapacityRebased(fixStageCfg);
  const inputDemandRealPhase = inputDemandRealPhaseProgress(
    inputDemandRealPhaseStartTurnFrom(fixStageCfg),
    turn
  );
  const commodityFixStage = normalizeCommodityFixStage(fixStageCfg?.commodityFixStage);
  const retailGdpParams = retailGdpParamsForStage(commodityFixStage, {
    scale: RETAIL_GDP_DEMAND_SCALE,
    max: RETAIL_GDP_MULTIPLIER_MAX,
  });
  const householdSupplyCap = demandSupplyCapForStage(
    commodityFixStage,
    PLANTS_HOUSEHOLD_SUPPLY_CAP
  );
  const governmentSupplyCap = demandSupplyCapForStage(
    commodityFixStage,
    GOVERNMENT_DEMAND_SUPPLY_CAP
  );

  // Pre-compute extraction capacity multipliers
  const extractionSectors = sectorData.filter((s) => s.sectorType === "extraction");
  let extractionMultipliers: Map<string, Partial<Record<ExtractableResource, number>>> | undefined;
  if (extractionSectors.length > 0) {
    const extractionResult = await extractionRead;
    if (extractionResult.status === "rejected") throw extractionResult.reason;
    const extractionStateIds = new Set(extractionSectors.map((sector) => sector.stateId));
    const [capacityRows, contractRows] = extractionResult.value;
    const capacityDocs = capacityRows.filter((row) => extractionStateIds.has(row.stateId));
    const activeContracts = contractRows.filter((row) => extractionStateIds.has(row.stateId));

    const extractionInputs = buildExtractionRevenueInputs(
      extractionSectors,
      turn,
      LEDGER_BASE_PRICES,
      extractionOutputScaleEnabled,
      realizedFractionBySectorId,
      plantsLedgerEnabled,
      extractionRebalanceShare,
      extractionCapacityRebased
    );

    // P3b (plants only): deposits are FINITE. Ration against the
    // depletion-adjusted ceiling (the lesser of per-turn flow and units in
    // the ground), then book extraction against the reserve in plants mode.
    // Use the same market mode for both rationing and depletion.
    const plantsEnabled = plantsLedgerEnabled;
    let scaledCapacityDocs = capacityDocs;
    if (extractionRebalanceShare > 0) {
      const econScaleByCountry = computeEconScaleByCountry({
        states: allStates,
        corporateDailyAnchorByCountry: sumActiveCorporateDailyAnchorByCountry({
          sectors: allSectors,
          stateCountryById: stateToCountry,
          fxByCurrency,
        }),
        preset: activePreset || worldPreset,
      });
      const laggedBalances: Partial<
        Record<ExtractableResource, { supply?: number; demand?: number }>
      > = {};
      for (const p of existingPrices) {
        if ((EXTRACTABLE_RESOURCES as readonly string[]).includes(p.commodity)) {
          laggedBalances[p.commodity as ExtractableResource] = {
            supply: p.globalSupply,
            demand: p.globalDemand,
          };
        }
      }
      const marketHeatByResource = buildDepositMarketHeatByResource(laggedBalances);
      scaledCapacityDocs = capacityDocs.map((doc) =>
        scaleCapacityDocForRebalance(
          doc,
          extractionRebalanceShare,
          buildSlidingDepositContextForState({
            countryId: doc.countryId ?? stateToCountry.get(doc.stateId),
            stateId: doc.stateId,
            preset: activePreset || worldPreset,
            econScaleByCountry,
            marketHeatByResource,
          })
        )
      );
    }
    const rationingDocs = plantsEnabled
      ? scaledCapacityDocs.map((doc) => depletedCapacityDoc(extractionOpeningDoc(doc, turn)))
      : scaledCapacityDocs;
    extractionMultipliers = computeExtractionCapacityMultipliers(
      plantsEnabled
        ? withRealizedOutputCaps(extractionInputs, realizedFractionBySectorId)
        : extractionInputs,
      activeContracts,
      rationingDocs
    );
    if (plantsEnabled) {
      await bookExtractionDepletion(
        db,
        extractionInputs,
        extractionMultipliers,
        now,
        turn,
        realizedFractionBySectorId
      );
    }
  }

  // World Events v1 Phase 1: active sectorDemandModifier world-event
  // effects (e.g. royal-event's tourism bump), batch-loaded once per turn.
  const [demandModifierResult, outputModifierResult] = await modifierReads;
  if (demandModifierResult.status === "rejected") throw demandModifierResult.reason;
  if (outputModifierResult.status === "rejected") throw outputModifierResult.reason;
  const sectorDemandModifierPct = demandModifierResult.value;
  const sectorOutputDemandModifierPct = outputModifierResult.value;

  // At plants tier, use the same realization fraction for supply and depletion.
  if (plantsLedgerEnabled && realizedFractionBySectorId.size > 0) {
    for (const sector of sectorData) {
      const f = sector.sectorId ? realizedFractionBySectorId.get(sector.sectorId) : undefined;
      if (typeof f === "number") sector.extractionRealizedFraction = f;
    }
  }

  // Compute raw supply/demand in units (retail demand scaled by GDP growth)
  const sectorUnits: SectorUnitsOut = { supplyBySector: new Map(), inputDemandBySector: new Map() };
  const { global, byState, supplyByCorporation, demandTruncated, productionInputDemandByState } =
    computeRawSupplyDemand(
      sectorData,
      gdpGrowthData,
      stateGdpMap,
      turn,
      primeRateByState,
      extractionMultipliers,
      extractionOutputScaleEnabled,
      sectorDemandModifierPct,
      householdConsumptionEnabled,
      plantsLedgerEnabled,
      // Era plants worlds (ticket #1027 phase 2): express every dollars-derived
      // ledger leg in the SAME era unit basis plants `producedUnits` uses. Below
      // plants, and on modern worlds (eraUnitScale 1), this is a pure no-op.
      plantsLedgerEnabled ? ledgerEraUnitScale : 1,
      sectorOutputDemandModifierPct,
      // Issue #2054: the same era table the clearing offer splits on, so the
      // measured-production mix split is weight-identical on both sides.
      LEDGER_BASE_PRICES,
      // Ticket 1370: the 1.5x cap bounds CALIBRATED demand. See the parameter.
      demandCalibration,
      activePreset,
      sectorUnits,
      retailGdpParams,
      inputDemandRealPhase,
      presetState?.hardwareInputReliefStartTurn,
      extractionRebalanceShare,
      extractionCapacityRebased
    );

  // Plants-tier produced/sold units for the inventory advance (see module).
  const plantsUnitsByCommodity = plantsLedgerEnabled
    ? accumulatePlantsUnits(sectorData, turn, LEDGER_BASE_PRICES)
    : new Map<CommodityType, { produced: number; sold: number }>();

  // Tier-2 sphere-macro countries: last kernel tick's held contribution feeds every normal-turn global market, routed via primary-sphere rules so secondary ties cannot duplicate benefits.
  const macroApplied = await applySphereRoutedMacroContributions(db, global, turn);
  return {
    kind: "context" as const,
    context: {
      allCorporations,
      allStateBudgets,
      allStates,
      backgroundCountryIds,
      byState,
      commodityFixStage,
      commodityNominalPriceIndex,
      countries,
      db,
      demandTruncated,
      demographicsDemandEnabled,
      existingPrices,
      federalBudgets,
      fixStageCfg,
      fxByCurrency,
      fxRateForCountry,
      global,
      governmentSupplyCap,
      householdConsumptionEnabled,
      householdSupplyCap,
      LEDGER_BASE_PRICES,
      ledgerCommandEconomyEnabled,
      ledgerConfig,
      ledgerCurrentYear,
      ledgerEraUnitScale,
      macroApplied,
      nominalIndices,
      now,
      nudgeDocs,
      plantsLedgerEnabled,
      plantsUnitsByCommodity,
      presetState,
      producerPath,
      productionInputDemandByState,
      sectorData,
      sectorUnits,
      stateToCountry,
      turn,
      worldPreset,
      currencyByCorpId,
      allStateMetrics,
      demandCalibration,
      recentBonds,
      centralBankByCountry,
      activePreset,
      marketSystemMode,
      roadConditionByState,
      supplyByCorporation,
      financialDemandRead,
      legislativeStimulusDemandRead,
      electricityNetworkRead,
      prevFlowsRead,
      tradeContextRead,
      fundedOutcomeRead,
    },
  };
}
export type ProcessCommodityPriceTurnStageContext = Extract<
  Awaited<ReturnType<typeof prepareProcessCommodityPriceTurn>>,
  { kind: "context" }
>["context"];

export async function processCommodityPriceTurn(
  ...args: Parameters<typeof prepareProcessCommodityPriceTurn>
): Promise<CommodityPriceTurnResult> {
  const steps = substepMarker();
  const prepared = await prepareProcessCommodityPriceTurn(...args);
  steps.mark("prepare");
  const result = await settleCommodityPrices(prepared.context);
  steps.mark("settle");
  return result;
}
