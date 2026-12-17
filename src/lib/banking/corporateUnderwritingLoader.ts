/**
 * Database-backed corporate underwriting inputs: unified debt service (bonds +
 * IMF facility) and credit-tiered balance-sheet equity cap (Cap 4).
 */

import type { Db, ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import type {
  SectorBookValueInput,
  SectorProfitBasisInput,
} from "@/lib/corporations/sectorProfitBasis";
import type { BankLoan } from "@/lib/db/types/bank";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  corpCapitalToAnchor,
  anchorToCorpCapital,
  loadFxRatesByCurrency,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { perTurnIssuerBondInterestExpense } from "@/lib/bonds/corpBondCashflows";
import { sumBondPrincipalAnchor } from "@/lib/bonds/bondPrincipalSum";
import { loadCorpExitEquityAnchor } from "@/lib/bonds/corpExitEquity";
import { imfFacilityPaymentAnchorPerTurn } from "@/lib/imf/imfFacilityFinancials";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import { maxPrincipalFromEquity } from "@/lib/banking/rules/corporateUnderwriting";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";

// Keep the earnings basis and the replacement-cost fallback available together.
// The book calculation uses paid capacity and the build queue.
const collateralProjection = {
  corporationId: 1,
  countryId: 1,
  sectorType: 1,
  strategyId: 1,
  capitalStock: 1,
  capacityBookAnchor: 1,
  buildQueue: 1,
  constructionInProgressAnchor: 1,
  revenue: 1,
  realizedRevenue: 1,
  profitMargin: 1,
  effectiveProfitMargin: 1,
  currentGrowthRate: 1,
  currentGrowthCost: 1,
} satisfies Record<
  | "corporationId"
  | "countryId"
  | keyof SectorProfitBasisInput
  | Exclude<keyof SectorBookValueInput, "producerInventory">,
  1
>;

export interface CorporateUnderwritingMetrics {
  /** Per-turn bond coupon + IMF debt service in the loan currency (excludes named bank loans). */
  otherDebtServicePerTurn: number;
  /** Net book equity in the loan currency (realizable assets minus total debt). */
  netBookEquity: number;
  /** Existing total debt (bonds + active/pending bank loans + IMF) in the loan currency. */
  existingTotalDebt: number;
  /** Maximum new principal allowed by Cap 4 (credit-tiered equity multiple). */
  equityCap: number;
}

/**
 * Load unified debt-service commitments (issued corporate bonds + active IMF
 * facility) and balance-sheet leverage headroom (Cap 4) for a corporate
 * borrower in `loanCurrency`.
 */
export async function loadCorporateUnderwritingMetrics(
  db: Db,
  corp: Corporation,
  loanCurrency: CurrencyCode,
  currentTurn: number,
  incomePerTurnLocal: number,
  excludeLoanId?: ObjectId
): Promise<CorporateUnderwritingMetrics> {
  const loanFilter: Record<string, unknown> = {
    borrowerType: "corporation",
    borrowerId: corp._id,
    status: { $in: ["pending", "current", "arrears", "defaulted"] },
  };
  if (excludeLoanId) {
    loanFilter._id = { $ne: excludeLoanId };
  }

  const [issuedBonds, corpLoans, sectors, centralBanks, fxByCurrency, marketMode] =
    await Promise.all([
      bondsCollection(db)
        .find(
          { issuerId: corp._id, issuerType: { $ne: "sovereign" }, matured: false },
          { projection: { totalIssued: 1, currencyCode: 1, couponRate: 1 } }
        )
        .toArray(),
      bankLoansCollection<Pick<BankLoan, "outstanding" | "currency">>(db)
        .find(loanFilter)
        .project({ outstanding: 1, currency: 1 })
        .toArray(),
      corporateSectorsCollection(db)
        .find({ corporationId: corp._id }, { projection: collateralProjection })
        .toArray(),
      centralBanksCollection(db)
        .find({}, { projection: { _id: 1, countryId: 1, primeRate: 1 } })
        .toArray(),
      loadFxRatesByCurrency(db),
      getMarketSystemModeForDb(db),
    ]);

  const loanFxRate = fxByCurrency.get(loanCurrency) ?? 1;
  const corpCurrency = resolveCorpLiquidCurrencyCode(corp);
  const corpFxRate = corpCurrency ? (fxByCurrency.get(corpCurrency) ?? 1) : 1;

  // 1. Bond issuer interest per turn (waived for national enterprises)
  const bondInterestAnchor = corp.countryOwnerId
    ? 0
    : perTurnIssuerBondInterestExpense(issuedBonds, fxByCurrency);

  // 2. IMF bailout facility payment per turn (if active)
  const incomeAnchor = corpCapitalToAnchor(incomePerTurnLocal, loanCurrency, loanFxRate);
  const imfPaymentAnchor = imfFacilityPaymentAnchorPerTurn(corp, incomeAnchor, "cash");

  const otherDebtServicePerTurn = anchorToCorpCapital(
    bondInterestAnchor + imfPaymentAnchor,
    loanCurrency,
    loanFxRate
  );

  // 3. Balance-sheet assets & existing debt for Cap 4 (credit-tiered equity multiple)
  const primeRateByCountry = new Map<string, number>();
  for (const cb of centralBanks) {
    if (cb.countryId && typeof cb.primeRate === "number" && Number.isFinite(cb.primeRate)) {
      primeRateByCountry.set(cb.countryId, cb.primeRate);
    }
  }

  const liquidCapitalAnchor = corpCapitalToAnchor(
    corp.liquidCapital ?? 0,
    corpCurrency,
    corpFxRate
  );
  const exitEquity = await loadCorpExitEquityAnchor(db, {
    liquidCapitalAnchor,
    sectors,
    corporationId: corp._id,
    corp,
    fxByCurrency,
    primeRateByCountry,
    plantsEnabled: marketAtLeast(marketMode, "plants"),
    currentTurn,
  });

  const bondDebtAnchor = sumBondPrincipalAnchor(issuedBonds, fxByCurrency);
  const bankLoanDebtAnchor = corpLoans.reduce((sum, loan) => {
    if (!(loan.outstanding > 0)) return sum;
    return (
      sum +
      corpCapitalToAnchor(loan.outstanding, loan.currency, fxByCurrency.get(loan.currency) ?? 1)
    );
  }, 0);
  const imfDebtAnchor =
    corp.imfBailoutActive === true ? Math.max(0, corp.imfFacilityPrincipalOutstanding ?? 0) : 0;

  const existingTotalDebtAnchor = bondDebtAnchor + bankLoanDebtAnchor + imfDebtAnchor;
  const netBookEquityAnchor = Math.max(0, exitEquity.exitEquityAnchor - existingTotalDebtAnchor);

  const netBookEquity = anchorToCorpCapital(netBookEquityAnchor, loanCurrency, loanFxRate);
  const existingTotalDebt = anchorToCorpCapital(existingTotalDebtAnchor, loanCurrency, loanFxRate);
  const equityCap = maxPrincipalFromEquity({
    netBookEquity,
    existingTotalDebt,
    creditRating: corp.creditRatingSnapshot,
  });

  return {
    otherDebtServicePerTurn,
    netBookEquity,
    existingTotalDebt,
    equityCap,
  };
}
