import { withTurnValueSettlement } from "./withTurnValueSettlement";
/**
 * Central Bank Chair Turn Processing.
 *
 * Chair infamy from inflation and GDP growth: inflation far from target or low growth raises it, inflation near target or high growth lowers it, with natural 5% decay per turn (same as character infamy). Positive effects are dampened at higher scrutiny: multiplier = max(0.1, 1 - chairInfamy/150). Clamped 0-100.
 *
 * Chair bonus: +0.5 national influence per turn base; if chairInfamy > 25, halve to +0.25 NPI and debit 1.5 actions (actionRefresh grants chairActionBonus = 3, net 1.5).
 *
 * Runs after inflation recalc so inflation and GDP values are current.
 */

import { aggregateEuroPolicyIndicators, euroPolicyBankId } from "@/lib/currency/euro/rules";
import { getGdpAnchorRate } from "@/lib/currency/gdpAnchorRate";
import { getEraMonetaryBaseline } from "@/lib/constants/monetaryEra";
import { resolvePriceIndex } from "@/lib/metricEngine/rules/priceLevel";
import { syncEuroMonetaryPolicy } from "@/lib/currency/euro/service";
import type { Db, UpdateOneModel } from "mongodb";
import { ObjectId } from "mongodb";
import { FOMC_COMMITTEE_COUNTRY_IDS, type CentralBank } from "@/lib/db/types/centralBank";

import type { State } from "@/lib/db/types/state";
import { nationalOutputGap } from "@/lib/metricEngine/outputTrend";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getSeedCurrencyCode } from "@/lib/constants/currencies";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { getInflationTarget } from "@/lib/budget/inflation";
import { resolveEffectiveInflationTarget } from "@/lib/centralBank/rules/policyTarget";
import { isBankGovernmentControlled } from "@/lib/centralBank/governance";
import { isCommandEconomy } from "@/lib/economy/rules/commandEconomy";
import { defaultReserveRequirement } from "@/lib/banking/rules/reserves";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import { computeNppChairToolkitPlan } from "@/lib/nppAutonomy/rules/chairToolkit";
import { currentMoneyGrowth } from "@/lib/moneySupply/rules/growthSignal";
import {
  processNppChairAutoRate,
  processNppCurrencyDefence,
  type NppChairTurnInputs,
} from "@/lib/nppAutonomy/nppChairAutoRate";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { moneySupplySnapshotsCollection } from "@/lib/db/repositories/moneySupplySnapshots";
import type { MoneySupplySnapshot } from "@/lib/db/types/moneySupply";
import { getStartingYearForPreset } from "@/lib/constants/turnTime";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { boardCanCarryMotions } from "@/lib/centralBank/fomc";
import { isFomcEnabled } from "@/lib/centralBank/rules/fomcSystem";
import {
  capScrutinyGain,
  resolveRecoveryDelta,
  stanceIsCorrect,
} from "@/lib/centralBank/credibility";
import { INFAMY_PENALTY_THRESHOLD, computeScrutinyDelta } from "@/lib/centralBank/scrutinyRules";
export { computeScrutinyDelta } from "@/lib/centralBank/scrutinyRules";
import { getFederalBudgetCollection } from "@/lib/db/collections/federalBudget";
import { getStatesCollection } from "@/lib/db/collections/states";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { getCharactersCollection } from "@/lib/db/collections/characters";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { nppsCollection } from "@/lib/db/repositories/npps";
import type { ExchangeRate } from "@/lib/db/types/exchangeRate";
import { nppAutonomyLevelAtLeast } from "@/lib/nppAutonomy/featureFlag";
import { NPP_ENGINE_6_LEVEL } from "@/lib/nppAutonomy/engineVersion";
import { FX_LOOKBACK_TURNS } from "@/lib/nppAutonomy/v6/rules/fxRateResponse";
import { lawLever } from "@/lib/resetLegislation/rules/lawLevers";

/** Target GDP growth — deviations drive infamy */
const TARGET_GROWTH = 2.0;
/** Natural decay rate per turn (5%, same as character infamy) */
const INFAMY_DECAY = 0.95;

