import { isDeepStrictEqual } from "node:util";
import type { CentralBank } from "@/lib/db/types";
import { withTurnValueSettlement } from "./withTurnValueSettlement";
import { currentMoneyGrowth } from "@/lib/moneySupply/rules/growthSignal";
/**
 * Inflation is recalculated every turn. recalculateInflationPerTurn reads each
 * country's prime rate, unemployment, GDP growth, deficit, tariffs, wage growth,
 * the commodity price trend over the last half game year, exchange rate moves and
 * money supply, then stores the new inflationRate and advances the household
 * price index.
 */
/**
 * Per-Turn Inflation Recalculation
 *
 * Recalculates inflation each turn so the economic trends chart reflects
 * real-time changes in monetary policy, unemployment, GDP growth, fiscal
 * stance, tariffs, and wage growth - rather than showing a flat line
 * between annual fiscal-year recalculations.
 *
 * Runs after nationalMetrics (so GDP growth / unemployment are current)
 * and before the interest-rate snapshot captures the value for history.
 */

import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { FederalBudget } from "@/lib/db/types/budget";

import { calculateCountryInflation, PEGGED_MONEY_GROWTH_COEFF } from "@/lib/budget/inflation";
import {
  computeMonetaryUnionInflationAnchor,
  type MonetaryUnionInflationAnchor,
} from "@/lib/budget/rules/inflationRegimeV2";
import { stepInflationExpectations } from "@/lib/budget/rules/inflationExpectations";
import { resolveEffectiveInflationTarget } from "@/lib/centralBank/rules/policyTarget";
import { getEraMonetaryBaseline } from "@/lib/constants/monetaryEra";
import { moneyGrowthCoefficient, resolveMonetaryRegime } from "@/lib/monetary/brettonWoods";
import {
  buildSavingsFlowPipeline,
  savingsFlowPressureRatio,
} from "@/lib/budget/savingsFlowPressure";
import { getCentralBankScope } from "@/lib/centralBank/helpers";
import { resolveActiveEuroMonetaryScope } from "@/lib/currency/euro/rules";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import {
  COUNTRY_CURRENCY_MAP,
  getCountryIdForCurrency,
  MONETARY_BASELINES,
} from "@/lib/constants/currencies";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { ensureFederalBudget } from "@/lib/turn/ensureFederalBudget";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import {
  advanceHouseholdPriceIndex,
  HOUSEHOLD_PRICE_INDEX_BASELINE,
} from "@/lib/economy/householdPriceIndex";
import { subhourStepStamp } from "@/lib/turn/subhour/stepFraction";
import {
  activeSubhourBase,
  restoreAdditive,
  restoreMultiplicative,
  type SubhourInflationBase,
} from "@/lib/turn/subhour/stepBase";
import { calculateFxInflationPressure } from "@/lib/turn/rules/fxInflationPressure";
import {
  commodityPressureForCountry,
  commodityShortagePressureForCountry,
  loadCommodityPressureSnapshots,
} from "@/lib/turn/commodityInflationPressure";
import {
  countryTurnTariffInflationExposure,
  loadTurnTariffInflationExposure,
  measuredTariffInflationRate,
} from "@/lib/tariffs/tariffInflationExposure";
import { getFederalBudgetCollection } from "@/lib/db/collections/federalBudget";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { savingsLedgerCollection } from "@/lib/db/repositories/savingsLedger";
import type { Document } from "mongodb";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { moneySupplySnapshotsCollection } from "@/lib/db/repositories/moneySupplySnapshots";

export interface InflationRecalcOptions {
  /**
   * Share of the coming turn's step to apply now, in (0, 1). Set only by the
   * :30 half tick (see turn/subhour/stepFraction.ts). Omitted = the turn.
   */
  stepFraction?: number;
}

export interface InflationRecalcStats {
  updated: number;
  /** Half tick only: budgets already half-stepped for this turn. */
  alreadyStepped: number;
  /** Turn only: budgets restored to their pre-:30 start before stepping. */
  rewound: number;
}

