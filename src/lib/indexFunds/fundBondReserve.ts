/**
 * Index-fund bond reserve: buy real sovereign bonds from public float.
 * Coupon income is paid on the turn schedule via bondTurn (credited to
 * fund cashAnchor); the fund cron redeploys cash into bonds to maintain 25%.
 */

import { withBondPoolLedgerSnapshot } from "@/lib/bonds/marketPoolLedger";
import { ObjectId, type Db } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import type { BondMarketPool } from "@/lib/db/types/bondMarketPool";
import type { IndexFund, IndexFundTransaction } from "@/lib/db/types/indexFund";
import type { CountryId } from "@/lib/constants/countries";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { corpCapitalToAnchor, loadFxRatesRecord } from "@/lib/currency/corporationCapital";
import { advanceBondPoolSnapshot, loadBondPoolsByCurrency } from "@/lib/bonds/marketPool";
import { insertFundTransactionsBulk } from "@/lib/indexFunds/fundQueries";
import {
  BondBatchGuardMiss,
  planBondUnitsForFund,
  purchaseBondUnitsForFund,
  recordSettledBondPurchase,
  settleBondPurchasesInTransaction,
  type BondPurchasePlan,
} from "@/lib/bonds/purchaseBondUnitsForFund";
import { withSessionDb, boundSession, unboundDb } from "@/lib/db/sessionDb";
import { emitTxBulk, loadTxThresholds, type TxInput } from "@/lib/financialTxLog/emit";
import type { TxThresholds } from "@/lib/db/types/financialTxLog";
import {
  computeFundAllocationBreakdown,
  INDEX_FUND_RESERVE_CASH_BUFFER_FRACTION,
} from "@/lib/indexFunds/fundAllocation";
import { sovereignBondRemainingCapacityUnits } from "@/lib/bonds/holderCap";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import type { BondFundUniverse } from "@/lib/indexFunds/fundDefinitions";
import { resolveFundMandate } from "./mandate";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  fundBondCandidates,
  isGlobalFundBondEligible,
  MAX_GLOBAL_SOVEREIGN_ISSUES_PER_PASS,
  rankSovereignIssuesForBreadth,
  ratingWithinUniverse,
  resolveFundBondCountryId,
  type FundBondCandidateSource,
} from "@/lib/bonds/fundBondCandidates";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";

export { MAX_GLOBAL_SOVEREIGN_ISSUES_PER_PASS };
export {
  isGlobalFundBondEligible,
  rankSovereignIssuesForBreadth,
  ratingWithinUniverse,
  resolveFundBondCountryId,
};

export type DeployBondReserveResult = {
  deployedAnchor: number;
  markedValueAnchor: number;
  unitsPurchased: number;
  countryId: CountryId;
};

export type PlannedFundBondPurchase = {
  fund: IndexFund;
  plan: BondPurchasePlan;
  now: Date;
  hadHolder: boolean;
};

/** Equal-notional auction slice, recomputed as issues fill so leftovers redistribute. */
export function bondAllocationBudgetForIssue(
  remainingBudgetAnchor: number,
  remainingIssueCount: number
): number {
  if (!(remainingBudgetAnchor > 0) || remainingIssueCount <= 0) return 0;
  return remainingBudgetAnchor / remainingIssueCount;
}

function costPerUnitAnchor(bond: Bond, fxRates: Record<string, number>): number {
  const bondCurrency = bond.currencyCode ?? "USD";
  const fx = fxRates[bondCurrency] && fxRates[bondCurrency]! > 0 ? fxRates[bondCurrency]! : 1;
  const costLocal = BOND_UNIT_FACE_VALUE * bond.marketPrice;
  return corpCapitalToAnchor(costLocal, bondCurrency, fx);
}

/**
 * The bonds a bond fund may buy right now: its universe's issuer type, its
 * rating band (sovereign rating from the budget, corporate from the issuer's
 * snapshot), home paper only for country funds, and for global funds only
 * currencies with a live rate and no capital controls.
 */
