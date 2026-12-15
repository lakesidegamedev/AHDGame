import type { Db } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { FederalBudget, StateBudget } from "@/lib/db/types/budget";
import { effectiveByCategory } from "@/lib/appropriations/rules/programFunding";
import { appropriationsStartTurn } from "@/lib/appropriations/config";
import { isPlannedEconomy } from "@/lib/economy/rules/commandEconomy";
import type { GovernmentDemandRow } from "@/lib/market/governmentCommodityDemand";
import {
  publicBuyerFunding,
  type PublicBuyerBudget,
  type PublicBudgetLinePurchase,
  type PublicPurchaseLine,
} from "@/lib/market/producerMarket/publicBuyerRules";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { loadSettlementWorldId } from "@/lib/turn/withTurnValueSettlement";
import { computeHouseholdTaxWithholding, wageTaxRegionKey } from "./rules/householdIncidence";

export interface PoliticalEconomyDemandInputs {
  stateBudgets: Pick<
    StateBudget,
    | "_id"
    | "stateId"
    | "countryId"
    | "taxRates"
    | "spending"
    | "authorizedSpending"
    | "legislativeSupply"
    | "regionalProgramSettlements"
  >[];
  stateIncomeTaxByState: Map<string, number>;
  stateBudgetIdByState?: Map<string, string>;
  pensionPayoutByCountryAnchor: Map<string, number>;
}

const EMPTY_INPUTS: PoliticalEconomyDemandInputs = {
  stateBudgets: [],
  stateIncomeTaxByState: new Map(),
  stateBudgetIdByState: new Map(),
  pensionPayoutByCountryAnchor: new Map(),
};

// The scheme debit and this proof commit together. The display log can be
// missing or duplicated and must never authorize a household payment.
async function paidPensions(db: Db, turn: number) {
  const totals = new Map<string, number>();
  if (turn <= 1) return totals;
  const worldId = await loadSettlementWorldId(db);
  const phase = "pension-benefits";
  const receipts = await bankMoneyMovesCollection<{
    _id: string;
    sourceKey?: string;
    result?: { paid: number; countryId: string } | null;
  }>(db)
    .find(
      { kind: "turn-value-settlement", status: "applied", phase, worldId, turn: turn - 1 },
      { projection: { sourceKey: 1, result: 1 } }
    )
    .toArray();
  for (const { _id, sourceKey, result } of receipts) {
    if (!result) continue;
    if (
      !sourceKey?.endsWith(`:${turn - 1}`) ||
      _id !== `source-value:${worldId}:${phase}:${sourceKey}`
    ) {
      throw new Error("Pension payment proof requires reconciliation");
    }
    const { countryId, paid } = result;
    if (countryId && Number.isFinite(paid) && paid > 0)
      totals.set(countryId, (totals.get(countryId) ?? 0) + paid);
  }
  return totals;
}

/**
 * Loads batched state-budget and prior-turn private pension benefit totals
 * for the producer-demand circular flow. Zero DB queries when V2 is disabled.
 */
export async function loadPoliticalEconomyDemandInputs(
  db: Db,
  turn: number,
  enabled: boolean
): Promise<PoliticalEconomyDemandInputs> {
  if (!enabled) return EMPTY_INPUTS;
  const supplyStart = appropriationsStartTurn();
  const [stateBudgets, pensionPayoutByCountryAnchor] = await Promise.all([
    stateBudgetsCollection(db)
      .find(
        {},
        {
          projection: {
            _id: 1,
            stateId: 1,
            countryId: 1,
            "taxRates.incomeTax": 1,
            "spending.byCategory": 1,
            ...(supplyStart !== null
              ? {
                  "authorizedSpending.byCategory": 1,
                  legislativeSupply: 1,
                  regionalProgramSettlements: 1,
                }
              : {}),
          },
        }
      )
      .toArray(),
    paidPensions(db, turn),
  ]);

  const stateIncomeTaxByState = new Map<string, number>();
  const stateBudgetIdByState = new Map<string, string>();
  for (const sb of stateBudgets) {
    const stateKey = wageTaxRegionKey(sb.countryId ?? "US", sb.stateId ?? sb._id);
    stateBudgetIdByState.set(stateKey, String(sb._id));
    const rate = sb.taxRates?.incomeTax;
    if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
      stateIncomeTaxByState.set(stateKey, rate);
    }
  }

  return {
    stateBudgets,
    stateIncomeTaxByState,
    stateBudgetIdByState,
    pensionPayoutByCountryAnchor,
  };
}

function toAnchorCategories(
  byCategory: Record<string, number> | undefined,
  rate: number
): Record<string, number> {
  const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
  return Object.fromEntries(
    Object.entries(byCategory ?? {}).map(([k, v]) => [k, (v as number) / safeRate])
  );
}