/**
 * Recalculate inflation for every country that has a central bank and
 * a federal budget, then persist the updated rate to the budget document.
 *
 * Returns the number of countries updated.
 */
export async function recalculateInflationPerTurn(db: Db, turn: number): Promise<number> {
  return (await runInflationRecalc(db, turn)).updated;
}

/**
 * Inflation step for every country.
 *
 * Turn: a budget stamped at :30 is first restored to its start-of-hour
 * inflation, then takes the full step; unstamped budgets compute as before.
 *
 * Half tick (stepFraction 0.5): applies the same model partway along the
 * turn's adjustment path, stores start values with the stamp, leaves savings
 * pressure alone, and writes via one bulkWrite without creating budgets.
 */
export async function runInflationRecalc(
  db: Db,
  turn: number,
  options: InflationRecalcOptions = {}
): Promise<InflationRecalcStats> {
  const fraction = options.stepFraction;
  const partial =
    typeof fraction === "number" && Number.isFinite(fraction) && fraction > 0 && fraction < 1;
  const [inputs, budgets] = await Promise.all([
    loadInflationInputs(db, turn, partial ? turn - 1 : turn),
    loadInflationBudgets(db),
  ]);
  const budgetIds = new Set(budgets.map((budget) => String(budget._id)));
  const missingBudget =
    !partial &&
    [...inputs.scopes.values()].some((countries) =>
      countries.some(
        (countryId) =>
          COUNTRY_CONFIGS[countryId] && !budgetIds.has(String(getNationalBudgetId(countryId)))
      )
    );
  const prepared = missingBudget
    ? undefined
    : await prepareInflationRecalc(db, turn, options, inputs, budgets);
  return withTurnValueSettlement(
    db,
    "inflation-recalculation",
    turn,
    async (db) => {
      const currentBudgets = await loadInflationBudgets(db);
      const { budgetOps, pressureOps, stats } =
        prepared && isDeepStrictEqual(currentBudgets, budgets)
          ? prepared
          : await prepareInflationRecalc(db, turn, options, inputs, currentBudgets);
      if (budgetOps.length > 0) {
        await (await getFederalBudgetCollection(db)).bulkWrite(budgetOps, { ordered: false });
      }
      if (pressureOps.length > 0) await centralBanksCollection(db).bulkWrite(pressureOps);
      return stats;
    },
    {
      sourceKey: `${partial ? `partial:${fraction}` : "full"}:${turn}`,
      expectedWorldId: String(
        inputs.gameStateDoc?.resetWorldId ?? inputs.gameStateDoc?.worldEpochId ?? "legacy"
      ),
    }
  );
}

