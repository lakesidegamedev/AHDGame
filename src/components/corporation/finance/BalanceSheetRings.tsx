import { RingChart } from "../ledger/RingChart";
import { type LedgerSegment, SERIES_ORDER } from "../ledger/seriesColours";
import type { BalanceSheet } from "../CorporationPageTypes";

/**
 * The asset and claim rings for the balance sheet. Asset segments are the
 * components the server sums into totalAssets, so the ring adds up to the
 * displayed total; bank equity and escrow are not part of that sum.
 */
export function balanceSheetSegments(
  sheet: BalanceSheet,
  fmt: (n: number) => string
): { assets: LedgerSegment[]; claims: LedgerSegment[] } {
  const a = sheet.assets;
  const assetLines: Array<[string, string, number | undefined]> = [
    ["sector", "Sector NPV", a.totalSectorNPV],
    ["cash", "Cash", a.cashOnHand],
    ["bank-valuation", "Bank valuation", a.bankValuation],
    ["bank-npv", "Banking NPV", a.bankNPV],
    ["stock", "Stock holdings", a.stockHoldingsValue],
    ["bond", "Bond holdings", a.bondHoldingsValue],
    ["fund", "Index fund holdings", a.fundHoldingsValue],
    ["imf", "IMF facility loans", a.imfFacilityReceivablesValue],
    ["construction", "Under construction", a.constructionInProgressValue],
    ["tech", "Technology", a.techAssetValue],
    ["other", "Other estimated assets", a.otherAssetValue],
  ];
  const assets = assetLines
    .filter((line): line is [string, string, number] => isPositive(line[2]))
    .sort((x, y) => y[2] - x[2])
    .map(([key, label, value], i) => ({
      key,
      label,
      value,
      display: fmt(value),
      tone: SERIES_ORDER[i % SERIES_ORDER.length],
    }));

  const { totalDebt, bondCount, bankLoanCount, debtBreakdown } = sheet.liabilities;
  const claims: LedgerSegment[] = [];
  if (isPositive(sheet.equity.bookValue)) {
    claims.push({
      key: "book",
      label: "Book value",
      value: sheet.equity.bookValue,
      display: fmt(sheet.equity.bookValue),
      tone: "success",
    });
  }
  if (isPositive(totalDebt)) {
    const bondsVal = debtBreakdown?.bonds ?? 0;
    const loansVal = debtBreakdown?.loans ?? 0;
    const arrearsVal = debtBreakdown?.arrears ?? 0;
    const imfVal = debtBreakdown?.imf ?? 0;
    const hasSplit = debtBreakdown !== undefined && bondsVal + loansVal + arrearsVal + imfVal > 0;

    if (hasSplit) {
      if (isPositive(bondsVal)) {
        claims.push({
          key: "bond-debt",
          label: `Bond debt, ${bondCount} ${bondCount === 1 ? "issue" : "issues"}`,
          value: bondsVal,
          display: fmt(bondsVal),
          tone: "error",
        });
      }
      if (isPositive(loansVal)) {
        claims.push({
          key: "bank-loans",
          label:
            typeof bankLoanCount === "number" && bankLoanCount > 0
              ? `Bank loans, ${bankLoanCount} ${bankLoanCount === 1 ? "loan" : "loans"}`
              : "Bank loans",
          value: loansVal,
          display: fmt(loansVal),
          tone: "gold",
        });
      }
      if (isPositive(arrearsVal)) {
        claims.push({
          key: "payables",
          label: "Operating and tax payables",
          value: arrearsVal,
          display: fmt(arrearsVal),
          tone: "muted",
        });
      }
      if (isPositive(imfVal)) {
        claims.push({
          key: "imf-debt",
          label: "IMF facility principal",
          value: imfVal,
          display: fmt(imfVal),
          tone: "info",
        });
      }
    } else {
      claims.push({
        key: "debt",
        label:
          bondCount > 0
            ? `Bond debt, ${bondCount} ${bondCount === 1 ? "issue" : "issues"}`
            : "Outstanding debt",
        value: totalDebt,
        display: fmt(totalDebt),
        tone: "error",
      });
    }
  }
  return { assets, claims };
}

function isPositive(n: number | undefined): n is number {
  return typeof n === "number" && Number.isFinite(n) && n > 0;
}

/** What the corporation owns, beside who has a claim on it. */
export function BalanceSheetRings({
  sheet,
  fmt,
  fmtCompact,
  currency,
}: {
  sheet: BalanceSheet;
  /** Exact amount with its currency, for the legend rows and accessible labels. */
  fmt: (n: number) => string;
  /** Short amount for the fixed-size ring centres, e.g. "24.98T". */
  fmtCompact: (n: number) => string;
  /** Currency code shown under each ring centre figure. */
  currency: string;
}) {
  const { assets, claims } = balanceSheetSegments(sheet, fmt);
  const debt = sheet.liabilities.totalDebt;
  return (
    <div className="grid gap-6 sm:grid-cols-2">
      <RingChart
        segments={assets}
        label={`Assets, total ${fmt(sheet.assets.totalAssets)}`}
        centreLabel="Total"
        centreValue={fmtCompact(sheet.assets.totalAssets)}
        centreSub={currency}
      />
      <div className="min-w-0">
        <RingChart
          segments={claims}
          label={`Liabilities and equity, book value ${fmt(sheet.equity.bookValue)}`}
          centreLabel="Book value"
          centreValue={fmtCompact(sheet.equity.bookValue)}
          centreSub={currency}
        />
        <p className="mt-2 flex items-center justify-between gap-2 text-body-sm">
          {isPositive(debt) ? (
            <>
              <span className="text-muted">Total liabilities</span>
              <span
                className="font-mono font-semibold tabular-nums text-foreground"
                title={fmt(debt)}
              >
                {fmtCompact(debt)} {currency}
              </span>
            </>
          ) : (
            <span className="text-muted">No outstanding debt</span>
          )}
        </p>
      </div>
    </div>
  );
}