/** Action debit when infamy penalty is active (3 base - 1.5 = 1.5 net) */
const INFAMY_ACTION_DEBIT = 1.5;
const HIGH_SCRUTINY_DIAGNOSTIC_THRESHOLD = 90;
const MAX_SCRUTINY_DIAGNOSTICS = 5;

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export interface CentralBankChairTurnResult {
  banksProcessed: number;
  chairsPenalized: number;
  bankWritesMatched: number;
  bankWritesModified: number;
  highScrutinyDiagnostics: Array<{
    bankId: string;
    countryId: CountryId;
    previousInfamy: number;
    newInfamy: number;
    inflationRate: number;
    targetInflation: number;
    gdpGrowth: number;
    scrutinyDelta: number;
  }>;
}

export async function processCentralBankChairTurn(
  db: Db,
  currentTurn: number
): Promise<CentralBankChairTurnResult> {
  return withTurnValueSettlement(db, "central-bank-chair", currentTurn, (db) =>
    applyChairTurn(db, currentTurn)
  );
}

async function applyChairTurn(db: Db, currentTurn: number): Promise<CentralBankChairTurnResult> {
  const [banks, gameState, chairGameConfig] = await Promise.all([
    centralBanksCollection(db)
      .find({})
      .project<
        Pick<
          CentralBank,
          | "_id"
          | "countryId"
          | "chairInfamy"
          | "resolveStreak"
          | "chairCharacterId"
          | "chairMode"
          | "chairControlsLocked"
          | "chairSelectionPending"
          | "primeRate"
          | "lastRateChangeTurn"
          | "lastStandingAdviceTurn"
          | "rateChangesThisTerm"
          | "fomcTermStartedAtTurn"
          | "chairTermExpiresAtTurn"
          | "fomcBoard"
          | "governmentControlled"
          | "chairNppId"
          | "chairAlignment"
          | "monetaryAuthorityId"
          | "targetInflationOverride"
          | "forwardGuidance"
          | "bankReserveRequirement"
          | "iorbRate"
          | "overnightRepoRate"
          | "overnightRepoTargetDrain"
          | "overnightRepoBalance"
          | "externalBroadMoney"
        >
      >({
        _id: 1,
        countryId: 1,
        chairInfamy: 1,
        resolveStreak: 1,
        chairCharacterId: 1,
        chairMode: 1,
        chairControlsLocked: 1,
        chairSelectionPending: 1,
        primeRate: 1,
        lastRateChangeTurn: 1,
        lastStandingAdviceTurn: 1,
        rateChangesThisTerm: 1,
        fomcTermStartedAtTurn: 1,
        chairTermExpiresAtTurn: 1,
        fomcBoard: 1,
        governmentControlled: 1,
        chairNppId: 1,
        chairAlignment: 1,
        monetaryAuthorityId: 1,
        targetInflationOverride: 1,
        forwardGuidance: 1,
        bankReserveRequirement: 1,
        iorbRate: 1,
        overnightRepoRate: 1,
        overnightRepoTargetDrain: 1,
        overnightRepoBalance: 1,
        externalBroadMoney: 1,
      })
      .toArray(),
    getGameStateCollection(db).then((collection) =>
      collection.findOne(
        { _id: "current" },
        {
          projection: {
            currentYear: 1,
            startingYear: 1,
            preset: 1,
            euroMonetaryUnion: 1,
            eurozoneEnabled: 1,
            nppAutonomyLevel: 1,
            nppAutonomyEnabled: 1,
          },
        }
      )
    ),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      {
        projection: {
          commandEconomyEnabled: 1,
          consumerInflationExpectationsEnabled: 1,
          fomcEnabled: 1,
        },
      }
    ),
  ]);
  if (banks.length === 0) {
    return {
      banksProcessed: 0,
      chairsPenalized: 0,
      bankWritesMatched: 0,
      bankWritesModified: 0,
      highScrutinyDiagnostics: [],
    };
  }

  const currentYear = gameState?.currentYear;
  const startingYear =
    gameState?.startingYear ?? getStartingYearForPreset(gameState?.preset ?? DEFAULT_SEED_PRESET);
  const commandEconomyEnabled = chairGameConfig?.commandEconomyEnabled === true;
  const fomcEnabled = isFomcEnabled(chairGameConfig);
  const consumerExpectationsEnabled =
    chairGameConfig?.consumerInflationExpectationsEnabled === true;

  const autonomyLevel =
    gameState?.nppAutonomyLevel ?? (gameState?.nppAutonomyEnabled === true ? "v0" : "off");
  const autonomyEnabled = autonomyLevel !== "off";
  const baselineReserve = defaultReserveRequirement(getEraUnitScale(gameState?.preset));

  // Pre-collect IDs and country cohorts in one pass for batched reads.
  const budgetIdSet = new Set<string>();
  const nationalDocIdSet = new Set<string>();
  const nppCountries: CountryId[] = [];
  const chairIds: ObjectId[] = [];
  const toolkitBankCountries: CountryId[] = [];

  for (const bank of banks) {
    const countryId = bank.countryId as CountryId;
    const config = COUNTRY_CONFIGS[countryId];
    if (config) {
      budgetIdSet.add(getNationalBudgetId(countryId));
      const nationalDocId = getNationalDocId(countryId);
      if (nationalDocId) nationalDocIdSet.add(nationalDocId);
      if (bank.chairMode === "npp" || (bank.chairMode == null && bank.chairCharacterId == null)) {
        nppCountries.push(countryId);
      }
      if (
        bank.chairMode === "npp" ||
        (autonomyEnabled &&
          bank.chairMode == null &&
          bank.chairCharacterId == null &&
          !bank.chairSelectionPending &&
          !(bank.fomcBoard && bank.fomcBoard.length > 0))
      ) {
        toolkitBankCountries.push(countryId);
      }
    }
    if (bank.chairMode === "npp" && bank.chairNppId) {
      chairIds.push(bank.chairNppId);
    }
  }

  const safeFindArray = async <T>(cursor: { toArray?: () => Promise<T[]> } | undefined | null) =>
    cursor && typeof cursor.toArray === "function" ? cursor.toArray() : [];

  const [
    budgets,
    nationalMetricsDocs,
    gapRegions,
    exchangeRates,
    chairNames,
    sovereignBondDocs,
    moneySupplyDocs,
  ] = await Promise.all([
    budgetIdSet.size > 0
      ? getFederalBudgetCollection(db).then((collection) =>
          collection
            .find(
              { _id: { $in: [...budgetIdSet] } },
              {
                projection: {
                  "economicFactors.inflationRate": 1,
                  "economicFactors.expectedInflation": 1,
                  "economicFactors.offTargetInflationStreak": 1,
                  gdp: 1,
                  lawLevers: 1,
                },
                batchSize: 500,
              }
            )
            .toArray()
        )
      : Promise.resolve([]),
    nationalDocIdSet.size > 0
      ? macroMetricsCollection(db)
          .find(
            { _id: { $in: [...nationalDocIdSet] } },
            {
              projection: { "economic.gdpGrowth.value": 1, "economic.unemploymentRate.value": 1 },
              batchSize: 500,
            }
          )
          .toArray()
      : Promise.resolve([]),
    nppCountries.length > 0
      ? getStatesCollection(db).then((collection) =>
          collection
            .find(
              { countryId: { $in: nppCountries } },
              {
                projection: {
                  countryId: 1,
                  gdp: 1,
                  outputGap: 1,
                  outputTrendGrowth: 1,
                  realOutputStartTurn: 1,
                },
                batchSize: 500,
              }
            )
            .toArray()
        )
      : Promise.resolve([]),
    nppCountries.length > 0 && nppAutonomyLevelAtLeast(autonomyLevel, NPP_ENGINE_6_LEVEL)
      ? safeFindArray(
          exchangeRatesCollection(db).find(
            { _id: { $in: nppCountries } },
            {
              projection: {
                rate: 1,
                baseRate: 1,
                hardPeg: 1,
                fxRegime: 1,
                interventionPolicy: 1,
                rateHistory: { $slice: -(FX_LOOKBACK_TURNS * 2) },
              },
              batchSize: 500,
            }
          )
        )
      : Promise.resolve([]),
    chairIds.length > 0
      ? safeFindArray(
          nppsCollection<{ _id: ObjectId; name?: string }>(db).find(
            { _id: { $in: chairIds } },
            { projection: { name: 1 }, batchSize: 500 }
          )
        )
      : Promise.resolve([]),
    toolkitBankCountries.length > 0 && autonomyEnabled
      ? safeFindArray(
          bondsCollection(db).find(
            {
              issuerType: "sovereign",
              countryId: { $in: toolkitBankCountries },
              matured: false,
              defaulted: false,
              centralBankHoldings: { $gt: 0 },
            },
            { projection: { countryId: 1, centralBankHoldings: 1 }, batchSize: 500 }
          )
        )
      : Promise.resolve([]),
    toolkitBankCountries.length > 0 && autonomyEnabled
      ? safeFindArray(
          moneySupplySnapshotsCollection<MoneySupplySnapshot>(db).find(
            {
              turn: { $gte: Math.max(0, currentTurn - 2), $lte: currentTurn },
            },
            {
              projection: {
                currencyCode: 1,
                turn: 1,
                accountingVersion: 1,
                annualizedM2GrowthPct: 1,
              },
              batchSize: 500,
            }
          )
        )
      : Promise.resolve([]),
  ]);
  const budgetById = new Map(budgets.map((b) => [b._id.toString(), b]));
  const metricsById = new Map(nationalMetricsDocs.map((m) => [m._id.toString(), m]));
  const regionsByCountry = new Map<string, State[]>();
  for (const region of gapRegions) {
    const list = regionsByCountry.get(region.countryId) ?? [];
    list.push(region);
    regionsByCountry.set(region.countryId, list);
  }
  const exchangeRateByCountry = new Map(exchangeRates.map((fx) => [fx._id, fx]));
  const chairNameById = new Map(chairNames.map((chair) => [String(chair._id), chair.name]));
  const holdingsByCountry = new Map<string, number>();
  for (const bond of sovereignBondDocs) {
    if (!bond.countryId) continue;
    holdingsByCountry.set(
      bond.countryId,
      (holdingsByCountry.get(bond.countryId) ?? 0) + (bond.centralBankHoldings ?? 0)
    );
  }
  const latestM2ByCurrency = new Map<string, { turn: number; growth: number | null }>();
  for (const snap of moneySupplyDocs) {
    const prev = latestM2ByCurrency.get(snap.currencyCode);
    if (!prev || snap.turn >= prev.turn) {
      latestM2ByCurrency.set(snap.currencyCode, {
        turn: snap.turn,
        growth: currentMoneyGrowth(snap),
      });
    }
  }

  const union = gameState?.euroMonetaryUnion;
  const preset = gameState?.preset ?? DEFAULT_SEED_PRESET;
  const ecbBank = banks.find((b) => b._id === "ECB");
  const eurMemberFallback =
    !union && gameState?.eurozoneEnabled === true && ecbBank != null
      ? aggregateEuroPolicyIndicators(
          banks
            .filter((b) => {
              const cid = b.countryId as CountryId;
              return COUNTRY_CONFIGS[cid] && getSeedCurrencyCode(cid, preset) === "EUR";
            })
            .map((b) => {
              const country = b.countryId as CountryId;
              const budget = budgetById.get(getNationalBudgetId(country));
              const metricId = getNationalDocId(country);
              const metrics = metricId ? metricsById.get(metricId) : undefined;
              const rawInfl = budget?.economicFactors?.inflationRate;
              const expInfl = budget?.economicFactors?.expectedInflation;
              const effectiveInfl =
                consumerExpectationsEnabled &&
                typeof rawInfl === "number" &&
                Number.isFinite(rawInfl) &&
                typeof expInfl === "number" &&
                Number.isFinite(expInfl)
                  ? rawInfl > 2 && expInfl > 2
                    ? Math.max(rawInfl, expInfl)
                    : rawInfl < 2 && expInfl < 2
                      ? Math.min(rawInfl, expInfl)
                      : rawInfl
                  : rawInfl;
              const memberPriceIndex = Math.max(
                0.1,
                resolvePriceIndex(budget?.economicFactors?.householdPriceIndex)
              );
              return {
                gdpAnchor:
                  ((budget?.gdp ?? NaN) / memberPriceIndex) *
                  getGdpAnchorRate(country, gameState?.preset),
                inflationRate: effectiveInfl ?? NaN,
                gdpGrowth: metrics?.economic?.gdpGrowth?.value ?? TARGET_GROWTH,
                targetInflation: getInflationTarget(country, currentYear),
                neutralRate:
                  getEraMonetaryBaseline(country, currentYear)?.neutralPrimeRate ??
                  COUNTRY_CONFIGS[country].centralBank.defaultPrimeRate,
              };
            })
            .filter(
              (entry) =>
                Number.isFinite(entry.gdpAnchor) &&
                entry.gdpAnchor > 0 &&
                Number.isFinite(entry.inflationRate)
            )
        )
      : undefined;
  const commonIndicators = union
    ? aggregateEuroPolicyIndicators(
        Object.keys(union.members).map((id) => {
          const country = id as CountryId;
          const budget = budgetById.get(getNationalBudgetId(country));
          const metricId = getNationalDocId(country);
          const metrics = metricId ? metricsById.get(metricId) : undefined;
          const memberPriceIndex = Math.max(
            0.1,
            resolvePriceIndex(budget?.economicFactors?.householdPriceIndex)
          );
          return {
            gdpAnchor:
              ((budget?.gdp ?? NaN) / memberPriceIndex) *
              getGdpAnchorRate(country, gameState?.preset),
            inflationRate: budget?.economicFactors?.inflationRate ?? NaN,
            gdpGrowth: metrics?.economic?.gdpGrowth?.value ?? NaN,
            targetInflation: getInflationTarget(country, currentYear),
            neutralRate:
              getEraMonetaryBaseline(country, currentYear)?.neutralPrimeRate ??
              COUNTRY_CONFIGS[country].centralBank.defaultPrimeRate,
          };
        })
      )
    : undefined;

  let chairsPenalized = 0;
  let bankWritesMatched = 0;
  let bankWritesModified = 0;
  const highScrutinyDiagnostics: CentralBankChairTurnResult["highScrutinyDiagnostics"] = [];
  const bankBulkOps: Array<{
    updateOne: {
      filter: { _id: string };
      update: { $set: Record<string, unknown> };
    };
  }> = [];
  const charBulkOps: Array<{
    updateOne: {
      filter: { _id: ObjectId };
      update: { $inc: Record<string, number> };
    };
  }> = [];
  const rateUpdates: UpdateOneModel<CentralBank>[] = [];
  const exchangeRateUpdates: UpdateOneModel<ExchangeRate>[] = [];
  let ecbSyncedPolicy: {
    primeRate: number;
    forwardGuidance?: CentralBank["forwardGuidance"];
    bankReserveRequirement?: number;
    iorbRate?: number | null;
  } | null = null;
  const eurMirrorBankIds: string[] = [];

  // Process ECB before national EUR member docs so EUR mirrors receive this turn's rate & toolkit.
  const orderedBanks = [...banks].sort((a, b) => (a._id === "ECB" ? -1 : b._id === "ECB" ? 1 : 0));

  for (const bank of orderedBanks) {
    const countryId = bank.countryId as CountryId;
    const config = COUNTRY_CONFIGS[countryId];
    if (!config) continue;

    const budgetId = getNationalBudgetId(countryId);
    const budget = budgetById.get(budgetId);
    const area =
      union?.authorityId === bank._id
        ? commonIndicators
        : bank._id === "ECB"
          ? eurMemberFallback
          : undefined;
    const sharedPolicyInputsMissing = union?.authorityId === bank._id && !commonIndicators;
    const isEuroMirrorMember =
      !union &&
      gameState?.eurozoneEnabled === true &&
      ecbBank != null &&
      bank._id !== "ECB" &&
      getSeedCurrencyCode(countryId, preset) === "EUR" &&
      bank.chairMode !== "character" &&
      bank.chairCharacterId == null &&
      !(bank.fomcBoard && bank.fomcBoard.length > 0);
    const delegated =
      (union != null && euroPolicyBankId(countryId, union) !== bank._id) || isEuroMirrorMember;
    const baseTargetInflation = area?.targetInflation ?? getInflationTarget(countryId, currentYear);
    const targetInflation = resolveEffectiveInflationTarget(
      baseTargetInflation,
      bank.targetInflationOverride
    );
    const inflationRate =
      area?.inflationRate ?? finiteOr(budget?.economicFactors?.inflationRate, targetInflation);

    const nationalDocId = getNationalDocId(countryId);
    const nationalMetricsDoc = nationalDocId ? metricsById.get(nationalDocId) : null;
    const gdpGrowth =
      area?.gdpGrowth ?? finiteOr(nationalMetricsDoc?.economic?.gdpGrowth?.value, TARGET_GROWTH);
    const neutralRate =
      area?.neutralRate ??
      getEraMonetaryBaseline(countryId, currentYear)?.neutralPrimeRate ??
      config.centralBank.defaultPrimeRate;

    const currentInfamy = Math.min(100, Math.max(0, finiteOr(bank.chairInfamy, 0)));

    // A shared authority cannot be scored from its anchor country's fallback
    // values when any member's common-policy indicators are unavailable. Hold
    // scrutiny and its recovery streak until the complete shared input returns.
    const previousResolveStreak = finiteOr(bank.resolveStreak, 0);
    const offTargetInflationStreak = finiteOr(budget?.economicFactors?.offTargetInflationStreak, 0);
    const chairActivity =
      (bank.chairMode === "npp" || consumerExpectationsEnabled) && !area
        ? {
            outputGap: (() => {
              const m = nationalOutputGap(regionsByCountry.get(countryId) ?? [], currentTurn);
              return m ? m.gap * m.weight : null;
            })(),
            unemploymentRate: finiteOr(
              nationalMetricsDoc?.economic?.unemploymentRate?.value,
              Number.NaN
            ),
          }
        : undefined;
    const cbInflationWeightMult = lawLever(budget?.lawLevers, "cbInflationWeightMult");
    const isStanceCorrect = sharedPolicyInputsMissing
      ? false
      : stanceIsCorrect(
          finiteOr(bank.primeRate, targetInflation),
          inflationRate,
          targetInflation,
          neutralRate,
          gdpGrowth,
          bank.chairMode === "npp" ? bank.chairAlignment : undefined,
          chairActivity,
          cbInflationWeightMult
        );
    const rawDelta = sharedPolicyInputsMissing
      ? 0
      : computeScrutinyDelta(inflationRate, gdpGrowth, currentInfamy, targetInflation, {
          offTargetInflationStreak,
          stanceIsCorrect: isStanceCorrect,
          consumerExpectationsEnabled,
        });
    const totalDelta = capScrutinyGain(rawDelta);

    const resolve = sharedPolicyInputsMissing
      ? { resolveStreak: previousResolveStreak, relief: 0 }
      : resolveRecoveryDelta({
          correctStance: isStanceCorrect,
          previousStreak: previousResolveStreak,
        });

    const decayedInfamy = currentInfamy * INFAMY_DECAY;
    const newInfamy = sharedPolicyInputsMissing
      ? currentInfamy
      : Math.min(100, Math.max(0, decayedInfamy + totalDelta - resolve.relief));

    if (
      !sharedPolicyInputsMissing &&
      currentInfamy >= HIGH_SCRUTINY_DIAGNOSTIC_THRESHOLD &&
      highScrutinyDiagnostics.length < MAX_SCRUTINY_DIAGNOSTICS
    ) {
      highScrutinyDiagnostics.push({
        bankId: String(bank._id),
        countryId,
        previousInfamy: currentInfamy,
        newInfamy,
        inflationRate,
        targetInflation,
        gdpGrowth,
        scrutinyDelta: totalDelta,
      });
    }

    const bankSet: Record<string, unknown> = {
      chairInfamy: newInfamy,
      resolveStreak: resolve.resolveStreak,
      updatedAt: new Date(),
    };
    bankBulkOps.push({
      updateOne: {
        filter: { _id: bank._id },
        update: { $set: bankSet },
      },
    });
    if (isEuroMirrorMember) {
      eurMirrorBankIds.push(bank._id);
    }

    const isAutonomousUnseated =
      autonomyEnabled &&
      bank.chairMode == null &&
      bank.chairCharacterId == null &&
      !bank.chairSelectionPending &&
      !(bank.fomcBoard && bank.fomcBoard.length > 0);
    if (bank.chairMode === "npp" || isAutonomousUnseated) {
      if (delegated || (bank.monetaryAuthorityId && bank.monetaryAuthorityId !== bank._id))
        continue;
      if (sharedPolicyInputsMissing) continue;
      // A functioning committee and an autonomous chair must not both set rates.
      if (
        fomcEnabled &&
        bank.fomcBoard &&
        bank.fomcBoard.length > 0 &&
        boardCanCarryMotions(bank.fomcBoard)
      ) {
        continue;
      }
      const inputs: NppChairTurnInputs = {
        budget,
        nationalMetrics: nationalMetricsDoc,
        regions: regionsByCountry.get(countryId) ?? [],
        exchangeRate: exchangeRateByCountry.get(countryId),
        autonomyLevel,
        chairName: chairNameById.get(String(bank.chairNppId)),
        consumerExpectationsEnabled,
        allowAutonomousUnseated: isAutonomousUnseated,
        enforceFomcRateBudget:
          !fomcEnabled && FOMC_COMMITTEE_COUNTRY_IDS.has(bank._id) && !!bank.fomcBoard?.length,
        cbInflationWeightMult,
        bankUpdates: rateUpdates,
        exchangeRateUpdates,
      };
      const updatedPrime = await processNppChairAutoRate(
        db,
        bank,
        countryId,
        currentTurn,
        currentYear,
        commandEconomyEnabled,
        startingYear,
        area,
        inputs
      );
      if (bank.chairMode === "npp") {
        await processNppCurrencyDefence(
          db,
          bank,
          countryId,
          currentTurn,
          startingYear,
          area,
          inputs
        );
      }
      const effectivePrime =
        typeof updatedPrime === "number" && Number.isFinite(updatedPrime)
          ? updatedPrime
          : finiteOr(bank.primeRate, targetInflation);
      const canOperateToolkit =
        autonomyEnabled &&
        !bank.chairControlsLocked &&
        !isBankGovernmentControlled(bank, countryId, startingYear) &&
        !isCommandEconomy(countryId, currentYear, commandEconomyEnabled);
      if (canOperateToolkit) {
        const currencyCode =
          bank._id === "ECB"
            ? "EUR"
            : getSeedCurrencyCode(countryId, gameState?.preset ?? DEFAULT_SEED_PRESET);
        const m2Growth = latestM2ByCurrency.get(currencyCode)?.growth;
        const plan = computeNppChairToolkitPlan({
          inflationRate,
          expectedInflation:
            !area && consumerExpectationsEnabled
              ? budget?.economicFactors?.expectedInflation
              : undefined,
          targetInflation,
          primeRate: effectivePrime,
          gdpGrowth,
          excessMoneyGrowth: m2Growth != null ? m2Growth - gdpGrowth : null,
          externalBroadMoney: bank.externalBroadMoney ?? 0,
          overnightRepoBalance: bank.overnightRepoBalance ?? 0,
          currentOvernightRepoRate: bank.overnightRepoRate,
          currentOvernightRepoTargetDrain: bank.overnightRepoTargetDrain,
          sovereignBondHoldings: holdingsByCountry.get(countryId) ?? 0,
          baselineReserveRequirement: baselineReserve,
          alignment: bank.chairAlignment,
        });
        if (bank.forwardGuidance !== plan.forwardGuidance) {
          bankSet.forwardGuidance = plan.forwardGuidance;
          bankSet.forwardGuidanceTurn = currentTurn;
        }
        if (bank.bankReserveRequirement !== plan.bankReserveRequirement) {
          bankSet.bankReserveRequirement = plan.bankReserveRequirement;
        }
        if (bank.iorbRate !== plan.iorbRate) {
          bankSet.iorbRate = plan.iorbRate;
        }
        if ((bank.overnightRepoRate ?? null) !== plan.overnightRepoRate) {
          bankSet.overnightRepoRate = plan.overnightRepoRate;
        }
        if ((bank.overnightRepoTargetDrain ?? 0) !== plan.overnightRepoTargetDrain) {
          bankSet.overnightRepoTargetDrain = plan.overnightRepoTargetDrain;
        }
        if (bank._id === "ECB") {
          ecbSyncedPolicy = {
            primeRate: effectivePrime,
            forwardGuidance: plan.forwardGuidance,
            bankReserveRequirement: plan.bankReserveRequirement,
            iorbRate: plan.iorbRate,
          };
        }
      } else if (bank._id === "ECB") {
        ecbSyncedPolicy = {
          primeRate: effectivePrime,
          forwardGuidance: bank.forwardGuidance,
          bankReserveRequirement: bank.bankReserveRequirement,
          iorbRate: bank.iorbRate,
        };
      }
      continue;
    }

    if (bank._id === "ECB") {
      ecbSyncedPolicy = {
        primeRate: finiteOr(bank.primeRate, targetInflation),
        forwardGuidance: bank.forwardGuidance,
        bankReserveRequirement: bank.bankReserveRequirement,
        iorbRate: bank.iorbRate,
      };
    }

    if (!bank.chairCharacterId) continue;

    const isPenalized = newInfamy > INFAMY_PENALTY_THRESHOLD;
    if (isPenalized) chairsPenalized++;

    // The chair's national influence is the cabinet tier, granted by the
    // action refresh; only the infamy action debit is applied here.
    if (!isPenalized) continue;
    const incFields: Record<string, number> = { actions: -INFAMY_ACTION_DEBIT };

    charBulkOps.push({
      updateOne: {
        filter: { _id: new ObjectId(bank.chairCharacterId) },
        update: { $inc: incFields },
      },
    });
  }

  if (ecbSyncedPolicy && eurMirrorBankIds.length > 0) {
    const mirrorSet = new Set(eurMirrorBankIds);
    for (const op of bankBulkOps) {
      if (!mirrorSet.has(op.updateOne.filter._id)) continue;
      op.updateOne.update.$set.primeRate = ecbSyncedPolicy.primeRate;
      if (ecbSyncedPolicy.forwardGuidance) {
        op.updateOne.update.$set.forwardGuidance = ecbSyncedPolicy.forwardGuidance;
      }
      if (ecbSyncedPolicy.bankReserveRequirement !== undefined) {
        op.updateOne.update.$set.bankReserveRequirement = ecbSyncedPolicy.bankReserveRequirement;
      }
      if (ecbSyncedPolicy.iorbRate != null) {
        op.updateOne.update.$set.iorbRate = ecbSyncedPolicy.iorbRate;
      }
    }
  }

  const writeCentralBanks = async () => {
    if (rateUpdates.length > 0) {
      await centralBanksCollection(db).bulkWrite(
        rateUpdates.map((updateOne) => ({ updateOne })),
        { ordered: false }
      );
    }
    if (bankBulkOps.length > 0) {
      const bankWriteResult = await centralBanksCollection(db).bulkWrite(bankBulkOps as never, {
        ordered: false,
      });
      bankWritesMatched = bankWriteResult.matchedCount ?? 0;
      bankWritesModified = bankWriteResult.modifiedCount ?? 0;
    }
  };
  await Promise.all([
    writeCentralBanks(),
    exchangeRateUpdates.length > 0
      ? exchangeRatesCollection(db).bulkWrite(
          exchangeRateUpdates.map((updateOne) => ({ updateOne })),
          { ordered: false }
        )
      : Promise.resolve(),
    charBulkOps.length > 0
      ? getCharactersCollection(db).then((col) =>
          col.bulkWrite(charBulkOps as never, { ordered: false })
        )
      : Promise.resolve(),
  ]);

  if (union) await syncEuroMonetaryPolicy(db, union);

  return {
    banksProcessed: banks.length,
    chairsPenalized,
    bankWritesMatched,
    bankWritesModified,
    highScrutinyDiagnostics,
  };
}