async function loadInflationInputs(db: Db, turn: number, priceTurn: number) {
  const banksRead = centralBanksCollection(db)
    .find(
      {},
      {
        projection: {
          countryId: 1,
          monetaryAuthorityId: 1,
          nationalSavingsBalance: 1,
          policyInflationPressure: 1,
          chairInfamy: 1,
          forwardGuidance: 1,
          targetInflationOverride: 1,
        },
      }
    )
    .toArray();
  const scopesRead = banksRead.then(
    async (banks) =>
      new Map(
        await Promise.all(
          [...new Set(banks.map((bank) => bank.countryId as CountryId))]
            .filter((countryId) => COUNTRY_CONFIGS[countryId])
            .map(
              async (countryId) =>
                [countryId, (await getCentralBankScope(db, countryId)).memberCountries] as const
            )
        )
      )
  );
  const nationalIds = [
    ...new Set(
      Object.keys(COUNTRY_CONFIGS)
        .map((id) => getNationalDocId(id as CountryId))
        .filter((id): id is string => !!id)
    ),
  ];
  const references = Promise.all([
    getGameStateCollection(db).then((col) =>
      col.findOne(
        { _id: "current" },
        {
          projection: {
            preset: 1,
            currentYear: 1,
            resetWorldId: 1,
            worldEpochId: 1,
            euroMonetaryUnion: 1,
            eurozoneEnabled: 1,
            euroAdoptedCountries: 1,
          },
        }
      )
    ),
    loadCommodityPressureSnapshots(db, priceTurn),
    macroMetricsCollection(db)
      .find({ _id: { $in: nationalIds } }, { projection: { "economic.gdpGrowth.value": 1 } })
      .toArray(),
    banksRead,
    scopesRead,
  ] as const);
  const pressures = Promise.all([
    exchangeRatesCollection(db)
      .find({}, { projection: { countryId: 1, rateHistory: 1, monetaryRegime: 1 } })
      .toArray(),
    moneySupplySnapshotsCollection<Document>(db)
      .aggregate<{ _id: string; accountingVersion?: number; annualizedM2GrowthPct: number | null }>(
        [
          { $match: { turn: { $lt: turn } } },
          { $sort: { currencyCode: 1, turn: -1 } },
          {
            $group: {
              _id: "$currencyCode",
              annualizedM2GrowthPct: { $first: "$annualizedM2GrowthPct" },
              accountingVersion: { $first: "$accountingVersion" },
            },
          },
        ]
      )
      .toArray(),
    // Linearly tapered 24-turn savings flows. countryId reflects currency jurisdiction,
    // matching nationalSavingsBalance on centralBanks.
    savingsLedgerCollection<Document>(db)
      .aggregate<{
        _id: { countryId: string; type: string };
        total: number;
      }>(buildSavingsFlowPipeline(turn))
      .toArray(),
    loadTurnTariffInflationExposure(db, priceTurn),
  ]);
  const [
    [gameStateDoc, commodityPressureSnapshots, nationalRows, banks, scopes],
    [exchangeRateDocs, moneyRows, savingsFlowAgg, tariffExposureSnapshot],
  ] = await Promise.all([references, pressures]);
  const euroScope = resolveActiveEuroMonetaryScope(gameStateDoc);
  if (euroScope) {
    const anchor = euroScope.anchorCountryId;
    const merged = new Set<CountryId>(scopes.get(anchor) ?? [anchor]);
    for (const memberId of euroScope.memberCountries) {
      if (COUNTRY_CONFIGS[memberId]) merged.add(memberId);
    }
    scopes.set(anchor, [...merged]);
  }
  return {
    gameStateDoc,
    banks,
    scopes,
    exchangeRateDocs,
    moneyRows,
    savingsFlowAgg,
    tariffExposureSnapshot,
    commodityPressureSnapshots,
    nationalRows,
  };
}

