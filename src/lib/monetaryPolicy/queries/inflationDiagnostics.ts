/**
 * Inflation diagnostics: which driver is pushing a country's inflation.
 * loadInflationDiagnostics recomputes each country's inflation from live inputs
 * and returns the stored rate beside the fresh one with a per-driver breakdown
 * (unemployment, GDP gap, monetary, fiscal, tariff, wage, commodity, forex,
 * savings, housing). Read only.
 */
/**
 * Per-country inflation diagnostics for the admin panel.
 *
 * Replays the same input collection as `inflationRecalc.ts` and exposes both
 * the stored `economicFactors.inflationRate` and the live recomputed value +
 * full breakdown. Lets an admin see exactly which channel is dominating when
 * inflation hits the floor (or the ceiling).
 *
 * No DB writes; safe to call from any read path.
 */

import type { Db, Document } from "mongodb";
import { COUNTRY_ORDER, COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { COUNTRY_CURRENCY_MAP, getCountryIdForCurrency } from "@/lib/constants/currencies";
import { getEraTrendGdpGrowth } from "@/lib/constants/monetaryEra";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { getBankId } from "@/lib/centralBank/helpers";
import {
  calculateInflationWithBreakdown,
  computeHousingCostPressure,
  computeEffectivePrimeRate,
  getCostOfLivingNeutralIndex,
  getInflationTarget,
  getNeutralPrimeRate,
  MIN_INFLATION,
  MAX_INFLATION,
  PEGGED_MONEY_GROWTH_COEFF,
  type InflationBreakdown,
} from "@/lib/budget/inflation";
import { savingsFlowPressureRatio } from "@/lib/budget/savingsFlowPressure";
import { calculateFxInflationPressure } from "@/lib/turn/rules/fxInflationPressure";
import {
  commodityPressureForCountry,
  commodityShortagePressureForCountry,
  loadCommodityPressureSnapshots,
} from "@/lib/turn/commodityInflationPressure";
import {
  countryTurnTariffInflationExposure,
  loadTurnTariffInflationExposure,
} from "@/lib/tariffs/tariffInflationExposure";
import { nationalOutputGap } from "@/lib/metricEngine/outputTrend";
import { moneyGrowthCoefficient, resolveMonetaryRegime } from "@/lib/monetary/brettonWoods";
import { transmissionMultiplier } from "@/lib/centralBank/credibility";
import {
  computeToolkitPolicyPressurePp,
  resolveEffectiveInflationTarget,
} from "@/lib/centralBank/rules/policyTarget";
import { defaultReserveRequirement } from "@/lib/banking/rules/reserves";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import { isMoneySupplyEnabledFromConfig } from "@/lib/moneySupply/featureFlag";
import { currentMoneyGrowth } from "@/lib/moneySupply/rules/growthSignal";
import type { CentralBank, TurnSnapshot } from "@/lib/db/types/centralBank";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { savingsLedgerCollection } from "@/lib/db/repositories/savingsLedger";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { moneySupplySnapshotsCollection } from "@/lib/db/repositories/moneySupplySnapshots";
import { statesCollection } from "@/lib/db/repositories/states";

const SAVINGS_FLOW_WINDOW_TURNS = 12;

export interface InflationDiagnosticInputs {
  unemployment: number;
  gdpGrowth: number;
  primeRate: number;
  neutralPrimeRate: number;
  targetInflation: number;
  effectiveRate: number;
  primeRateHistoryLength: number;
  surplusToGdp: number;
  tariffRate: number;
  tariffExposureAvailable: boolean;
  tariffExposureMode: "active_delivered" | "shadow_simulated" | "unavailable";
  tariffExposureImportShare: number;
  tariffExposureCoveredCommodities: string[];
  tariffHouseholdAbsorptionValue: number;
  tariffHouseholdDeliveredDuty: number;
  tariffProductionInputAbsorptionValue: number;
  tariffProductionInputDeliveredDuty: number;
  wageGrowth: number;
  commodityPressure: number;
  forexPressure: number;
  savingsPressure: number;
  policyStancePressure: number;
  previousInflation: number;
  nationalCostOfLiving: number;
  nationalCostOfLivingBaseline: number;
  housingCostPressure: number;
  moneySupplyGrowthPct: number;
  moneyGrowthCoeff: number;
  centralBankScrutiny: number;
  outputGap: number | null;
  outputGapWeight: number | null;
  fxRate: number | null;
  fxBaseRate: number | null;
}

export interface InflationDiagnosticRow {
  countryId: CountryId;
  countryName: string;
  storedRate: number | null;
  computedRate: number;
  /** True when stored rate sits at the MIN_INFLATION (-2) or MAX_INFLATION (15) floor/ceiling. */
  storedHitsFloor: boolean;
  storedHitsCeiling: boolean;
  /** True when computed rate sits at the floor/ceiling — driver of stuck behavior. */
  computedHitsFloor: boolean;
  computedHitsCeiling: boolean;
  inputs: InflationDiagnosticInputs;
  breakdown: InflationBreakdown;
  recentInflationHistory: TurnSnapshot[];
}

export interface InflationDiagnosticsPayload {
  currentTurn: number;
  /** Hard floor / ceiling currently configured in the inflation formula. */
  minInflation: number;
  maxInflation: number;
  rows: InflationDiagnosticRow[];
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function nearlyEqual(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-6;
}

export async function loadInflationDiagnostics(
  db: Db,
  currentTurn: number
): Promise<InflationDiagnosticsPayload> {
  const budgetIds = COUNTRY_ORDER.filter((id) => Boolean(COUNTRY_CONFIGS[id])).map((id) =>
    getNationalBudgetId(id)
  );
  const nationalIds = COUNTRY_ORDER.map((id) => getNationalDocId(id)).filter((id): id is string =>
    Boolean(id)
  );

  const [
    banks,
    exchangeRates,
    commoditySnapshots,
    savingsFlowAgg,
    gameState,
    gameConfig,
    tariffExposureSnapshot,
    budgets,
    nationalMetricDocs,
    stateDocs,
    moneyRows,
  ] = await Promise.all([
    centralBanksCollection(db).find({}).toArray(),
    exchangeRatesCollection(db).find({}).toArray(),
    loadCommodityPressureSnapshots(db, currentTurn),
    savingsLedgerCollection(db)
      .aggregate<{ _id: { countryId: string; type: string }; total: number }>([
        {
          $match: {
            type: { $in: ["deposit", "withdraw"] },
            turn: { $gte: currentTurn - SAVINGS_FLOW_WINDOW_TURNS },
          },
        },
        {
          $group: {
            _id: { countryId: "$countryId", type: "$type" },
            total: { $sum: "$amount" },
          },
        },
      ])
      .toArray(),
    gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { currentYear: 1, startingYear: 1, currentTurn: 1, preset: 1 } }
    ),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      {
        projection: {
          moneySupplyEnabled: 1,
          inflationRegimeV2Enabled: 1,
          consumerInflationExpectationsEnabled: 1,
        },
      }
    ),
    loadTurnTariffInflationExposure(db, currentTurn),
    federalBudgetCollection(db)
      .find({ _id: { $in: budgetIds as Array<"federal"> } })
      .toArray(),
    nationalIds.length > 0
      ? macroMetricsCollection(db)
          .find({ _id: { $in: nationalIds } })
          .toArray()
      : Promise.resolve([]),
    statesCollection(db)
      .find(
        {},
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
      .toArray(),
    moneySupplySnapshotsCollection<Document>(db)
      .aggregate<{ _id: string; accountingVersion?: number; annualizedM2GrowthPct: number | null }>(
        [
          { $match: { turn: { $lt: currentTurn } } },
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
  ]);

  const exchangeRateByCountry = new Map(exchangeRates.map((r) => [r.countryId as CountryId, r]));
  const bankByCountry = new Map<CountryId, CentralBank>();
  for (const bank of banks) {
    if (bank.countryId) bankByCountry.set(bank.countryId as CountryId, bank);
  }
  const budgetById = new Map(budgets.map((b) => [String(b._id), b]));
  const nationalMetricsById = new Map(nationalMetricDocs.map((doc) => [String(doc._id), doc]));
  const statesByCountry = new Map<string, typeof stateDocs>();
  for (const state of stateDocs) {
    const key = String(state.countryId);
    const list = statesByCountry.get(key);
    if (list) list.push(state);
    else statesByCountry.set(key, [state]);
  }
  const moneyGrowthByCurrency = new Map<string, number | null>();
  for (const row of moneyRows) {
    moneyGrowthByCurrency.set(row._id, currentMoneyGrowth(row));
  }
  const moneySupplyEnabled = isMoneySupplyEnabledFromConfig(gameConfig);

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

  const rows: InflationDiagnosticRow[] = [];

  for (const countryId of COUNTRY_ORDER) {
    const config = COUNTRY_CONFIGS[countryId];
    if (!config) continue;

    const bankId = getBankId(countryId);
    const bank = bankByCountry.get(countryId) ?? banks.find((b) => b._id === bankId);
    if (!bank) continue;

    const budgetId = String(getNationalBudgetId(countryId));
    const budget = budgetById.get(budgetId) ?? null;

    const nationalDocId = getNationalDocId(countryId);
    const nationalMetrics = nationalDocId ? (nationalMetricsById.get(nationalDocId) ?? null) : null;

    const unemployment = finiteOr(nationalMetrics?.economic?.unemploymentRate?.value, 5.0);
    const gdpGrowth = finiteOr(
      nationalMetrics?.economic?.gdpGrowth?.value,
      getEraTrendGdpGrowth(countryId, gameState?.currentYear) ?? 2.5
    );
    const targetInflation = resolveEffectiveInflationTarget(
      getInflationTarget(countryId, gameState?.currentYear),
      bank.targetInflationOverride
    );
    const neutralPrimeRate = getNeutralPrimeRate(countryId, gameState?.currentYear);
    const primeRate = finiteOr(bank.primeRate, neutralPrimeRate);
    const primeRateHistory = (bank.interestRateHistory ?? [])
      .map((s) => s.rate)
      .filter((r): r is number => typeof r === "number" && Number.isFinite(r));
    const effectiveRate = computeEffectivePrimeRate(primeRate, primeRateHistory);

    const gdp = budget?.gdp || 27_000_000_000_000;
    const surplusToGdp = finiteOr(budget?.surplus, 0) / gdp;
    const wageGrowth = finiteOr(budget?.economicFactors?.wageGrowth, 3.0);

    const tariffExposure = countryTurnTariffInflationExposure(tariffExposureSnapshot, countryId);
    const tariffRate = tariffExposure.tariffRate;

    // Same signal the turn uses: the median annualized national price change,
    // not the price level against the frozen seed base.
    const commodityPressure = commodityPressureForCountry(commoditySnapshots, countryId);
    const shortagePressure = commodityShortagePressureForCountry(commoditySnapshots, countryId);

    // Members of a shared currency without their own FX doc inherit the
    // currency anchor's rate (SCO/WAL → GBP under UK) — mirrors inflationRecalc.
    const currencyCode = COUNTRY_CURRENCY_MAP[countryId];
    const currencyAnchorId = currencyCode ? getCountryIdForCurrency(currencyCode) : countryId;
    const fxDoc =
      exchangeRateByCountry.get(countryId) ?? exchangeRateByCountry.get(currencyAnchorId);
    const fxRateRaw = fxDoc?.rateHistory?.at(-1)?.rate ?? fxDoc?.rate ?? null;
    const fxRate = typeof fxRateRaw === "number" && Number.isFinite(fxRateRaw) ? fxRateRaw : null;
    const fxBaseRate =
      typeof fxDoc?.baseRate === "number" && Number.isFinite(fxDoc.baseRate)
        ? fxDoc.baseRate
        : null;
    const forexPressure = calculateFxInflationPressure(fxDoc?.rateHistory ?? [], currentTurn);

    // Savings flows are keyed by currency jurisdiction (= the bank's own
    // countryId), matching nationalSavingsBalance on the bank doc — mirrors
    // inflationRecalc, so shared-bank members see the shared pressure.
    const flow = savingsFlowByCountry.get((bank.countryId as CountryId) ?? countryId);
    const totalSavingsBalance = bank.nationalSavingsBalance ?? 0;
    const deposits = flow?.deposits ?? 0;
    const withdrawals = flow?.withdrawals ?? 0;
    const savingsPressure = savingsFlowPressureRatio(
      withdrawals - deposits,
      deposits + withdrawals,
      totalSavingsBalance
    );

    const previousInflation = finiteOr(budget?.economicFactors?.inflationRate, targetInflation);
    const nationalCostOfLiving = finiteOr(nationalMetrics?.economic?.costOfLiving?.value, 100);
    const nationalCostOfLivingBaseline = getCostOfLivingNeutralIndex(
      typeof gameState?.startingYear === "number" ? gameState.startingYear : undefined
    );
    const housingCostPressure = computeHousingCostPressure(
      nationalCostOfLiving,
      nationalCostOfLivingBaseline
    );
    const centralBankScrutiny = finiteOr(bank.chairInfamy, 0);
    const policyStancePressure = computeToolkitPolicyPressurePp({
      basePolicyStancePressure: finiteOr(bank.policyInflationPressure, 0),
      bankReserveRequirement: bank.bankReserveRequirement,
      baselineReserveRequirement: defaultReserveRequirement(getEraUnitScale(gameState?.preset)),
      iorbRate: bank.iorbRate,
      overnightRepoBalance: bank.overnightRepoBalance,
      externalBroadMoney: bank.externalBroadMoney,
      primeRate,
      forwardGuidance: bank.forwardGuidance,
      credibilityMultiplier: transmissionMultiplier(centralBankScrutiny),
    });
    const moneySupplyGrowthPct = moneySupplyEnabled
      ? finiteOr(moneyGrowthByCurrency.get(currencyCode), gdpGrowth)
      : gdpGrowth;
    const moneyGrowthCoeff = moneyGrowthCoefficient(
      resolveMonetaryRegime(fxDoc?.monetaryRegime),
      PEGGED_MONEY_GROWTH_COEFF
    );
    const measuredGap = nationalOutputGap(
      statesByCountry.get(countryId) ?? [],
      gameState?.currentTurn ?? currentTurn
    );

    const { rate: computedRate, breakdown } = calculateInflationWithBreakdown({
      targetInflation,
      neutralPrimeRate,
      unemployment,
      gdpGrowth,
      primeRate,
      primeRateHistory,
      surplusToGdp,
      tariffRate,
      wageGrowth,
      commodityPressure,
      shortagePressure,
      regimeV2Enabled: gameConfig?.inflationRegimeV2Enabled === true,
      consumerExpectationsEnabled: gameConfig?.consumerInflationExpectationsEnabled === true,
      expectedInflation: finiteOr(budget?.economicFactors?.expectedInflation, previousInflation),
      offTargetInflationStreak: finiteOr(budget?.economicFactors?.offTargetInflationStreak, 0),
      forexPressure,
      savingsPressure,
      policyStancePressure,
      moneySupplyGrowthPct,
      moneyGrowthCoeff,
      centralBankScrutiny,
      housingCostPressure,
      previousInflation,
      ...(measuredGap ? { outputGap: measuredGap.gap, outputGapWeight: measuredGap.weight } : {}),
    });

    const storedRate =
      typeof budget?.economicFactors?.inflationRate === "number" &&
      Number.isFinite(budget.economicFactors.inflationRate)
        ? budget.economicFactors.inflationRate
        : null;

    rows.push({
      countryId,
      countryName: config.name,
      storedRate,
      computedRate,
      storedHitsFloor: storedRate != null && nearlyEqual(storedRate, MIN_INFLATION),
      storedHitsCeiling: storedRate != null && nearlyEqual(storedRate, MAX_INFLATION),
      computedHitsFloor: nearlyEqual(computedRate, MIN_INFLATION),
      computedHitsCeiling: nearlyEqual(computedRate, MAX_INFLATION),
      inputs: {
        unemployment,
        gdpGrowth,
        primeRate,
        neutralPrimeRate,
        targetInflation,
        effectiveRate,
        primeRateHistoryLength: primeRateHistory.length,
        surplusToGdp,
        tariffRate,
        tariffExposureAvailable: tariffExposure.available,
        tariffExposureMode: tariffExposure.mode,
        tariffExposureImportShare: tariffExposure.importShare,
        tariffExposureCoveredCommodities: tariffExposure.coveredCommodities,
        tariffHouseholdAbsorptionValue: tariffExposure.householdAbsorptionValue,
        tariffHouseholdDeliveredDuty: tariffExposure.householdDeliveredTariffPaid,
        tariffProductionInputAbsorptionValue: tariffExposure.productionInputAbsorptionValue,
        tariffProductionInputDeliveredDuty: tariffExposure.productionInputDeliveredTariffPaid,
        wageGrowth,
        commodityPressure,
        forexPressure,
        savingsPressure,
        policyStancePressure,
        previousInflation,
        nationalCostOfLiving,
        nationalCostOfLivingBaseline,
        housingCostPressure,
        moneySupplyGrowthPct,
        moneyGrowthCoeff,
        centralBankScrutiny,
        outputGap: measuredGap?.gap ?? null,
        outputGapWeight: measuredGap?.weight ?? null,
        fxRate,
        fxBaseRate,
      },
      breakdown,
      recentInflationHistory: (bank.inflationHistory ?? []).slice(-24),
    });
  }

  return {
    currentTurn,
    minInflation: MIN_INFLATION,
    maxInflation: MAX_INFLATION,
    rows,
  };
}
