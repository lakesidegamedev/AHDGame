"use client";

import { useState } from "react";
import Link from "next/link";
import { scaleMoney } from "@/lib/constants/moneyTimescale";
import { formatCompactAmount, formatCount, formatScore } from "@/lib/ui/numbers";
import { resolveCorpDisplayCurrency } from "@/lib/corporations/resolveCorpDisplayCurrency";
import type {
  BalanceSheet,
  BondInfo,
  CorporationDetail,
  FinancialFogMeta,
} from "../CorporationPageTypes";
import { BalanceSheetRings } from "./BalanceSheetRings";
import { valuation } from "../financials/financialsModel";
import {
  DenseSection,
  KVList,
  KVRow,
  SmallButton,
  StatementGroup,
  StatementLine,
  StatementTable,
  TableScroll,
  Td,
  Th,
} from "../dense/DenseKit";

const NPV_PAGE_SIZE = 10;

export interface BalanceSheetViewProps {
  corporation: CorporationDetail;
  balanceSheet: BalanceSheet;
  bondInfo: BondInfo | null;
  corpId: string;
  fogged: boolean;
  lastQ: FinancialFogMeta["lastQuarterly"] | undefined;
  creditRating?: string;
  creditScore?: number;
  fmtRaw: (local: number) => string;
}