async function loadInflationBudgets(db: Db) {
  const budgetCollection = await getFederalBudgetCollection(db);
  return budgetCollection
    .find(
      {},
      {
        projection: {
          countryId: 1,
          currencyCode: 1,
          gdp: 1,
          surplus: 1,
          "economicFactors.inflationRate": 1,
          "economicFactors.householdPriceIndex": 1,
          "economicFactors.expectedInflation": 1,
          "economicFactors.offTargetInflationStreak": 1,
          "economicFactors.wageGrowth": 1,
          minimumWageKaitzRatio: 1,
          lawLevers: 1,
          inflationAppliedTurn: 1,
          subhourStep: 1,
          "subhourBase.inflation": 1,
        },
      }
    )
    .toArray();
}
async function prepareInflationRecalc(
  db: Db,
  turn: number,
  options: InflationRecalcOptions,
  inputs: Awaited<ReturnType<typeof loadInflationInputs>>,
  allBudgets: FederalBudget[]
) {
  const fraction = options.stepFraction;
  const halfStep =
    typeof fraction === "number" && Number.isFinite(fraction) && fraction > 0 && fraction < 1;
  const stepFraction = halfStep ? fraction : undefined;
  const halfFraction = stepFraction ?? 1;
  // Only the half tick passes a fraction; the turn calls with the same
  // arguments as before.
  const stepArgs: [] | [number] = stepFraction === undefined ? [] : [stepFraction];
  const stats: InflationRecalcStats = { updated: 0, alreadyStepped: 0, rewound: 0 };
  const budgetOps: AnyBulkWriteOperation<FederalBudget>[] = [];
  const now = new Date();

  /**
   * Step one budget and persist it. `compute` returns the new annual rate from
   * the budget it is handed (the start-of-hour budget at the turn).
   */
  const settle = async (
    budget: FederalBudget,
    compute: (start: FederalBudget) => Promise<number>,
    expectationMeta?: {
      countryId: CountryId;
      chairInfamy?: number;
      forwardGuidance?: CentralBank["forwardGuidance"];
      targetInflationOverride?: number | null;
      unionExpectedInflation?: number;
    }
  ): Promise<boolean> => {
    if (budget.inflationAppliedTurn != null && budget.inflationAppliedTurn >= turn) {
      stats.alreadyStepped++;
      return false;
    }
    const stamped = activeSubhourBase(budget.subhourStep, budget.subhourBase?.inflation, turn);
    if (halfStep) {
      // Already half-stepped this hour (a retried tick): never apply it twice.
      if (stamped) {
        stats.alreadyStepped++;
        return false;
      }
      const startInflation = budget.economicFactors?.inflationRate;
      if (typeof startInflation !== "number" || !Number.isFinite(startInflation)) return false;
      const rawIndex = budget.economicFactors?.householdPriceIndex;
      // advanceHouseholdPriceIndex reads a missing or broken index as the
      // baseline, so storing the baseline restores the same start.
      const startIndex =
        typeof rawIndex === "number" && Number.isFinite(rawIndex) && rawIndex > 0
          ? rawIndex
          : HOUSEHOLD_PRICE_INDEX_BASELINE;
      const newInflation = await compute(budget);
      const householdPriceIndex = advanceHouseholdPriceIndex(
        startIndex,
        newInflation,
        halfFraction
      );
      const base: SubhourInflationBase = {
        turn,
        inflationRate: { base: startInflation, written: newInflation },
        householdPriceIndex: { base: startIndex, written: householdPriceIndex },
      };
      budgetOps.push({
        updateOne: {
          filter: { _id: budget._id },
          update: {
            $set: {
              "economicFactors.inflationRate": newInflation,
              "economicFactors.householdPriceIndex": householdPriceIndex,
              "economicFactors.lastUpdated": now,
              subhourStep: subhourStepStamp(turn, halfFraction),
              "subhourBase.inflation": base,
            },
          },
        },
      });
      return true;
    }

    const start: FederalBudget = stamped
      ? {
          ...budget,
          economicFactors: {
            ...budget.economicFactors,
            inflationRate: restoreAdditive(
              budget.economicFactors?.inflationRate,
              stamped.inflationRate
            ),
            householdPriceIndex: restoreMultiplicative(
              budget.economicFactors?.householdPriceIndex,
              stamped.householdPriceIndex
            ),
          },
        }
      : budget;
    const newInflation = await compute(start);
    // Household prices trail the newly settled CPI, but never feed back
    // into its calculation. This gives inflation a visible purchasing-
    // power consequence without turning it into a nominal unit rescaler.
    const householdPriceIndex = advanceHouseholdPriceIndex(
      start.economicFactors?.householdPriceIndex,
      newInflation
    );
    const countryId = (expectationMeta?.countryId ?? budget.countryId) as CountryId | undefined;
    const eraTarget = countryId
      ? (getEraMonetaryBaseline(countryId, inputs.gameStateDoc?.currentYear)?.targetInflation ??
        MONETARY_BASELINES[countryId]?.targetInflation ??
        2.0)
      : 2.0;
    const effectiveTarget = resolveEffectiveInflationTarget(
      eraTarget,
      expectationMeta?.targetInflationOverride
    );
    const prevExpected =
      typeof start.economicFactors?.expectedInflation === "number" &&
      Number.isFinite(start.economicFactors.expectedInflation)
        ? start.economicFactors.expectedInflation
        : typeof start.economicFactors?.inflationRate === "number" &&
            Number.isFinite(start.economicFactors.inflationRate)
          ? start.economicFactors.inflationRate
          : effectiveTarget;
    const prevStreak =
      typeof start.economicFactors?.offTargetInflationStreak === "number" &&
      Number.isFinite(start.economicFactors.offTargetInflationStreak)
        ? start.economicFactors.offTargetInflationStreak
        : 0;
    const nextExpectations = stepInflationExpectations({
      prevExpectedInflation: prevExpected,
      prevOffTargetStreak: prevStreak,
      realizedInflation: newInflation,
      targetInflation: effectiveTarget,
      chairInfamy: expectationMeta?.chairInfamy ?? 0,
      forwardGuidance: expectationMeta?.forwardGuidance ?? "neutral",
      ...(expectationMeta?.unionExpectedInflation !== undefined
        ? { unionExpectedInflation: expectationMeta.unionExpectedInflation }
        : {}),
    });
    const set = {
      inflationAppliedTurn: turn,
      "economicFactors.inflationRate": newInflation,
      "economicFactors.expectedInflation": nextExpectations.expectedInflation,
      "economicFactors.offTargetInflationStreak": nextExpectations.offTargetInflationStreak,
      "economicFactors.householdPriceIndex": householdPriceIndex,
      "economicFactors.lastUpdated": new Date(),
    };
    budgetOps.push({
      updateOne: {
        filter: { _id: budget._id },
        update: stamped ? { $set: set, $unset: { "subhourBase.inflation": "" } } : { $set: set },
      },
    });
    if (stamped) stats.rewound++;
    return true;
  };

  const { banks } = inputs;
  const budgetById = new Map(allBudgets.map((budget) => [String(budget._id), budget]));
  const settledBudgets = new Set<string>();

  const {
    gameStateDoc,
    scopes,
    exchangeRateDocs,
    moneyRows,
    savingsFlowAgg,
    tariffExposureSnapshot,
    commodityPressureSnapshots,
    nationalRows,
  } = inputs;
  const preset = gameStateDoc?.preset ?? DEFAULT_SEED_PRESET;

  // `annualizedM2GrowthPct` is null until the lookback window reaches a
  // game-quarter (see MIN_MONEY_GROWTH_BASE_TURNS) - annualizing a stock jump
  // over one or two turns raises the ratio to the 24th power. The consumer
  // below reads this through `finiteOr(..., gdpGrowth)`, which already treats a
  // non-number as "no signal" and falls back, so a null degrades to a zero
  // monetary impulse rather than asserting the money supply is frozen.
  const moneyGrowthByCurrency = new Map<string, number | null>();
  for (const row of moneyRows) {
    moneyGrowthByCurrency.set(row._id, currentMoneyGrowth(row));
  }
  const exchangeRateByCountry = new Map(exchangeRateDocs.map((r) => [r.countryId, r]));

  // Build per-country savings flow map: { deposits, withdrawals } in local currency
  const savingsFlowByCountry = new Map<string, { deposits: number; withdrawals: number }>();
  for (const row of savingsFlowAgg) {
    const { countryId, type } = row._id;
    if (!savingsFlowByCountry.has(countryId)) {
      savingsFlowByCountry.set(countryId, { deposits: 0, withdrawals: 0 });
    }
    const entry = savingsFlowByCountry.get(countryId)!;
    if (type === "deposit") entry.deposits += row.total;
    else if (type === "withdraw") entry.withdrawals += row.total;
  }

  // `?? fallback` / `!= null` checks do NOT reject NaN (typeof NaN === "number");
  // any NaN in a persisted price or rate would poison inflation and recurse every
  // turn. Guard all derived pressure signals with a finite-only filter.
  const finiteOr = (v: unknown, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) ? v : fallback;

  const nationalById = new Map(nationalRows.map((row) => [String(row._id), row]));
  const pressureOps: AnyBulkWriteOperation<CentralBank>[] = [];

  // Countries covered by a central bank, collected as we go so the unbanked
  // pass below knows who it still has to recompute.
  const bankedCountries = new Set<string>();
  const euroScope = resolveActiveEuroMonetaryScope(gameStateDoc);
  const euroMemberSet = new Set<CountryId>(euroScope?.memberCountries ?? []);
  const union = euroScope?.union;
  const bankById = new Map(banks.map((b) => [String(b._id), b]));
  // Banks are independent (disjoint member sets, per-country budget writes),
  // and so are the members within a bank - fan both levels out instead of the
  // old strictly serial walk.
  await Promise.all(
    banks.map(async (bank) => {
      const bankId = String(bank._id);
      const bankCountryId = bank.countryId as CountryId;
      if (!COUNTRY_CONFIGS[bankCountryId]) return;
      // Delegated national banks inside a monetary union are settled under their
      // shared monetary authority bank (e.g. ECB) so all members receive unified
      // policy pressure, credibility, forward guidance, and union CPI anchors.
      if (
        bank.monetaryAuthorityId &&
        bank.monetaryAuthorityId !== bankId &&
        bankById.has(bank.monetaryAuthorityId)
      ) {
        return;
      }
      if (
        euroScope &&
        bankId !== euroScope.authorityId &&
        euroMemberSet.has(bankCountryId) &&
        bankById.has(euroScope.authorityId)
      ) {
        return;
      }

      // A shared bank (e.g. the ECB - one doc for all eurozone members, with
      // `countryId` set to the anchor member) must recalculate EVERY member
      // country's inflation, not just the one recorded on the doc. Otherwise the
      // other members' inflation and wage growth freeze forever and crisis $inc
      // shocks never decay (IE froze at 15.34% while DE tracked normally).
      const scopeMembers = new Set<CountryId>(scopes.get(bankCountryId) ?? [bankCountryId]);
      for (const other of banks) {
        const otherCountry = other.countryId as CountryId;
        if (other.monetaryAuthorityId === bankId && COUNTRY_CONFIGS[otherCountry]) {
          scopeMembers.add(otherCountry);
        }
      }
      const memberCountries = [...scopeMembers];

      const unionAnchor: MonetaryUnionInflationAnchor | undefined =
        memberCountries.length > 1
          ? computeMonetaryUnionInflationAnchor(
              memberCountries.flatMap((memberId) => {
                const memberBudget = budgetById.get(String(getNationalBudgetId(memberId)));
                if (!memberBudget) return [];
                const stamped = activeSubhourBase(
                  memberBudget.subhourStep,
                  memberBudget.subhourBase?.inflation,
                  turn
                );
                const inflationRate =
                  !halfStep && stamped
                    ? restoreAdditive(
                        memberBudget.economicFactors?.inflationRate,
                        stamped.inflationRate
                      )
                    : memberBudget.economicFactors?.inflationRate;
                if (typeof inflationRate !== "number" || !Number.isFinite(inflationRate)) {
                  return [];
                }
                const hpi =
                  !halfStep && stamped
                    ? restoreMultiplicative(
                        memberBudget.economicFactors?.householdPriceIndex,
                        stamped.householdPriceIndex
                      )
                    : memberBudget.economicFactors?.householdPriceIndex;
                const sameAsUnionCurrency =
                  !memberBudget.currencyCode ||
                  !euroScope ||
                  memberBudget.currencyCode === euroScope.anchorCurrency;
                return [
                  {
                    gdpLocal: memberBudget.gdp ?? 0,
                    householdPriceIndex: hpi,
                    ledgerUnitsPerAnchorUnit: sameAsUnionCurrency
                      ? 1
                      : union?.members[memberId]?.ledgerUnitsPerAnchorUnit,
                    inflationRate,
                    expectedInflation: memberBudget.economicFactors?.expectedInflation,
                  },
                ];
              })
            )
          : undefined;

      // Savings flow pressure is a property of the bank's currency jurisdiction:
      // ledger entries carry the currency's anchor countryId (= bank.countryId for
      // every real bank) and the balance lives on the bank doc, so all members of
      // a shared bank see the same pressure.
      const flow = savingsFlowByCountry.get(bankCountryId);
      const totalBalance = bank.nationalSavingsBalance ?? 0;
      const deposits = flow?.deposits ?? 0;
      const withdrawals = flow?.withdrawals ?? 0;
      const savingsPressureRaw = savingsFlowPressureRatio(
        withdrawals - deposits,
        deposits + withdrawals,
        totalBalance
      );
      const savingsPressure = finiteOr(savingsPressureRaw, 0);

      let membersUpdated = 0;

      for (const member of memberCountries) bankedCountries.add(String(member));
      await Promise.all(
        memberCountries.map(async (countryId) => {
          const config = COUNTRY_CONFIGS[countryId];
          if (!config) return;

          // Commodity cost-push: the MEDIAN annualized CHANGE in this country's
          // national prices. 0.0 until a lookback window exists.
          //
          // Uses a rate of change, not a price level against a frozen seed basePrice.
          // A level term becomes a large, permanently growing constant that no policy
          // can answer, because a high price level is not inflation. A rate of change
          // decays to zero when prices settle, so CPI can reach target again.
          //
          // Median, not mean: a few commodities in acute scarcity would otherwise drag
          // the basket and rebuild a spurious permanent term.
          const commodityPressureRaw = commodityPressureForCountry(
            commodityPressureSnapshots,
            countryId
          );
          const commodityPressure = finiteOr(commodityPressureRaw, 0);

          // Forex depreciation cost-push: annualized FX movement across the recent
          // finite pass-through window. A currency held at a new rate produces no
          // further pressure after the old endpoint leaves the window. The initial
          // seeded rate is a baseline, not an inflation signal. Uses prior settled
          // snapshots because forexTurn runs after inflationRecalc.
          // Members without their own doc (eurozone: only the EUR anchor DE carries
          // one) inherit the currency anchor's rate so they feel the same FX signal.
          const inEuroUnion = euroMemberSet.has(countryId);
          const currencyCode = inEuroUnion
            ? euroScope!.anchorCurrency
            : COUNTRY_CURRENCY_MAP[countryId];
          const currencyAnchorId = inEuroUnion
            ? euroScope!.anchorCountryId
            : currencyCode
              ? getCountryIdForCurrency(currencyCode)
              : countryId;
          const fxDoc =
            exchangeRateByCountry.get(countryId) ?? exchangeRateByCountry.get(currencyAnchorId);
          const forexPressure = calculateFxInflationPressure(fxDoc?.rateHistory ?? [], turn);

          const budgetId = String(getNationalBudgetId(countryId));
          const budget =
            budgetById.get(budgetId) ??
            (halfStep ? null : await ensureFederalBudget(db, countryId, preset));
          if (!budget || settledBudgets.has(String(budget._id))) return;
          settledBudgets.add(String(budget._id));

          const nationalDocId = getNationalDocId(countryId);
          const nationalMetrics = nationalDocId ? nationalById.get(nationalDocId) : undefined;
          const gdpGrowth = finiteOr(nationalMetrics?.economic?.gdpGrowth?.value, 2.0);
          const policyStancePressure = finiteOr(bank.policyInflationPressure, 0);
          const moneySupplyGrowthPct = finiteOr(moneyGrowthByCurrency.get(currencyCode), gdpGrowth);

          // Bretton Woods exit (issue #7): post-float money growth is no longer
          // disciplined by convertibility. The regime is this turn's stored
          // value - brettonWoodsTurn runs after this phase, so a same-turn
          // suspension prices through starting next turn. Absent/pegged keeps
          // the pegged default, so flag-off worlds compute byte-identically.
          // Members without their own doc inherit the anchor's regime with the
          // rate above.
          const bwMoneyGrowthCoeff = moneyGrowthCoefficient(
            resolveMonetaryRegime(fxDoc?.monetaryRegime),
            PEGGED_MONEY_GROWTH_COEFF
          );

          const shortagePressure = commodityShortagePressureForCountry(
            commodityPressureSnapshots,
            countryId
          );
          const tariffRate = measuredTariffInflationRate(
            countryTurnTariffInflationExposure(tariffExposureSnapshot, countryId)
          );
          const stepped = await settle(
            budget,
            (start) =>
              unionAnchor
                ? calculateCountryInflation(
                    db,
                    countryId,
                    start,
                    commodityPressure,
                    forexPressure,
                    savingsPressure,
                    policyStancePressure,
                    moneySupplyGrowthPct,
                    bwMoneyGrowthCoeff,
                    tariffRate,
                    stepFraction,
                    shortagePressure > 0 ? shortagePressure : undefined,
                    unionAnchor
                  )
                : shortagePressure > 0
                  ? calculateCountryInflation(
                      db,
                      countryId,
                      start,
                      commodityPressure,
                      forexPressure,
                      savingsPressure,
                      policyStancePressure,
                      moneySupplyGrowthPct,
                      bwMoneyGrowthCoeff,
                      tariffRate,
                      stepFraction,
                      shortagePressure
                    )
                  : calculateCountryInflation(
                      db,
                      countryId,
                      start,
                      commodityPressure,
                      forexPressure,
                      savingsPressure,
                      policyStancePressure,
                      moneySupplyGrowthPct,
                      bwMoneyGrowthCoeff,
                      tariffRate,
                      ...stepArgs
                    ),
            {
              countryId,
              chairInfamy: bank.chairInfamy,
              forwardGuidance: bank.forwardGuidance,
              targetInflationOverride: bank.targetInflationOverride,
              unionExpectedInflation: unionAnchor?.unionExpectedInflation,
            }
          );
          if (!stepped) return;

          membersUpdated++;
          stats.updated++;
        })
      );

      if (membersUpdated > 0 && !halfStep) {
        // Persist current pressure so interestRateSnapshot can chart it without
        // re-aggregating. Stored as a percentage (×100) to match the chart's %
        // y-axis convention. Keyed by the bank doc's _id - the previous
        // `{ _id: countryId }` write was a silent no-op for shared banks whose
        // _id ("ECB") differs from their countryId.
        pressureOps.push({
          updateOne: {
            filter: { _id: bank._id },
            update: { $set: { currentSavingsPressure: savingsPressure * 100 } },
          },
        });
      }
    })
  );

  // Countries with NO central bank still need their inflation recomputed
  // every turn: crisisTurn `$inc`s inflation assuming the per-turn recalc will
  // blend it through inertia, and without this loop those shocks accumulate
  // unbounded. These countries have no monetary policy, so they take the plain
  // recompute: administered target for planned economies, else the ordinary
  // market model.
  const unbanked = allBudgets.filter(
    (budget) =>
      !bankedCountries.has(String(budget.countryId)) && !settledBudgets.has(String(budget._id))
  );
  await Promise.all(
    unbanked.map(async (budget) => {
      const countryId = budget.countryId as CountryId | undefined;
      if (!countryId || !COUNTRY_CONFIGS[countryId]) return;
      const tariffRate = measuredTariffInflationRate(
        countryTurnTariffInflationExposure(tariffExposureSnapshot, countryId)
      );
      const stepped = await settle(budget, (start) =>
        calculateCountryInflation(
          db,
          countryId,
          start,
          0,
          0,
          0,
          0,
          undefined,
          undefined,
          tariffRate,
          ...stepArgs
        )
      );
      if (!stepped) return;
      stats.updated++;
    })
  );

  return { budgetOps, pressureOps, stats };
}