export async function loadBondFundCandidates(
  db: Db,
  fund: Pick<IndexFund, "countryId" | "anchorCurrencyCode" | "scope">,
  universe: BondFundUniverse
): Promise<Bond[]> {
  const homeCountryId = resolveFundBondCountryId(fund);
  const query: Record<string, unknown> = {
    matured: false,
    defaulted: { $ne: true },
    publicFloat: { $gt: 0 },
    ...(universe.issuerType === "sovereign"
      ? { issuerType: "sovereign" }
      : { issuerType: { $ne: "sovereign" } }),
    ...(universe.homeOnly ? { countryId: homeCountryId } : {}),
  };
  const bonds = await bondsCollection(db).find(query).toArray();
  if (bonds.length === 0) return [];

  let eligible = bonds;
  if (universe.minRating || universe.maxRating) {
    if (universe.issuerType === "sovereign") {
      const countryIds = [...new Set(bonds.flatMap((b) => (b.countryId ? [b.countryId] : [])))];
      const budgets = await federalBudgetCollection<{ _id: string; creditRating?: string }>(db)
        .find(
          { _id: { $in: countryIds.map((id) => getNationalBudgetId(id)) } },
          { projection: { creditRating: 1 } }
        )
        .toArray();
      const ratingByBudgetId = new Map(budgets.map((b) => [String(b._id), b.creditRating]));
      eligible = bonds.filter(
        (b) =>
          b.countryId &&
          ratingWithinUniverse(ratingByBudgetId.get(getNationalBudgetId(b.countryId)), universe)
      );
    } else {
      const corpIds = [...new Set(bonds.map((b) => b.corporationId.toString()))];
      const corps = await corporationsCollection<{ _id: ObjectId; creditRatingSnapshot?: string }>(
        db
      )
        .find(
          { _id: { $in: corpIds.map((id) => new ObjectId(id)) } },
          { projection: { creditRatingSnapshot: 1 } }
        )
        .toArray();
      const ratingByCorp = new Map(corps.map((c) => [c._id.toString(), c.creditRatingSnapshot]));
      eligible = bonds.filter((b) =>
        ratingWithinUniverse(ratingByCorp.get(b.corporationId.toString()), universe)
      );
    }
  }
  if (universe.homeOnly) return rankSovereignIssuesForBreadth(eligible);

  const currencyRows = await exchangeRatesCollection<{
    currencyCode?: string;
    rate?: number;
    capitalControls?: boolean;
  }>(db)
    .find({})
    .project({ currencyCode: 1, rate: 1, capitalControls: 1 })
    .toArray();
  const tradable = new Set(
    currencyRows.flatMap((row) =>
      row.currencyCode && typeof row.rate === "number" && row.rate > 0 ? [row.currencyCode] : []
    )
  );
  const controlled = new Set(
    currencyRows.flatMap((row) =>
      row.currencyCode && row.capitalControls === true ? [row.currencyCode] : []
    )
  );
  return rankSovereignIssuesForBreadth(
    eligible.filter((bond) => isGlobalFundBondEligible(bond, homeCountryId, tradable, controlled))
  ).slice(0, MAX_GLOBAL_SOVEREIGN_ISSUES_PER_PASS);
}

/**
 * Buy bonds from the market pool until the fund's bond target is met: the
 * 25% reserve floor for equity funds, everything past the cash buffer for a
 * bond fund (which draws on its definition's universe instead of home
 * sovereign paper).
 */
export async function deployBondReserveFromCash(
  db: Db,
  fund: IndexFund,
  bondPrincipalAnchor: number,
  options?: Parameters<typeof deployBondReserve>[3]
): Promise<DeployBondReserveResult> {
  return withBondPoolLedgerSnapshot(db, options?.turn, () =>
    deployBondReserve(db, fund, bondPrincipalAnchor, options)
  );
}

/** Plan in stable fund order against pass-owned issue and pool snapshots. */
export async function planBondReserveDeployment(
  db: Db,
  fund: IndexFund,
  bondPrincipalAnchor: number,
  options: NonNullable<Parameters<typeof deployBondReserve>[3]> & {
    planSink: PlannedFundBondPurchase[];
  }
): Promise<DeployBondReserveResult> {
  return deployBondReserve(db, fund, bondPrincipalAnchor, options);
}

