import { namedLoanInstalment } from "@/lib/banking/rules/loans";
import { corporateLiabilityTotal } from "@/lib/corporations/rules/liabilities";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { corporateCashArrearsAnchor } from "@/lib/bonds/corporateCredit";
import { resolveCorpLiquidCurrencyCode } from "@/lib/currency/corporationCapital";
import { restateHistoryFinancials } from "@/lib/corporations/rules/historyCurrency";
import { loadReservedPositionsPlacedBy } from "@/lib/corporations/reservedCorporateHoldings";
import { loadCorporationFundPortfolio } from "@/lib/indexFunds/corporationPortfolio";
import { ObjectId, type Db } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import type { Corporation, Shareholder } from "@/lib/db/types/corporation";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { bondAccruesCoupon, perTurnCouponPayment } from "@/lib/constants/bonds";
import { getBondIssuerDisplayName } from "@/lib/bonds/sovereign";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import {
  corpCapitalToAnchor,
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
  loadValuationFxRates,
} from "@/lib/currency/corporationCapital";
import { TURNS_PER_DAY } from "@/lib/constants/corporations";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { getPublicShareQuote } from "@/lib/corporations/marketQuote";
import {
  findImfFacilityReceivablesForLender,
  type ImfFacilityReceivableRow,
} from "@/lib/corporations/imfPortfolioReceivables";
import {
  anchorPerTurnToFinancialDaily,
  imfFacilityPaymentAnchorPerTurn,
  sumImfLenderReceiptsAnchorPerTurnForReceivables,
} from "@/lib/imf/imfFacilityFinancials";
import { lastTurnSupplyAgreementCash } from "@/lib/corporations/supplyAgreementCash";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";
import { supplyAgreementsCollection } from "@/lib/db/repositories/supplyAgreements";

export interface LatestCorpIncomeRow {
  income?: number;
  revenue?: number;
  bondCouponFxFees?: number;
  settledBondCouponIncome?: number;
  settledBondInterestPaid?: number;
  settledBankLoanInterestPaid?: number;
  settledImfInterestPaid?: number;
  settledImfInterestReceived?: number;
  settledImfPrincipalPaid?: number;
  settledImfPrincipalReceived?: number;
  imfSettlementUnavailable?: boolean;
  currencyCode?: string;
  fxRateAtWrite?: number;
  turn?: number;
  dividendIncomeReceived?: number;
  perTurnBondCouponIncome?: number;
  perTurnBondInterestExpense?: number;
  perTurnBondDragOnNetIncome?: number;
  dividendPaidPerTurn?: number;
}

export interface HeldBondSummary {
  bondId: string;
  issuerName: string;
  currencyCode: CurrencyCode | undefined;
  units: number;
  couponRate: number;
  marketPrice: number;
  turnsRemaining: number;
  currentValue: number;
  currentValueAnchor: number;
  dailyIncome: number;
  dailyIncomeAnchor: number;
}

export type ImfReceivableView = ImfFacilityReceivableRow;

export interface PortfolioHoldings {
  outstandingBonds: Bond[];
  heldBondsSummary: HeldBondSummary[];
  totalBondHoldingsValue: number;
  dailyCouponIncome: number;
  totalStockHoldingsValue: number;
  totalFundHoldingsValue?: number;
  heldFunds?: Awaited<ReturnType<typeof loadCorporationFundPortfolio>>["holdings"];
  imfReceivableRows: ImfReceivableView[];
  imfReceivablesPrincipal: number;
  imfLenderReceiptsAnchor: number;
  latestCorpIncomeRow: LatestCorpIncomeRow | null;
  historicalIncomeUnavailable?: boolean;
  turnIncomeForImf: number;
  dividendIncomeReceivedDaily: number;
  imfFacilityInterestPaidDaily: number;
  imfFacilityInterestReceivedDaily: number;
  totalDebtAnchor: number;
  debtBreakdownAnchor?: Record<string, number>;
  annualInterestAnchor: number;
  dailyInterestAnchor: number;
  dailyBankLoanInterestAnchor?: number;
  dailyBankLoanPrincipalAnchor?: number;
  activeBankLoanCount?: number;
  supplyAgreementSettlementDaily: number;
  supplyAgreementUnpaidAnchor: number;
}