/**
 * Builds public procurement funding and household transfer budgets from federal
 * (and under V2, state) budgets using effective legislative supply when V2 is active.
 */
export function buildEffectivePublicDemand(input: {
  federalBudgets: readonly FederalBudget[];
  politicalEconomyInputs: PoliticalEconomyDemandInputs;
  politicalEconomyV2Enabled: boolean;
  turn: number;
  turnsPerYear: number;
  eraYear: number | null;
  exchangeRatesByCurrency: ReadonlyMap<CurrencyCode, number>;
  resolveCountryCurrencyCode: (b: FederalBudget) => CurrencyCode | undefined;
  stateWeightsByCountry: ReadonlyMap<string, ReadonlyMap<string, number>>;
  resolvePlantShare: (countryId: string) => number;
  governmentRows: readonly GovernmentDemandRow[];
  shadowBook: (book: string, commodity: string, countryId: string) => string;
}) {
  const supplyStart = appropriationsStartTurn();
  const rateByCountry = new Map<string, number>();
  const plantShareByCountry = new Map<string, number>();
  const federalPublicBudgets: PublicBuyerBudget[] = [];
  const transferBudgets: Array<{
    countryId: string;
    stateId?: string;
    byCategory: Record<string, number>;
  }> = [];

  for (const b of input.federalBudgets) {
    const countryId = String(b.countryId);
    const code = input.resolveCountryCurrencyCode(b);
    const rate = (code && input.exchangeRatesByCurrency.get(code)) || 1;
    rateByCountry.set(countryId, rate);
    const plantShare = input.resolvePlantShare(countryId);
    plantShareByCountry.set(countryId, plantShare);
    // National budgets come from buildCorporationLookups with the vote already applied.
    // State budgets are loaded separately below and still need their own funding calculation.
    const byCategory = toAnchorCategories(b.spending?.byCategory, rate);
    federalPublicBudgets.push({
      countryId,
      byCategory,
      plannedEconomy: isPlannedEconomy(countryId, input.eraYear, false),
      stateWeights: input.stateWeightsByCountry.get(countryId) ?? new Map(),
      plantShare,
    });
    transferBudgets.push({ countryId, byCategory });
  }

  const baseFunding = publicBuyerFunding(
    federalPublicBudgets,
    input.turnsPerYear,
    input.governmentRows
  ).map((f) => ({
    ...f,
    lines: f.lines.map((l) => ({ ...l, book: input.shadowBook(l.book, l.commodity, f.countryId) })),
  }));

  if (!input.politicalEconomyV2Enabled || input.politicalEconomyInputs.stateBudgets.length === 0) {
    return { baseFunding, transferBudgets, plantShareByCountry };
  }

  // Merge state-level procurement and transfer budgets into the same country books.
  const statePublicInputs: PublicBuyerBudget[] = [];
  for (const sb of input.politicalEconomyInputs.stateBudgets) {
    const stateId = String(sb.stateId ?? sb._id);
    const countryId = String(sb.countryId ?? "US");
    const rate = rateByCountry.get(countryId) ?? 1;
    const plantShare = plantShareByCountry.get(countryId) ?? 0;
    const effective = effectiveByCategory(
      { ...sb, countryId },
      input.turn,
      supplyStart,
      "regional"
    );
    const byCategory = toAnchorCategories(effective, rate);
    if (plantShare > 0) {
      statePublicInputs.push({
        countryId,
        byCategory,
        plannedEconomy: isPlannedEconomy(countryId, input.eraYear, false),
        stateWeights: new Map([[stateId, 1]]),
        plantShare,
      });
    }
    transferBudgets.push({ countryId, stateId, byCategory });
  }

  if (statePublicInputs.length === 0) {
    return { baseFunding, transferBudgets, plantShareByCountry };
  }

  const stateFunding = publicBuyerFunding(
    statePublicInputs,
    input.turnsPerYear,
    input.governmentRows
  );
  const byCountry = new Map(
    baseFunding.map((f) => [
      f.countryId,
      {
        countryId: f.countryId,
        lines: new Map<string, PublicPurchaseLine>(
          f.lines.map((l) => [`${l.commodity}|${l.book}`, { ...l }])
        ),
        byBudgetLine: [...f.byBudgetLine] as PublicBudgetLinePurchase[],
      },
    ])
  );

  for (const sf of stateFunding) {
    const entry = byCountry.get(sf.countryId);
    if (!entry) continue;
    for (const l of sf.lines) {
      const book = input.shadowBook(l.book, l.commodity, sf.countryId);
      const key = `${l.commodity}|${book}`;
      const existing = entry.lines.get(key) ?? {
        commodity: l.commodity,
        book,
        amountLocal: 0,
      };
      existing.amountLocal += l.amountLocal;
      entry.lines.set(key, existing);
    }
    for (const bl of sf.byBudgetLine) {
      entry.byBudgetLine.push({
        ...bl,
        book: input.shadowBook(bl.book, bl.commodity, sf.countryId),
      });
    }
  }

  const mergedFunding = [...byCountry.values()].map((entry) => {
    const lines = [...entry.lines.values()];
    return {
      countryId: entry.countryId,
      fundingLocal: lines.reduce((s, l) => s + l.amountLocal, 0),
      lines,
      byBudgetLine: entry.byBudgetLine,
    };
  });

  return { baseFunding: mergedFunding, transferBudgets, plantShareByCountry };
}