async function deployBondReserve(
  db: Db,
  fund: IndexFund,
  bondPrincipalAnchor: number,
  options?: {
    liquidityTargetEnabled?: boolean;
    /**
     * Game turn threaded to each bond purchase's fund-subject ledger row.
     * When absent the purchases still settle but emit no rows.
     */
    turn?: number;
    /**
     * Preloaded thresholds for the purchase rows; loaded once per deploy
     * pass when a turn is present and this is absent, so N purchases share
     * one read instead of one per bond.
     */
    thresholds?: TxThresholds;
    /** Preloaded turn cadence shared by every purchase receipt. */
    turnLengthMinutes?: number;
    /**
     * Settle the whole pass in one transaction (replica set only). Purchases
     * are planned exactly as below, then committed as guarded bulk writes; if
     * any guard misses, nothing commits and the pass re-runs per purchase.
     */
    settleInTransaction?: boolean;
    /**
     * Pass-level bond issue source. When supplied, one read serves every fund
     * in the turn instead of one candidate scan per fund; the source follows
     * each settled purchase so later funds see the same live float.
     */
    bondCandidates?: FundBondCandidateSource;
    /**
     * Pass-level bond pool snapshot, advanced by every settled purchase, so a
     * fund's quote sees the cash earlier funds credited rather than re-reading
     * the pools.
     */
    bondPools?: Map<CurrencyCode, BondMarketPool>;
    fxRates?: () => ReturnType<typeof loadFxRatesRecord>;
    /**
     * Pass-level sink for ledger rows from purchases that settle individually.
     */
    ledgerSink?: TxInput[];
    planSink?: PlannedFundBondPurchase[];
  }
): Promise<DeployBondReserveResult> {
  const breakdown = computeFundAllocationBreakdown(fund, {
    bondPrincipalAnchor,
    bondLiquidityTargetEnabled: options?.liquidityTargetEnabled,
  });
  const budgetAnchor = Math.min(
    breakdown.bondDeploymentNeededAnchor,
    breakdown.cashAvailableForBondDeployAnchor
  );

  if (budgetAnchor <= 0) {
    return {
      deployedAnchor: 0,
      markedValueAnchor: 0,
      unitsPurchased: 0,
      countryId: resolveFundBondCountryId(fund),
    };
  }

  const countryId = resolveFundBondCountryId(fund);
  // Bond funds under the domestic gate may lack a standing definition entry;
  // treat a home-country bond fund as its home-sovereign mandate. Currently unreachable,
  // since all existing funds resolve through definitions.
  const bondUniverse = fund.kind === "bond" ? resolveFundMandate(fund).bondUniverse : undefined;
  if (fund.kind === "bond" && !bondUniverse) {
    return { deployedAnchor: 0, markedValueAnchor: 0, unitsPurchased: 0, countryId };
  }
  const globalDemandEnabled = options?.liquidityTargetEnabled === true && fund.scope === "global";
  const candidateSource = options?.bondCandidates;
  const bondQuery = {
    issuerType: "sovereign",
    ...(globalDemandEnabled ? {} : { countryId }),
    matured: false,
    defaulted: { $ne: true },
    publicFloat: { $gt: 0 },
  } as const;
  let bonds = candidateSource
    ? fundBondCandidates(await candidateSource.load(), {
        fund,
        ...(bondUniverse ? { universe: bondUniverse } : {}),
        globalDemandEnabled,
      })
    : bondUniverse
      ? await loadBondFundCandidates(db, fund, bondUniverse)
      : await bondsCollection(db)
          .find(bondQuery)
          .sort({ maturityTurn: 1, publicFloat: -1 })
          .toArray();

  if (globalDemandEnabled && !bondUniverse && !candidateSource) {
    const currencyRows = await exchangeRatesCollection<{
      currencyCode?: string;
      rate?: number;
      capitalControls?: boolean;
    }>(db)
      .find({})
      .project({ currencyCode: 1, rate: 1, capitalControls: 1 })
      .toArray();
    const tradableCurrencies = new Set(
      currencyRows.flatMap((row) =>
        row.currencyCode && typeof row.rate === "number" && row.rate > 0 ? [row.currencyCode] : []
      )
    );
    const controlledCurrencies = new Set(
      currencyRows.flatMap((row) =>
        row.currencyCode && row.capitalControls === true ? [row.currencyCode] : []
      )
    );
    bonds = rankSovereignIssuesForBreadth(
      bonds.filter((bond) =>
        isGlobalFundBondEligible(bond, countryId, tradableCurrencies, controlledCurrencies)
      )
    ).slice(0, MAX_GLOBAL_SOVEREIGN_ISSUES_PER_PASS);
  }

  if (bonds.length === 0) {
    return { deployedAnchor: 0, markedValueAnchor: 0, unitsPurchased: 0, countryId };
  }

  const fxRates = await (options?.fxRates?.() ?? loadFxRatesRecord(db));
  // One pool read for the whole pass; each purchase advances the snapshot.
  // A pass-level snapshot skips the read and already carries earlier funds'
  // credits.
  const bondPools = options?.bondPools ?? (await loadBondPoolsByCurrency(db));
  // One thresholds read for the whole pass, shared by every purchase row.
  const thresholds =
    options?.turn !== undefined ? (options?.thresholds ?? (await loadTxThresholds(db))) : undefined;
  type Purchase = { costAnchor: number; markedValueAnchor: number; units: number };
  // One pass over the issues in order. `buy` either settles a purchase now or
  // plans it for the batch; the sizing, budget and cash-buffer bookkeeping
  // between purchases is the same either way.
  const runPass = async (
    buy: (
      bond: Bond,
      units: number,
      limits: {
        maxCostAnchor: number;
        cashFloor: { cashAnchor: number; totalBackingAnchor: number; fraction: number };
      }
    ) => Promise<Purchase | null>
  ) => {
    let deployedAnchor = 0;
    let markedValueAnchor = 0;
    let unitsPurchased = 0;
    let remainingBudgetAnchor = budgetAnchor;
    let liveCashAnchor = fund.cashAnchor;
    let liveBackingAnchor = breakdown.totalBackingAnchor;
    for (let index = 0; index < bonds.length; index++) {
      const bond = bonds[index]!;
      if (remainingBudgetAnchor <= 0) break;

      const unitCostAnchor = costPerUnitAnchor(bond, fxRates);
      if (unitCostAnchor <= 0) continue;

      const issueBudgetAnchor =
        options?.liquidityTargetEnabled || bondUniverse
          ? bondAllocationBudgetForIssue(remainingBudgetAnchor, bonds.length - index)
          : remainingBudgetAnchor;
      const maxUnitsByBudget = Math.floor(issueBudgetAnchor / unitCostAnchor);
      const maxUnitsByFloat = Math.floor(bond.publicFloat ?? 0);
      const maxUnitsByPosition = sovereignBondRemainingCapacityUnits(bond, "fundId", fund._id);
      const units = Math.min(maxUnitsByBudget, maxUnitsByFloat, maxUnitsByPosition);
      if (units <= 0) continue;

      const purchase = await buy(bond, units, {
        maxCostAnchor: issueBudgetAnchor,
        cashFloor: {
          cashAnchor: liveCashAnchor,
          totalBackingAnchor: liveBackingAnchor,
          fraction: INDEX_FUND_RESERVE_CASH_BUFFER_FRACTION,
        },
      });
      if (!purchase) continue;

      deployedAnchor += purchase.costAnchor;
      markedValueAnchor += purchase.markedValueAnchor;
      unitsPurchased += purchase.units;
      remainingBudgetAnchor -= purchase.costAnchor;
      liveCashAnchor -= purchase.costAnchor;
      liveBackingAnchor += purchase.markedValueAnchor - purchase.costAnchor;
      // The purchase debits fund cash atomically; nothing below reads the
      // fund's cash, so no re-read per bond. `remainingBudgetAnchor` is the running cap.
    }
    return { deployedAnchor, markedValueAnchor, unitsPurchased, countryId };
  };

  const transactions: Omit<IndexFundTransaction, "_id">[] = [];
  const ledgerEntries: TxInput[] = [];
  // Fund-subject rows land after the purchase commit; a pass-level sink turns
  // one journal write per fund into one for the whole pass.
  const flushLedgerEntries = async (entries: TxInput[]): Promise<void> => {
    if (entries.length === 0) return;
    if (options?.ledgerSink) {
      options.ledgerSink.push(...entries);
      return;
    }
    if (thresholds) await emitTxBulk(db, entries, thresholds);
  };

  if (options?.planSink) {
    return runPass(async (bond, units, limits) => {
      if (bond.sovereignMaturityClaim) return null;
      const hadHolder = (bond.holders ?? []).some((holder) => holder.fundId?.equals(fund._id));
      const result = await planBondUnitsForFund(db, fund, bond, units, {
        bondPools,
        fxRates,
        ...limits,
      });
      if (!result.ok || !meetsBondDebitGuard(limits.cashFloor.cashAnchor, result.plan)) return null;
      const now = new Date();
      options.planSink!.push({ fund, plan: result.plan, now, hadHolder });
      advanceBondPoolSnapshot(bondPools, result.plan.currency, result.plan.costLocal);
      candidateSource?.applyPurchase(bond, fund._id, result.plan.units, result.plan.pricePerUnit);
      return result.plan;
    });
  }

  if (options?.settleInTransaction) {
    // Plan against a copy of the pool snapshot so a fallback starts clean.
    const planPools = new Map(
      Array.from(bondPools, ([currency, pool]) => [currency, { ...pool }] as const)
    );
    const planned: { plan: BondPurchasePlan; now: Date }[] = [];
    const totals = await runPass(async (bond, units, limits) => {
      // An issue awaiting its maturity claim refuses new holders (the
      // reservation guard requires no claim), so a planned purchase of it
      // could only abort the whole transaction and send every purchase down
      // the per-purchase path, where it is refused anyway. Skip it here, as
      // that refusal would: the issue keeps its place in the list, so the
      // budget split across the remaining issues is unchanged.
      if (bond.sovereignMaturityClaim) return null;
      const result = await planBondUnitsForFund(db, fund, bond, units, {
        bondPools: planPools,
        fxRates,
        ...limits,
      });
      if (!result.ok || !meetsBondDebitGuard(limits.cashFloor.cashAnchor, result.plan)) return null;
      advanceBondPoolSnapshot(planPools, result.plan.currency, result.plan.costLocal);
      planned.push({ plan: result.plan, now: new Date() });
      return result.plan;
    });
    if (planned.length === 0) return totals;

    for (const { plan, now } of planned) {
      recordSettledBondPurchase(fund, plan, now, {
        txSink: transactions,
        ledgerSink: ledgerEntries,
        turn: options.turn,
      });
    }
    try {
      await withSessionDb(db, async (tx) => {
        const session = boundSession(tx);
        if (!session) throw new Error("Bond batch requires a transaction");
        // The helper binds its own writes to session. The root handle also lets
        // its pool witnesses accumulate for a single session-bound insert.
        await settleBondPurchasesInTransaction(unboundDb(tx), session, fund, planned);
        await insertFundTransactionsBulk(tx, transactions);
        // The fund's cash witness must commit with its debit.
        if (ledgerEntries.length > 0)
          await emitTxBulk(tx, ledgerEntries, thresholds ?? (await loadTxThresholds(tx)), {
            turnLengthMinutes: options.turnLengthMinutes,
          });
      });
    } catch (err) {
      // A guard miss is thrown inside the transaction body, so the
      // transaction aborted and nothing was written: safe to settle per
      // purchase below. Any other failure may have committed and propagates.
      if (!(err instanceof BondBatchGuardMiss)) throw err;
      transactions.length = 0;
      ledgerEntries.length = 0;
    }
    if (transactions.length > 0) {
      // The pass snapshot and the shared issue list both move with a settled
      // batch: the next fund's quote prices off the credited pool and its
      // sizing sees the float this fund took.
      if (options?.bondPools) {
        for (const { plan } of planned) {
          advanceBondPoolSnapshot(options.bondPools, plan.currency, plan.costLocal);
        }
      }
      if (candidateSource) {
        for (const { plan } of planned) {
          candidateSource.applyPurchase(plan.bond, fund._id, plan.units, plan.pricePerUnit);
        }
      }
      return totals;
    }
  }

  try {
    return await runPass(async (bond, units, limits) => {
      const purchase = await purchaseBondUnitsForFund(db, fund, bond, units, {
        bondPools,
        fxRates,
        ...limits,
        txSink: transactions,
        ledgerSink: ledgerEntries,
        turn: options?.turn,
        thresholds,
        turnLengthMinutes: options?.turnLengthMinutes,
      });
      if (!purchase.ok) return null;
      candidateSource?.applyPurchase(bond, fund._id, purchase.units, purchase.pricePerUnit);
      return purchase;
    });
  } finally {
    // Preserve receipts for purchases already committed if a later issue fails.
    // Balance gates, reservations and pool credits remain sequential per purchase.
    try {
      await insertFundTransactionsBulk(db, transactions);
    } finally {
      await flushLedgerEntries(ledgerEntries);
    }
  }
}

/** The quote allows rounding tolerance; the funded debit uses exact cents. */
function meetsBondDebitGuard(cash: number, plan: BondPurchasePlan): boolean {
  return cash >= Math.round(plan.costAnchor * 100) / 100 + plan.minimumCash;
}