/**
 * Bonds, portfolio holdings, and corp-income reads for the detail view.
 *
 * Held-bond values and held-corp stock values are anchor-denominated through
 * the valuation FX map (displayed and ranked values); the corp's own
 * outstanding-debt anchors use the page FX map. Both maps are preserved
 * exactly as the inline code resolved them.
 */
export async function loadPortfolioHoldings(
  db: Db,
  corporation: Corporation,
  currentTurn: number,
  fxByCurrency: Map<CurrencyCode, number>,
  options?: {
    valuationFxByCurrency?: Map<CurrencyCode, number>;
    reservedPlaced?: Awaited<ReturnType<typeof loadReservedPositionsPlacedBy>>;
  }
): Promise<PortfolioHoldings> {
  const [outstandingBonds, heldBondsRaw, portfolioFxByCurrency, fundPortfolio, reserved] =
    await Promise.all([
      bondsCollection(db)
        .find(
          { corporationId: corporation._id, matured: false },
          {
            projection: {
              _id: 1,
              corporationId: 1,
              totalIssued: 1,
              couponRate: 1,
              currencyCode: 1,
              countryId: 1,
              matured: 1,
              defaulted: 1,
            },
          }
        )
        .toArray(),
      bondsCollection(db)
        .find(
          { "holders.corporationId": corporation._id, matured: false },
          {
            projection: {
              _id: 1,
              corporationId: 1,
              issuerType: 1,
              issuerName: 1,
              countryId: 1,
              currencyCode: 1,
              couponRate: 1,
              marketPrice: 1,
              maturityTurn: 1,
              defaulted: 1,
              holders: { $elemMatch: { corporationId: corporation._id } },
            },
          }
        )
        .toArray(),
      options?.valuationFxByCurrency
        ? Promise.resolve(options.valuationFxByCurrency)
        : loadValuationFxRates(db),
      loadCorporationFundPortfolio(db, corporation._id),
      options?.reservedPlaced
        ? Promise.resolve(options.reservedPlaced)
        : loadReservedPositionsPlacedBy(db, corporation._id),
    ]);

  const heldBondIssuerCorpIds = [
    ...new Set(heldBondsRaw.filter((b) => b.corporationId).map((b) => b.corporationId.toString())),
  ];
  const heldBondIssuerCorps =
    heldBondIssuerCorpIds.length > 0
      ? await corporationsCollection(db)
          .find(
            { _id: { $in: heldBondIssuerCorpIds.map((id) => new ObjectId(id)) } },
            { projection: { _id: 1, name: 1 } }
          )
          .toArray()
      : [];
  const heldBondIssuerMap = new Map(heldBondIssuerCorps.map((c) => [c._id.toString(), c.name]));

  const GAME_DAYS_PER_YEAR_RATIO = TURNS_PER_YEAR / TURNS_PER_DAY;
  const heldBondsSummary: HeldBondSummary[] = heldBondsRaw.map((bond) => {
    // `holders` is required by the Bond type, but legacy rows can arrive without it;
    // an unguarded `.find` throws. A bond with no holder rows contributes nothing.
    const holding = (bond.holders ?? []).find(
      (h) => h.corporationId?.toString() === corporation._id.toString()
    );
    const units = holding?.units ?? 0;
    // A defaulted bond pays no coupon, so it adds nothing to the income statement.
    const couponPerUnit = bondAccruesCoupon(bond)
      ? perTurnCouponPayment(bond.couponRate, BOND_UNIT_FACE_VALUE)
      : 0;
    const dailyIncome = couponPerUnit * units * TURNS_PER_DAY;
    const currentValue = units * BOND_UNIT_FACE_VALUE * bond.marketPrice;
    const bondCcy = (bond.currencyCode ??
      (bond.countryId && bond.countryId in COUNTRY_CURRENCY_MAP
        ? COUNTRY_CURRENCY_MAP[bond.countryId as keyof typeof COUNTRY_CURRENCY_MAP]
        : undefined)) as CurrencyCode | undefined;
    const bondRate = bondCcy ? (portfolioFxByCurrency.get(bondCcy) ?? 1) : 1;
    const currentValueAnchor = bondCcy && bondRate > 0 ? currentValue / bondRate : currentValue;
    const dailyIncomeAnchor = bondCcy && bondRate > 0 ? dailyIncome / bondRate : dailyIncome;
    const issuerName = getBondIssuerDisplayName(
      bond,
      heldBondIssuerMap.get(bond.corporationId?.toString() ?? "")
    );

    return {
      bondId: bond._id.toString(),
      issuerName,
      currencyCode: bondCcy,
      units,
      couponRate: bond.couponRate,
      marketPrice: bond.marketPrice,
      turnsRemaining: Math.max(0, bond.maturityTurn - currentTurn),
      currentValue: Math.round(currentValue),
      currentValueAnchor,
      dailyIncome: Math.round(dailyIncome),
      dailyIncomeAnchor,
    };
  });

  const totalBondHoldingsValue = heldBondsSummary.reduce((sum, b) => sum + b.currentValueAnchor, 0);
  const dailyCouponIncome = heldBondsSummary.reduce((sum, b) => sum + b.dailyIncomeAnchor, 0);

  const reservedByTarget = new Map(reserved.map((r) => [r.targetCorpId.toString(), r.shares]));
  const heldCorps = await corporationsCollection(db)
    .find({
      $or: [
        { "shareholders.corporationId": corporation._id },
        { _id: { $in: reserved.map((r) => r.targetCorpId) } },
      ],
    })
    .project({
      _id: 1,
      sharePrice: 1,
      shareholders: { $elemMatch: { corporationId: corporation._id } },
      countryId: 1,
      liquidCurrencyCode: 1,
    })
    .toArray();

  let totalStockHoldingsValue = 0;
  for (const heldCorp of heldCorps) {
    const entry = heldCorp.shareholders?.find(
      (sh: Shareholder) => sh.corporationId?.toString() === corporation._id.toString()
    );
    const shares = (entry?.shares ?? 0) + (reservedByTarget.get(heldCorp._id.toString()) ?? 0);
    if (shares > 0) {
      const sharePrice = getPublicShareQuote(heldCorp);
      const stockValueLocal = shares * sharePrice;
      const heldFxRate = fxRateForCorpFromMap(heldCorp, portfolioFxByCurrency);
      totalStockHoldingsValue += corpLiquidCapitalToAnchor(stockValueLocal, heldCorp, heldFxRate);
    }
  }

  const { receivables: imfReceivableRows, totalPrincipal: imfReceivablesPrincipal } =
    await findImfFacilityReceivablesForLender(db, corporation._id);
  const [rawCorpIncomeRow, imfLenderReceiptsAnchor] = await Promise.all([
    corporationHistoryCollection<LatestCorpIncomeRow>(db).findOne(
      { corporationId: corporation._id },
      {
        sort: { turn: -1 },
        projection: {
          income: 1,
          revenue: 1,
          bondCouponFxFees: 1,
          settledBondCouponIncome: 1,
          settledBondInterestPaid: 1,
          settledBankLoanInterestPaid: 1,
          settledImfInterestPaid: 1,
          settledImfInterestReceived: 1,
          settledImfPrincipalPaid: 1,
          settledImfPrincipalReceived: 1,
          imfSettlementUnavailable: 1,
          currencyCode: 1,
          fxRateAtWrite: 1,
          turn: 1,
          dividendIncomeReceived: 1,
          perTurnBondCouponIncome: 1,
          perTurnBondInterestExpense: 1,
          perTurnBondDragOnNetIncome: 1,
          dividendPaidPerTurn: 1,
        },
      }
    ),
    imfReceivableRows.length > 0
      ? sumImfLenderReceiptsAnchorPerTurnForReceivables(db, imfReceivableRows, "interest")
      : Promise.resolve(0),
  ]);
  const latestCorpIncomeRow = rawCorpIncomeRow
    ? restateHistoryFinancials(
        rawCorpIncomeRow,
        resolveCorpLiquidCurrencyCode(corporation),
        fxRateForCorpFromMap(corporation, fxByCurrency),
        [
          "income",
          "revenue",
          "dividendIncomeReceived",
          "perTurnBondCouponIncome",
          "perTurnBondInterestExpense",
          "perTurnBondDragOnNetIncome",
          "dividendPaidPerTurn",
          "bondCouponFxFees",
          "settledBondCouponIncome",
          "settledBondInterestPaid",
          "settledBankLoanInterestPaid",
          "settledImfInterestPaid",
          "settledImfInterestReceived",
          "settledImfPrincipalPaid",
          "settledImfPrincipalReceived",
        ]
      )
    : null;
  const turnIncomeForImf =
    typeof latestCorpIncomeRow?.income === "number"
      ? corpLiquidCapitalToAnchor(
          latestCorpIncomeRow.income,
          corporation,
          fxRateForCorpFromMap(corporation, fxByCurrency)
        )
      : 0;
  // Realized dividend income (local ccy) this corp received last turn, scaled
  // per-turn to daily to match projected `income` units. Reporting only; cash was already credited.
  const dividendIncomeReceivedDaily =
    typeof latestCorpIncomeRow?.dividendIncomeReceived === "number"
      ? Math.round(latestCorpIncomeRow.dividendIncomeReceived * TURNS_PER_DAY)
      : 0;
  const imfFacilityInterestPaidDaily =
    corporation.imfBailoutActive === true
      ? Math.round(
          anchorPerTurnToFinancialDaily(
            imfFacilityPaymentAnchorPerTurn(corporation, turnIncomeForImf, "interest")
          )
        )
      : 0;
  const imfFacilityInterestReceivedDaily =
    imfReceivableRows.length > 0
      ? Math.round(anchorPerTurnToFinancialDaily(imfLenderReceiptsAnchor))
      : 0;

  const supplySettlementTurn = latestCorpIncomeRow?.turn ?? currentTurn;
  const supplyAgreementDocs = await supplyAgreementsCollection(db)
    .find(
      {
        $or: [{ supplierCorpId: corporation._id }, { buyerCorpId: corporation._id }],
        lastDeliveryTurn: supplySettlementTurn,
      },
      {
        projection: {
          supplierCorpId: 1,
          buyerCorpId: 1,
          lastDeliveryTurn: 1,
          lastSupplierCashDelta: 1,
          lastBuyerCashDelta: 1,
          lastUnpaidSettlementAnchor: 1,
        },
      }
    )
    .toArray();
  const supplyAgreementCash = lastTurnSupplyAgreementCash({
    corpId: corporation._id.toString(),
    turn: supplySettlementTurn,
    agreements: supplyAgreementDocs,
  });
  const supplyAgreementSettlementDaily = Math.round(supplyAgreementCash.netLocal * TURNS_PER_DAY);
  const supplyAgreementUnpaidAnchor = Math.round(supplyAgreementCash.unpaidAnchor);

  const bondDebtAnchor = outstandingBonds.reduce((sum, b) => {
    const bondCcy = (b.currencyCode ??
      (b.countryId && b.countryId in COUNTRY_CURRENCY_MAP
        ? COUNTRY_CURRENCY_MAP[b.countryId as keyof typeof COUNTRY_CURRENCY_MAP]
        : undefined)) as CurrencyCode | undefined;
    const bondFxRate = bondCcy
      ? fxRateForCorpFromMap({ liquidCurrencyCode: bondCcy }, fxByCurrency)
      : 1;
    return sum + corpCapitalToAnchor(b.totalIssued, bondCcy, bondFxRate);
  }, 0);
  const loans = await bankLoansCollection(db)
    .find(
      {
        borrowerType: "corporation",
        borrowerId: corporation._id,
        status: { $in: ["current", "arrears", "defaulted"] },
        outstanding: { $gt: 0 },
      },
      {
        projection: {
          outstanding: 1,
          currency: 1,
          ratePercent: 1,
          status: 1,
          originatedTurn: 1,
          termTurns: 1,
        },
      }
    )
    .toArray();
  const loanDebtAnchor = loans.reduce(
    (sum, loan) =>
      sum +
      corpCapitalToAnchor(
        loan.outstanding,
        loan.currency,
        fxRateForCorpFromMap({ liquidCurrencyCode: loan.currency }, fxByCurrency)
      ),
    0
  );
  const arrearsAnchor = corporateCashArrearsAnchor({
    producerPayables: corporation.producerPayables?.claims,
    operatingByCurrency: corporation.operatingCashArrearsByCurrency,
    federalTaxByCountryAnchor: corporation.federalTaxArrearsAnchorByCountry,
    fxByCurrency,
  });
  const imfDebtAnchor = corporation.imfBailoutActive
    ? (corporation.imfFacilityPrincipalOutstanding ?? 0)
    : 0;
  const debtBreakdownAnchor = {
    bonds: bondDebtAnchor,
    loans: loanDebtAnchor,
    arrears: arrearsAnchor,
    imf: imfDebtAnchor,
  };
  const totalDebtAnchor = corporateLiabilityTotal(debtBreakdownAnchor);
  const annualInterestAnchor = outstandingBonds.reduce((sum, b) => {
    const bondCcy = (b.currencyCode ??
      (b.countryId && b.countryId in COUNTRY_CURRENCY_MAP
        ? COUNTRY_CURRENCY_MAP[b.countryId as keyof typeof COUNTRY_CURRENCY_MAP]
        : undefined)) as CurrencyCode | undefined;
    const bondFxRate = bondCcy
      ? fxRateForCorpFromMap({ liquidCurrencyCode: bondCcy }, fxByCurrency)
      : 1;
    return sum + corpCapitalToAnchor((b.couponRate / 100) * b.totalIssued, bondCcy, bondFxRate);
  }, 0);
  const dailyInterestAnchor = annualInterestAnchor / GAME_DAYS_PER_YEAR_RATIO;
  let dailyBankLoanInterestAnchor = 0;
  let dailyBankLoanPrincipalAnchor = 0;
  let activeBankLoanCount = 0;
  for (const loan of loans) {
    if (!["current", "arrears"].includes(loan.status)) continue;
    activeBankLoanCount += 1;
    const instalment = namedLoanInstalment(loan, currentTurn + 1);
    const loanRate = fxRateForCorpFromMap({ liquidCurrencyCode: loan.currency }, fxByCurrency);
    dailyBankLoanInterestAnchor +=
      corpCapitalToAnchor(instalment.currentInterestDue, loan.currency, loanRate) * TURNS_PER_DAY;
    dailyBankLoanPrincipalAnchor +=
      corpCapitalToAnchor(instalment.principalDue, loan.currency, loanRate) * TURNS_PER_DAY;
  }

  return {
    outstandingBonds,
    heldBondsSummary,
    totalBondHoldingsValue,
    dailyCouponIncome,
    totalStockHoldingsValue,
    totalFundHoldingsValue: fundPortfolio.valueAnchor,
    heldFunds: fundPortfolio.holdings,
    imfReceivableRows,
    imfReceivablesPrincipal,
    imfLenderReceiptsAnchor,
    latestCorpIncomeRow,
    historicalIncomeUnavailable: rawCorpIncomeRow != null && latestCorpIncomeRow == null,
    turnIncomeForImf,
    dividendIncomeReceivedDaily,
    imfFacilityInterestPaidDaily,
    imfFacilityInterestReceivedDaily,
    totalDebtAnchor,
    debtBreakdownAnchor,
    annualInterestAnchor,
    dailyInterestAnchor,
    dailyBankLoanInterestAnchor,
    dailyBankLoanPrincipalAnchor,
    activeBankLoanCount,
    supplyAgreementSettlementDaily,
    supplyAgreementUnpaidAnchor,
  };
}
