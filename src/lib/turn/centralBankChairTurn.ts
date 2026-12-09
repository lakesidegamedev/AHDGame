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
import { syncEuroMonetaryPolicy } from "@/lib/currency/euro/service";
import type { Db, UpdateOneModel } from "mongodb";
import { ObjectId } from "mongodb";
import type { CentralBank } from "@/lib/db/types/centralBank";

import type { State } from "@/lib/db/types/state";
import { nationalOutputGap } from "@/lib/metricEngine/outputTrend";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { getInflationTarget } from "@/lib/budget/inflation";
import { resolveEffectiveInflationTarget } from "@/lib/centralBank/rules/policyTarget";
import {
  processNppChairAutoRate,
  processNppCurrencyDefence,
  type NppChairTurnInputs,
} from "@/lib/nppAutonomy/nppChairAutoRate";
import { getStartingYearForPreset } from "@/lib/constants/turnTime";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { boardCanCarryMotions } from "@/lib/centralBank/fomc";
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
import { NPP_ENGINE_LEVEL } from "@/lib/nppAutonomy/engineVersion";
import { FX_LOOKBACK_TURNS } from "@/lib/nppAutonomy/v6/rules/fxRateResponse";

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
  const banks = await centralBanksCollection(db)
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
        | "primeRate"
        | "lastRateChangeTurn"
        | "lastStandingAdviceTurn"
        | "fomcBoard"
        | "governmentControlled"
        | "chairNppId"
        | "chairAlignment"
        | "monetaryAuthorityId"
        | "targetInflationOverride"
      >
    >({
      _id: 1,
      countryId: 1,
      chairInfamy: 1,
      resolveStreak: 1,
      chairCharacterId: 1,
      chairMode: 1,
      primeRate: 1,
      lastRateChangeTurn: 1,
      // Paces the standing-advice fallback on government-controlled banks.
      lastStandingAdviceTurn: 1,
      fomcBoard: 1,
      // Needed by the auto-rate gate below: an unprojected field reads as
      // undefined, which `isBankGovernmentControlled` treats as "no explicit
      // statute", silently falling back to the historical default.
      governmentControlled: 1,
      // Attributes the autonomous chair's own rate changes in the published
      // history; unprojected it reads as undefined and every automated move
      // would be recorded against the anonymous system actor instead.
      chairNppId: 1,
      // The NPP chair's alignment is a scoring input for its resolve stance.
      chairAlignment: 1,
      monetaryAuthorityId: 1,
      targetInflationOverride: 1,
    })
    .toArray();
  if (banks.length === 0) {
    return {
      banksProcessed: 0,
      chairsPenalized: 0,
      bankWritesMatched: 0,
      bankWritesModified: 0,
      highScrutinyDiagnostics: [],
    };
  }

  // Pre-collect budget IDs and national doc IDs for batching
  const budgetIdSet = new Set<string>();
  const nationalDocIdSet = new Set<string>();

  for (const bank of banks) {
    const countryId = bank.countryId as CountryId;
    const config = COUNTRY_CONFIGS[countryId];
    if (!config) continue;
    const budgetId = getNationalBudgetId(countryId);
    budgetIdSet.add(budgetId);
    const nationalDocId = getNationalDocId(countryId);
    if (nationalDocId) nationalDocIdSet.add(nationalDocId);
  }

  const nppCountries = banks
    .filter((b) => b.chairMode === "npp" && COUNTRY_CONFIGS[b.countryId as CountryId])
    .map((b) => b.countryId as CountryId);
  const [budgets, nationalMetricsDocs, gapRegions, gameState, chairGameConfig] = await Promise.all([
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
                },
              }
            )
            .toArray()
        )
      : Promise.resolve([]),
    nationalDocIdSet.size > 0
      ? macroMetricsCollection(db)
          .find(
            { _id: { $in: [...nationalDocIdSet] } },
            { projection: { "economic.gdpGrowth.value": 1, "economic.unemploymentRate.value": 1 } }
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
              }
            )
            .toArray()
        )
      : Promise.resolve([]),
    getGameStateCollection(db).then((collection) =>
      collection.findOne(
        { _id: "current" },
        {
          projection: {
            currentYear: 1,
            startingYear: 1,
            preset: 1,
            euroMonetaryUnion: 1,
            nppAutonomyLevel: 1,
            nppAutonomyEnabled: 1,
          },
        }
      )
    ),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { commandEconomyEnabled: 1, consumerInflationExpectationsEnabled: 1 } }
    ),
  ]);
  const budgetById = new Map(budgets.map((b) => [b._id.toString(), b]));
  const metricsById = new Map(nationalMetricsDocs.map((m) => [m._id.toString(), m]));
  const regionsByCountry = new Map<string, State[]>();
  for (const region of gapRegions) {
    const list = regionsByCountry.get(region.countryId) ?? [];
    list.push(region);
    regionsByCountry.set(region.countryId, list);
  }
  const currentYear = gameState?.currentYear;
  const startingYear =
    gameState?.startingYear ?? getStartingYearForPreset(gameState?.preset ?? DEFAULT_SEED_PRESET);
  const commandEconomyEnabled = chairGameConfig?.commandEconomyEnabled === true;
  const consumerExpectationsEnabled =
    chairGameConfig?.consumerInflationExpectationsEnabled === true;

  // At v6 the player-country rail admits both player and NPP countries.
  const autonomyLevel =
    gameState?.nppAutonomyLevel ?? (gameState?.nppAutonomyEnabled === true ? "v0" : "off");
  const chairIds = banks.flatMap((bank) =>
    bank.chairMode === "npp" && bank.chairNppId ? [bank.chairNppId] : []
  );
  const exchangeRates =
    nppCountries.length > 0 && nppAutonomyLevelAtLeast(autonomyLevel, NPP_ENGINE_LEVEL)
      ? await exchangeRatesCollection(db)
          .find(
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
            }
          )
          .toArray()
      : [];
  const chairNames =
    chairIds.length > 0
      ? await nppsCollection<{ _id: ObjectId; name?: string }>(db)
          .find({ _id: { $in: chairIds } }, { projection: { name: 1 } })
          .toArray()
      : [];
  const exchangeRateByCountry = new Map(exchangeRates.map((fx) => [fx._id, fx]));
  const chairNameById = new Map(chairNames.map((chair) => [String(chair._id), chair.name]));

  const union = gameState?.euroMonetaryUnion;
  const commonIndicators = union
    ? aggregateEuroPolicyIndicators(
        Object.keys(union.members).map((id) => {
          const country = id as CountryId;
          const budget = budgetById.get(getNationalBudgetId(country));
          const metricId = getNationalDocId(country);
          const metrics = metricId ? metricsById.get(metricId) : undefined;
          return {
            gdpAnchor: (budget?.gdp ?? NaN) * getGdpAnchorRate(country, gameState?.preset),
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
      update: { $set: { chairInfamy: number; resolveStreak: number; updatedAt: Date } };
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

  for (const bank of banks) {
    const countryId = bank.countryId as CountryId;
    const config = COUNTRY_CONFIGS[countryId];
    if (!config) continue;

    const budgetId = getNationalBudgetId(countryId);
    const budget = budgetById.get(budgetId);
    const area = union?.authorityId === bank._id ? commonIndicators : undefined;
    const sharedPolicyInputsMissing = union?.authorityId === bank._id && !commonIndicators;
    const delegated = union != null && euroPolicyBankId(countryId, union) !== bank._id;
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
    const isStanceCorrect = sharedPolicyInputsMissing
      ? false
      : stanceIsCorrect(
          finiteOr(bank.primeRate, targetInflation),
          inflationRate,
          targetInflation,
          neutralRate,
          gdpGrowth,
          bank.chairMode === "npp" ? bank.chairAlignment : undefined,
          chairActivity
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

    bankBulkOps.push({
      updateOne: {
        filter: { _id: bank._id },
        update: {
          $set: {
            chairInfamy: newInfamy,
            resolveStreak: resolve.resolveStreak,
            updatedAt: new Date(),
          },
        },
      },
    });

    // NPP technocrat chairs: run the autonomous rate setter and skip the
    // character-side NPI bonus / action debit path (there is no character to
    // credit or penalize). chairInfamy is still decayed/written above for
    // display transparency.
    if (bank.chairMode === "npp") {
      // National governors retain their financial office but cannot set a
      // separate policy rate after delegation to the common authority.
      if (delegated || (bank.monetaryAuthorityId && bank.monetaryAuthorityId !== bank._id))
        continue;
      // Missing member data must not silently reduce common policy to the anchor economy.
      if (sharedPolicyInputsMissing) continue;
      // A functional FOMC committee (one that can still carry a motion) owns
      // the rate. Skip the single-chair autonomous setter to avoid two systems
      // moving primeRate on the same turn. When the board has decayed below the
      // carry-a-motion threshold no motion can ever pass, so the autonomous
      // chair holds the rate directly until nominations restore the board
      // (ticket #1238 follow-up).
      if (bank.fomcBoard && bank.fomcBoard.length > 0 && boardCanCarryMotions(bank.fomcBoard)) {
        continue;
      }
      const inputs: NppChairTurnInputs = {
        budget,
        nationalMetrics: nationalMetricsDoc,
        regions: regionsByCountry.get(countryId) ?? [],
        exchangeRate: exchangeRateByCountry.get(countryId),
        autonomyLevel,
        chairName: chairNameById.get(String(bank.chairNppId)),
        bankUpdates: rateUpdates,
        exchangeRateUpdates,
      };
      await processNppChairAutoRate(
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
      await processNppCurrencyDefence(db, bank, countryId, currentTurn, startingYear, area, inputs);
      continue;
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

  if (rateUpdates.length > 0) {
    await centralBanksCollection(db).bulkWrite(
      rateUpdates.map((updateOne) => ({ updateOne })),
      { ordered: false }
    );
  }
  if (exchangeRateUpdates.length > 0) {
    await exchangeRatesCollection(db).bulkWrite(
      exchangeRateUpdates.map((updateOne) => ({ updateOne })),
      { ordered: false }
    );
  }

  if (bankBulkOps.length > 0) {
    const bankWriteResult = await centralBanksCollection(db).bulkWrite(bankBulkOps as never);
    bankWritesMatched = bankWriteResult.matchedCount ?? 0;
    bankWritesModified = bankWriteResult.modifiedCount ?? 0;
  }
  if (charBulkOps.length > 0) {
    await (await getCharactersCollection(db)).bulkWrite(charBulkOps as never);
  }

  if (union) await syncEuroMonetaryPolicy(db, union);

  return {
    banksProcessed: banks.length,
    chairsPenalized,
    bankWritesMatched,
    bankWritesModified,
    highScrutinyDiagnostics,
  };
}