/**
 * Applies personal income and payroll tax withholding to household wage income
 * and recycles prior-turn private pension benefit disbursements back into
 * household wallets. Strictly no-op when politicalEconomyV2Enabled is false.
 */
export function applyHouseholdTaxAndPensionWiring(input: {
  politicalEconomyV2Enabled: boolean;
  federalBudgets: readonly FederalBudget[];
  politicalEconomyInputs: PoliticalEconomyDemandInputs;
  householdWallets: ReadonlyMap<string, { accountId: string; stateId: string; countryId: string }>;
  wageBillByWallet: ReadonlyMap<string, number>;
  householdOpening: Map<string, number>;
  householdIncome: Map<string, number>;
  stateWeightsByCountry: ReadonlyMap<string, ReadonlyMap<string, number>>;
}) {
  const pensionTransfers: { walletId: string; countryId: string; amount: number }[] = [];
  const effectiveTaxRateByWallet = new Map<string, number>();
  if (!input.politicalEconomyV2Enabled) return { effectiveTaxRateByWallet, pensionTransfers };

  const fedRatesByCountry = new Map<string, { incomeTaxPct: number; payrollTaxPct: number }>();
  for (const b of input.federalBudgets) {
    const countryId = String(b.countryId);
    const incomeTaxPct = b.taxRates?.incomeTaxMiddle ?? b.taxRates?.incomeTax ?? 0;
    const payrollTaxPct = b.taxRates?.payrollTax ?? 0;
    fedRatesByCountry.set(countryId, { incomeTaxPct, payrollTaxPct });
  }

  for (const wallet of input.householdWallets.values()) {
    const grossWages = input.wageBillByWallet.get(wallet.accountId) ?? 0;
    const fed = fedRatesByCountry.get(wallet.countryId) ?? { incomeTaxPct: 0, payrollTaxPct: 0 };
    const stateIncomePct =
      input.politicalEconomyInputs.stateIncomeTaxByState.get(
        wageTaxRegionKey(wallet.countryId, wallet.stateId)
      ) ?? 0;
    const withheld = computeHouseholdTaxWithholding({
      grossWages,
      federalIncomeTaxRatePct: fed.incomeTaxPct,
      stateIncomeTaxRatePct: stateIncomePct,
      payrollTaxRatePct: fed.payrollTaxPct,
    });
    effectiveTaxRateByWallet.set(wallet.accountId, withheld.effectiveTaxRate);
    // Reserve the actual statutory wage withholding from planned spendable cash and income so
    // households do not overspend their tax obligation before close settlement sweeps it to Treasury.
    if (withheld.totalWithheld > 0) {
      input.householdOpening.set(
        wallet.accountId,
        Math.max(0, (input.householdOpening.get(wallet.accountId) ?? 0) - withheld.totalWithheld)
      );
      input.householdIncome.set(
        wallet.accountId,
        Math.max(0, (input.householdIncome.get(wallet.accountId) ?? 0) - withheld.totalWithheld)
      );
    }
  }

  // Recycle private pension benefits back into retiree household wallets.
  for (const [countryId, pensionAnchor] of input.politicalEconomyInputs
    .pensionPayoutByCountryAnchor) {
    if (!(pensionAnchor > 0)) continue;
    const wallets = [...input.householdWallets.values()].filter((w) => w.countryId === countryId);
    if (wallets.length === 0) continue;
    const weights = input.stateWeightsByCountry.get(countryId);
    const totalWeight = wallets.reduce((s, w) => s + Math.max(0, weights?.get(w.stateId) ?? 0), 0);
    for (const w of wallets) {
      const share =
        totalWeight > 0
          ? Math.max(0, weights?.get(w.stateId) ?? 0) / totalWeight
          : 1 / wallets.length;
      const credit = pensionAnchor * share;
      if (credit > 0) {
        pensionTransfers.push({ walletId: w.accountId, countryId, amount: credit });
        input.householdOpening.set(
          w.accountId,
          (input.householdOpening.get(w.accountId) ?? 0) + credit
        );
        input.householdIncome.set(
          w.accountId,
          (input.householdIncome.get(w.accountId) ?? 0) + credit
        );
      }
    }
  }

  return { effectiveTaxRateByWallet, pensionTransfers };
}