/** Balance sheet statement, valuation summary, and paginated Sector NPV breakdown. */
export function BalanceSheetView({
  corporation,
  balanceSheet,
  bondInfo,
  corpId,
  fogged,
  lastQ,
  creditRating,
  creditScore,
  fmtRaw,
}: BalanceSheetViewProps) {
  const [npvPage, setNpvPage] = useState(0);
  const npvRows = balanceSheet.assets.sectorNPVs ?? [];
  const npvPages = Math.max(1, Math.ceil(npvRows.length / NPV_PAGE_SIZE));
  const npvSlice = npvRows.slice(npvPage * NPV_PAGE_SIZE, (npvPage + 1) * NPV_PAGE_SIZE);
  const currency = resolveCorpDisplayCurrency(corporation) ?? "₳";
  const fmt = (amount: number) => `${fogged ? "~" : ""}${formatCount(amount)} ${currency}`;
  const fmtCompact = (amount: number) => `${fogged ? "~" : ""}${formatCompactAmount(amount)}`;
  const escrow = corporation.shareEscrowBalance ?? 0;
  const bankEquity = balanceSheet.assets.bankEquity;
  const funds = balanceSheet.assets.heldFunds ?? [];
  const signedRows =
    balanceSheet.assets.cashOnHand < 0 ||
    (balanceSheet.assets.bankValuation ?? 0) < 0 ||
    (balanceSheet.assets.otherAssetValue ?? 0) < 0 ||
    balanceSheet.equity.bookValue < 0;

  return (
    <div className="grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_340px]">
      <DenseSection
        title={fogged ? "Balance sheet (estimate)" : "Balance sheet"}
        actions={
          !corporation.countryOwnerId ? (
            <Link
              href={`/portfolio/corporation/${corpId}`}
              className="text-body-sm text-foreground underline decoration-card-border underline-offset-2 hover:decoration-foreground"
            >
              Investment portfolio
            </Link>
          ) : undefined
        }
      >
        {!signedRows && (
          <BalanceSheetRings
            sheet={balanceSheet}
            fmt={fmt}
            fmtCompact={fmtCompact}
            currency={currency}
          />
        )}
        <details
          open={signedRows || undefined}
          className="group mt-5 border-t border-card-border pt-3"
        >
          <summary className="cursor-pointer list-none text-body-sm font-semibold text-muted hover:text-foreground [&::-webkit-details-marker]:hidden">
            <span className="group-open:hidden">Every line</span>
            <span className="hidden group-open:inline">Hide lines</span>
          </summary>
          <div className="mt-3">
            <StatementTable>
              <StatementGroup>Assets</StatementGroup>
              <StatementLine
                indent
                label="Cash"
                amount={fmt(balanceSheet.assets.cashOnHand)}
                note={
                  fogged && lastQ?.liquidCapital != null
                    ? `last report ${formatCount(lastQ.liquidCapital)} ${currency}`
                    : undefined
                }
              />
              {(balanceSheet.assets.operatingReserveBalance ?? 0) > 0 && (
                <StatementLine
                  indent
                  label="Operating reserve"
                  amount={fmt(balanceSheet.assets.operatingReserveBalance!)}
                />
              )}
              {balanceSheet.assets.bankValuation != null && (
                <StatementLine
                  indent
                  label="Bank valuation"
                  amount={fmt(balanceSheet.assets.bankValuation)}
                  note="75% of book equity"
                  title="The corporate valuation recognizes 75% of the bank's residual equity. Deposits belong to the bank."
                />
              )}
              {(balanceSheet.assets.bankNPV ?? 0) !== 0 && (
                <StatementLine
                  indent
                  label="Banking NPV"
                  amount={fmt(balanceSheet.assets.bankNPV ?? 0)}
                />
              )}
              <StatementLine
                indent
                label="Sector NPV"
                amount={fmt(balanceSheet.assets.totalSectorNPV)}
                note={`${npvRows.length} sector${npvRows.length === 1 ? "" : "s"}, average of recent turns`}
                title="What each site is worth in the share price: its average profit over the last few turns, discounted at 15% a year, or what its plants cost if that is more."
              />
              {(balanceSheet.assets.constructionInProgressValue ?? 0) > 0 && (
                <StatementLine
                  indent
                  label="Under construction"
                  amount={fmt(balanceSheet.assets.constructionInProgressValue ?? 0)}
                  note="paid for, not finished"
                />
              )}
              {balanceSheet.assets.stockHoldingsValue > 0 && (
                <StatementLine
                  indent
                  label="Stock holdings"
                  amount={fmt(balanceSheet.assets.stockHoldingsValue)}
                  note="at market price"
                />
              )}
              {balanceSheet.assets.bondHoldingsValue > 0 && (
                <StatementLine
                  indent
                  label="Bond holdings"
                  amount={fmt(balanceSheet.assets.bondHoldingsValue)}
                  note="at market price"
                />
              )}
              {(balanceSheet.assets.fundHoldingsValue ?? 0) > 0 && (
                <StatementLine
                  indent
                  label="Index fund holdings"
                  amount={fmt(balanceSheet.assets.fundHoldingsValue ?? 0)}
                  note="at current fund NAV"
                />
              )}
              {(balanceSheet.assets.imfFacilityReceivablesValue ?? 0) > 0 && (
                <StatementLine
                  indent
                  label="IMF facility loans"
                  amount={fmt(balanceSheet.assets.imfFacilityReceivablesValue)}
                />
              )}
              {balanceSheet.assets.techAssetValue > 0 && (
                <StatementLine
                  indent
                  label="Technology"
                  amount={fmt(balanceSheet.assets.techAssetValue)}
                  note="unlocked tech nodes, older decades discounted"
                />
              )}
              {balanceSheet.assets.otherAssetValue != null &&
                balanceSheet.assets.otherAssetValue !== 0 && (
                  <StatementLine
                    indent
                    label="Other estimated assets"
                    amount={fmt(balanceSheet.assets.otherAssetValue)}
                  />
                )}
              <StatementLine
                strong
                label="Total assets"
                amount={fmt(balanceSheet.assets.totalAssets)}
              />

              <StatementGroup>Liabilities</StatementGroup>
              {balanceSheet.liabilities.totalDebt > 0 ? (
                <>
                  {!balanceSheet.liabilities.debtBreakdown &&
                    balanceSheet.liabilities.bondCount === 0 && (
                      <StatementLine
                        indent
                        label="Outstanding debt"
                        amount={fmt(balanceSheet.liabilities.totalDebt)}
                      />
                    )}
                  {(balanceSheet.liabilities.bondCount > 0 ||
                    (balanceSheet.liabilities.debtBreakdown?.bonds ?? 0) > 0) && (
                    <StatementLine
                      indent
                      label={`Bond debt, ${balanceSheet.liabilities.bondCount} issue${balanceSheet.liabilities.bondCount === 1 ? "" : "s"}`}
                      amount={fmt(
                        balanceSheet.liabilities.debtBreakdown?.bonds ??
                          balanceSheet.liabilities.totalDebt
                      )}
                      note={`interest ${fmt(scaleMoney(balanceSheet.liabilities.dailyInterestCost, "turn"))} a turn`}
                    />
                  )}
                  {Object.entries(balanceSheet.liabilities.debtBreakdown ?? {})
                    .filter(([key, value]) => key !== "bonds" && value > 0)
                    .map(([key, value]) => {
                      const loanCount = balanceSheet.liabilities.bankLoanCount ?? 0;
                      const loanTurnPayment = scaleMoney(
                        (balanceSheet.liabilities.dailyBankLoanInterestCost ?? 0) +
                          (balanceSheet.liabilities.dailyBankLoanPrincipalCost ?? 0),
                        "turn"
                      );
                      return (
                        <StatementLine
                          key={key}
                          indent
                          label={
                            key === "loans"
                              ? loanCount > 0
                                ? `Bank loans, ${loanCount} ${loanCount === 1 ? "loan" : "loans"}`
                                : "Bank loans"
                              : key === "arrears"
                                ? "Operating and tax payables"
                                : "IMF facility principal"
                          }
                          amount={fmt(value)}
                          note={
                            key === "loans" && loanTurnPayment > 0
                              ? `payment ${fmt(loanTurnPayment)} a turn (P+I)`
                              : undefined
                          }
                        />
                      );
                    })}
                  <StatementLine
                    strong
                    label="Total liabilities"
                    amount={fmt(balanceSheet.liabilities.totalDebt)}
                  />
                </>
              ) : (
                <StatementLine indent label="No outstanding debt" amount={fmt(0)} />
              )}

              <StatementGroup>Equity</StatementGroup>
              <StatementLine
                strong
                label="Book value"
                amount={fmt(balanceSheet.equity.bookValue)}
                title="Assets minus liabilities: the net worth attributable to shareholders."
              />
            </StatementTable>
            {(escrow !== 0 || bankEquity != null || funds.length > 0) && (
              <div className="mt-4 border-t border-card-border pt-3">
                <h3 className="text-body-lg font-semibold">Disclosures</h3>
                <KVList>
                  {escrow !== 0 && (
                    <KVRow
                      label="Restricted share buyback escrow"
                      value={fmt(escrow)}
                      hint={
                        escrow > 0
                          ? "Reserved for shareholder sell-backs."
                          : "Buyback escrow deficit."
                      }
                    />
                  )}
                  {bankEquity != null && (
                    <KVRow
                      label="Bank book equity"
                      value={fmt(bankEquity)}
                      hint="Input to the bank valuation on the asset statement."
                    />
                  )}
                  {funds.map((holding) => (
                    <KVRow
                      key={holding.fundId}
                      label={
                        holding.slug ? (
                          <Link
                            href={`/stockmarket/global/fund/${holding.slug}`}
                            className="text-primary hover:underline"
                          >
                            {holding.name}
                          </Link>
                        ) : (
                          holding.name
                        )
                      }
                      value={`${formatCount(holding.units)} units`}
                    />
                  ))}
                </KVList>
              </div>
            )}
          </div>
        </details>
      </DenseSection>

      <aside className="min-w-0 space-y-6">
        <DenseSection title="Valuation">
          <KVList>
            <KVRow label="Market cap" value={fmtRaw(balanceSheet.equity.marketCapitalization)} />
            {(() => {
              const v = valuation(
                balanceSheet.equity.marketCapitalization,
                balanceSheet.equity.bookValue
              );
              return (
                <KVRow
                  label="Price to book"
                  value={v.ratio > 0 ? `${formatScore(v.ratio, 2)}x` : "N/A"}
                  hint={v.ratio > 0 ? v.label.toLowerCase() : undefined}
                  title="Above 1 the market values the corporation above its book value."
                />
              );
            })()}
            {creditRating && bondInfo && bondInfo.totalDebt > 0 && (
              <KVRow
                label="Leverage rating"
                title="Measures debt load and the ability to service it, not profitability: a company with no debt rates AAA."
                value={creditRating}
                hint={creditScore != null ? `${creditScore}/100` : undefined}
              />
            )}
          </KVList>
        </DenseSection>

        {npvRows.length > 0 && (
          <DenseSection
            title="Sector NPV"
            actions={
              npvPages > 1 ? (
                <>
                  <SmallButton
                    onClick={() => setNpvPage((p) => Math.max(0, p - 1))}
                    disabled={npvPage === 0}
                  >
                    Prev
                  </SmallButton>
                  <span className="font-mono text-body-sm text-muted">
                    {npvPage + 1}/{npvPages}
                  </span>
                  <SmallButton
                    onClick={() => setNpvPage((p) => Math.min(npvPages - 1, p + 1))}
                    disabled={npvPage >= npvPages - 1}
                  >
                    Next
                  </SmallButton>
                </>
              ) : undefined
            }
          >
            <TableScroll>
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <Th>Region</Th>
                    <Th
                      align="right"
                      title="The outside-sales earnings basis used for valuation. Internal site allocations are excluded."
                    >
                      Outside-sales margin
                    </Th>
                    <Th align="right">NPV</Th>
                  </tr>
                </thead>
                <tbody>
                  {npvSlice.map((row) => {
                    const margin = row.effectiveProfitMargin;
                    return (
                      <tr key={row.sectorId} className="hover:bg-card-elevated/40">
                        <Td className="max-w-[10rem] truncate">
                          <Link
                            href={`/corporation/${corpId}/sector/${row.sectorId}`}
                            className="text-foreground hover:underline"
                          >
                            {row.stateName}
                          </Link>
                        </Td>
                        <Td align="right" className={margin <= 0 ? "text-error" : "text-muted"}>
                          {margin}%
                        </Td>
                        <Td
                          align="right"
                          className={row.npv > 0 ? "text-foreground" : "text-muted"}
                          title={
                            row.npv === 0 ? "Zero because the margin is zero or less." : undefined
                          }
                        >
                          {fmt(row.npv)}
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableScroll>
          </DenseSection>
        )}
      </aside>
    </div>
  );
}
