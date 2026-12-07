import type { Db } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { FISCAL_SCALE_STAGE } from "@/lib/budget/rules/fiscalScale";
import { householdSpendingPowerOn } from "@/lib/market/producerMarket/householdSpendingPowerRules";
import {
  demandScaleRampActive,
  demandScaleRampMeasureOn,
  type DemandScaleRampCountryState,
} from "@/lib/market/producerMarket/rules/demandScaleRamp";
import type { WideEconomyBaseline } from "@/lib/market/producerMarket/wideEconomyRules";
import { producerHouseholdSourceCollection } from "@/lib/db/repositories/producerHouseholdSource";
import { producerWideEconomyBaselineCollection } from "@/lib/db/repositories/producerWideEconomyBaseline";
import { loadLiveHouseholdWalletCashAnchorByCountry } from "./demandScaleRampTurn";
import { loadConsumerEconomyPoolsAndBanks } from "./consumerEconomyTurnHelpers";
import { readProducerOpeningTurn } from "./fundedProducerOpening";
import { loadTreasuryFundingBudgets } from "./fundedTreasuryBudgets";
import { prefetchPublicTransitReads } from "./publicTransitDemand";
import type { ProducerPhysicalEnv } from "./producerPhysicalPreparation";
import type { CorporationLookups } from "./types";

export function fundedProducerReadBasis({
  exchangeRatesByCurrency: rates,
  federalBudgets,
}: Pick<CorporationLookups, "exchangeRatesByCurrency" | "federalBudgets">) {
  const countryCurrency = new Map<string, CurrencyCode>();
  const budgetIdByCountry = new Map<string, string>();
  for (const budget of federalBudgets) {
    const code = resolveCountryCurrencyCode(budget);
    if (code) countryCurrency.set(String(budget.countryId), code as CurrencyCode);
    if (budget.countryId) budgetIdByCountry.set(String(budget.countryId), String(budget._id));
  }
  const rateOf = (code: string | null | undefined) => {
    const rate = code ? rates.get(code as CurrencyCode) : undefined;
    if (!rate || !Number.isFinite(rate) || rate <= 0)
      throw new Error(`Funded producer turn requires an observed rate for ${code}`);
    return rate;
  };
  return { rates, countryCurrency, budgetIdByCountry, rateOf };
}

type FundedReadStages = Pick<
  ProducerPhysicalEnv,
  | "householdIncomeFloor"
  | "householdSpendingPowerStage"
  | "demandScaleRampStage"
  | "demandScaleRampPaused"
  | "consumerEconomyStage"
  | "stateBudgetsStage"
  | "householdBankDepositsStage"
  | "floatIncomeStage"
  | "externalConsumerStage"
  | "wideEconomyStage"
  | "publicTransitStage"
  | "fiscalScaleStage"
>;

export function startFundedProducerReads(
  db: Db,
  input: { worldEpoch: string; turn: number; env: FundedReadStages },
  basis: Promise<ReturnType<typeof fundedProducerReadBasis>>,
  cashReady: Promise<unknown> = Promise.resolve()
) {
  const { worldEpoch, turn } = input;
  const incomeFloor = input.env.householdIncomeFloor ?? 0;
  const rampMeasureOn = demandScaleRampMeasureOn(input.env);
  const rampActive = demandScaleRampActive(input.env);
  const consumerEconomyOn = (input.env.consumerEconomyStage ?? 0) >= 1;
  const stateBudgetsOn = consumerEconomyOn || (input.env.stateBudgetsStage ?? 0) >= 1;
  const bankDepositsOn =
    consumerEconomyOn || (input.env.householdBankDepositsStage ?? 0) >= 1 || rampActive;
  const floatIncomeOn = (input.env.floatIncomeStage ?? 0) >= 1;
  const externalConsumerOn = (input.env.externalConsumerStage ?? 0) >= 1;
  const consumerFeaturesOn =
    consumerEconomyOn || stateBudgetsOn || bankDepositsOn || floatIncomeOn || externalConsumerOn;
  const wideEconomyOn = (input.env.wideEconomyStage ?? 0) >= 1;
  const opening = readProducerOpeningTurn(db, worldEpoch, turn);
  const [householdSource, poolsAndBanks, liveWallet, wideBaseline, transit] = [
    incomeFloor > 0 || consumerFeaturesOn || rampMeasureOn
      ? producerHouseholdSourceCollection<{
          _id: string;
          shareByCountry?: Record<string, number>;
          baselineMacroIncomeByState?: Record<string, number>;
          floatDividendsBaselineByCurrency?: Record<string, number>;
          floatCouponsBaselineByCurrency?: Record<string, number>;
          householdBankDepositByState?: Record<string, number>;
          demandScaleRampByCountry?: Record<string, DemandScaleRampCountryState>;
          demandScaleRampShadowByCountry?: Record<string, DemandScaleRampCountryState>;
        }>(db).findOne(
          { _id: worldEpoch },
          {
            projection: {
              shareByCountry: 1,
              baselineMacroIncomeByState: 1,
              floatDividendsBaselineByCurrency: 1,
              floatCouponsBaselineByCurrency: 1,
              householdBankDepositByState: 1,
              demandScaleRampByCountry: 1,
              demandScaleRampShadowByCountry: 1,
            },
          }
        )
      : Promise.resolve(null),
    floatIncomeOn || bankDepositsOn
      ? Promise.all([basis, cashReady]).then(([{ countryCurrency, rateOf }]) =>
          loadConsumerEconomyPoolsAndBanks(db, countryCurrency, rateOf, {
            loadPools: floatIncomeOn,
            loadBanks: bankDepositsOn,
          })
        )
      : Promise.resolve({
          equityPools: [],
          bondPools: [],
          centralBankExternalBroadMoneyByCountry: new Map<string, number>(),
          centralBankCashLocalById: new Map<string, number>(),
        }),
    rampMeasureOn || bankDepositsOn || householdSpendingPowerOn(input.env)
      ? basis.then(({ rates, countryCurrency }) =>
          loadLiveHouseholdWalletCashAnchorByCountry(db, {
            worldEpoch,
            turn,
            rates,
            budgetCountries: new Set(countryCurrency.keys()),
          })
        )
      : Promise.resolve(undefined),
    wideEconomyOn
      ? producerWideEconomyBaselineCollection<{ _id: string } & WideEconomyBaseline>(db).findOne(
          { _id: worldEpoch },
          { projection: { units: 1, realGdp: 1, countryOfState: 1, weight: 1 } }
        )
      : Promise.resolve(null),
    (input.env.publicTransitStage ?? 0) >= 1
      ? prefetchPublicTransitReads(db, worldEpoch, turn)
      : undefined,
  ] as const;
  const treasury =
    (input.env.fiscalScaleStage ?? 0) >= FISCAL_SCALE_STAGE.TAX_AND_SPEND
      ? cashReady.then(() => loadTreasuryFundingBudgets(db))
      : null;
  const reads = {
    opening,
    householdSource,
    poolsAndBanks,
    liveWallet,
    wideBaseline,
    transit,
    treasury,
  };
  void Promise.allSettled([basis, cashReady, ...Object.values(reads)]);
  return reads;
}
