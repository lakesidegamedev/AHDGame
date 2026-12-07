"use client";

import { resolveCreditStanding } from "@/lib/corporations/creditStanding";
import { TURNS_PER_DAY } from "@/lib/constants/corporationsClient";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useCurrency } from "@/contexts/CurrencyContext";
import Link from "next/link";
import {
  MONEY_PERIODS,
  MONEY_PERIOD_FACTOR,
  MONEY_PERIOD_LABEL,
  MONEY_PERIOD_PER_LABEL,
  scaleMoney,
  type MoneyPeriod,
} from "@/lib/constants/moneyTimescale";
import type {
  CorporationDetail,
  Financials,
  BalanceSheet,
  BondInfo,
  SectorDetail,
  FinancialFogMeta,
} from "./CorporationPageTypes";
import { TaxReformNotice } from "./finance/TaxReformNotice";
import { TariffRestrictions } from "./TariffRestrictions";
import { SubsidyBenefits } from "./SubsidyBenefits";
import { GroupOverviewCard } from "./GroupOverviewCard";
import { BalanceSheetRings } from "./finance/BalanceSheetRings";
import { LastTurnReconciliation } from "./finance/LastTurnReconciliation";
import { CountryRevenueRing } from "./finance/CountryRevenueRing";
import { CountryStatement } from "./finance/CountryStatement";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";
import type { CountryId } from "@/lib/constants/countriesCore";
import {
  buildAllocation,
  cashAfterContracts,
  corpIncomeBasis,
  netMarginPct,
  valuation,
} from "./financials/financialsModel";
import {
  DenseSection,
  KVList,
  KVRow,
  Segmented,
  SmallButton,
  StatementGroup,
  StatementLine,
  StatementTable,
  TableScroll,
  Td,
  Th,
  signTone,
  useCorpMoney,
} from "./dense/DenseKit";

interface FinancialsTabProps {
  corporation: CorporationDetail;
  financials: Financials;
  balanceSheet: BalanceSheet | null;
  bondInfo: BondInfo | null;
  corpId: string;
  periodView: MoneyPeriod;
  onPeriodViewChange: (v: MoneyPeriod) => void;
  sectors: SectorDetail[];
  financialFogOfWar?: FinancialFogMeta | null;
}

type StatementView = "income" | "balance";

const PERIOD_OPTIONS = MONEY_PERIODS.map((p) => ({ value: p, label: MONEY_PERIOD_LABEL[p] }));
const VIEW_OPTIONS = [
  { value: "income" as const, label: "Income statement" },
  { value: "balance" as const, label: "Balance sheet" },
];
const NPV_PAGE_SIZE = 10;

/** Share of revenue as a figure and a thin monochrome bar. */
function MixBar({ pct }: { pct: number }) {
  return (
    <span aria-hidden className="inline-block h-1 w-16 overflow-hidden rounded-sm bg-card-elevated">
      <span
        className="block h-full bg-foreground/60"
        style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
      />
    </span>
  );
}

/**
 * The books as statements: income statement or balance sheet, line by line,
 * each figure beside its share of revenue. The page header carries price and
 * market cap, so nothing here repeats them as tiles.
 */
export default function FinancialsTab({
  corporation,
  financials,
  balanceSheet,
  bondInfo,
  corpId,
  periodView,
  onPeriodViewChange,
  sectors,
  financialFogOfWar,
}: FinancialsTabProps) {
  const money = useCorpMoney(corporation.liquidCurrencyCode, corporation.countryId);
  const { formatAmount: formatAnchor } = useCurrency();
  const constructionPaidAnchor = sectors.reduce(
    (sum, s) => sum + Math.max(0, s.constructionInProgressAnchor ?? 0),
    0
  );
  const constructionOrderedAnchor = sectors.reduce(
    (sum, s) => sum + Math.max(0, s.constructionOrderedAnchor ?? 0),
    0
  );
  const tArrears = useTranslations("corporations.arrears");
  const [view, setView] = useState<StatementView>("income");
  // "all" or a country id. A country the corporation has left falls back to All.
  const [country, setCountry] = useState("all");
  const displayCountry = useCountryDisplayName();
  // Country ids arrive from sector rows as plain strings.
  const countryName = (id: string) => displayCountry(id as CountryId);
  const [npvPage, setNpvPage] = useState(0);

  const fogged = financialFogOfWar != null;
  const est = (text: string) => (fogged ? `~${text}` : text);
  const scale = (daily: number) => scaleMoney(daily, periodView);
  const fmt = (local: number) => est(money.fmt(local));
  const fmtSigned = (local: number) => est(money.fmtSigned(local));
  /** Costs read as (x), credits as plain figures. */
  const cost = (daily: number) => {
    const v = scale(daily);
    if (v < 0) return fmt(-v);
    return est(`(${money.fmt(v)})`);
  };
  const revenue = financials.totalRevenue;
  const pctOf = (daily: number) =>
    revenue > 0 ? `${((daily / revenue) * 100).toFixed(1)}%` : null;
  const grossProfit =
    revenue -
    financials.maintenanceCosts -
    financials.laborCosts -
    financials.growthCosts -
    (financials.freightCosts ?? 0) -
    (financials.storeGoodsCost ?? 0);
  const basis = corpIncomeBasis(financials);
  const settlement = financials.supplyAgreementSettlementDaily ?? 0;
  const unpaidSettlement = financials.supplyAgreementUnpaidAnchor ?? 0;
  const hasContracts = Math.abs(settlement) > 0 || unpaidSettlement > 0;

  // Cost mix, largest first, from the same reconciling allocation the engine
  // books against (an "Other" row appears if the lines fail to add up).
  // Monochrome bars: the order and the figures carry the information.
  const costMix = [...buildAllocation(financials, periodView).segments].sort(
    (a, b) => b.value - a.value
  );
  const netMargin = netMarginPct(financials);

  const creditStanding = resolveCreditStanding(corporation, bondInfo?.creditRating);
  const creditRating = creditStanding.rating ?? undefined;
  const creditScore = creditStanding.composite ?? undefined;

  const federalByCountry = Object.entries(financials.federalTaxByCountry ?? {})
    .filter(([, amt]) => amt > 0)
    .sort((a, b) => b[1] - a[1]);
  const federalTitle =
    federalByCountry.length > 0
      ? `Federal tax by country (${MONEY_PERIOD_PER_LABEL[periodView]}): ${federalByCountry
          .map(([country, amt]) => `${country} ${money.fmt(amt * MONEY_PERIOD_FACTOR[periodView])}`)
          .join(", ")}. Each sector pays its country's federal rate on its share of income.${
          (financials.bondCouponFederalTax ?? 0) > 0
            ? " Includes tax on bond coupon income at the home country's rate."
            : ""
        }`
      : "Federal corporate income tax on profitable sectors.";

  const countryRows = financials.byCountry ?? [];
  const showCountries = countryRows.length >= 2;
  const selectedCountry =
    showCountries && country !== "all"
      ? (countryRows.find((r) => r.countryId === country) ?? null)
      : null;

  const operatingCountries = [...new Set(sectors.map((s) => s.countryId ?? corporation.countryId))];
  const hasForeignOperations = operatingCountries.some((c) => c !== corporation.countryId);

  const npvRows = balanceSheet?.assets.sectorNPVs ?? [];
  const npvPages = Math.max(1, Math.ceil(npvRows.length / NPV_PAGE_SIZE));
  const npvSlice = npvRows.slice(npvPage * NPV_PAGE_SIZE, (npvPage + 1) * NPV_PAGE_SIZE);

  const lastQ = financialFogOfWar?.lastQuarterly;

  return (
    <div className="space-y-6">
      <TaxReformNotice corporation={corporation} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented ariaLabel="Statement" options={VIEW_OPTIONS} value={view} onChange={setView} />
        <Segmented
          ariaLabel="Money period"
          options={PERIOD_OPTIONS}
          value={periodView}
          onChange={onPeriodViewChange}
        />
      </div>

      {fogged && (
        <p
          role="note"
          data-testid="fog-estimate-label"
          className="rounded border border-warning/40 bg-warning/10 px-3 py-2 text-body font-medium text-warning"
        >
          Estimate from the last quarterly report, within about{" "}
          {Math.round((financialFogOfWar?.maxDeviation ?? 0.1) * 100)}%. Not the live books.
        </p>
      )}

      {!fogged && financials.arrears && (
        <DenseSection
          title={tArrears("title")}
          meta={tArrears("turn", { turn: financials.arrears.turn })}
        >
          <KVList>
            <KVRow label={tArrears("paid")} value={money.fmt(financials.arrears.paidLastTurn)} />
            <KVRow label={tArrears("remaining")} value={money.fmt(financials.arrears.remaining)} />
          </KVList>
          <p className="mt-2 text-body-sm text-muted">{tArrears("explanation")}</p>
        </DenseSection>
      )}

      {!fogged && view === "income" && financials.lastTurnReconciliation && (
        <LastTurnReconciliation
          data={financials.lastTurnReconciliation}
          fmt={money.fmt}
          fmtSigned={money.fmtSigned}
        />
      )}

      {fogged && financialFogOfWar && (
        <DenseSection
          title="Estimates"
          meta={
            financialFogOfWar.fogSourceTurn != null
              ? `from the turn ${financialFogOfWar.fogSourceTurn} report, within ±${Math.round(financialFogOfWar.maxDeviation * 100)}%`
              : "no quarterly report on record yet"
          }
        >
          <p className="py-1 text-body-sm text-muted">
            You are not an insider, so figures marked ~ are estimates. The CEO and the controlling
            parent see the live books.
          </p>
          {lastQ && (
            <table className="w-full max-w-lg border-collapse">
              <thead>
                <tr>
                  <Th />
                  <Th align="right">Last report</Th>
                  <Th align="right">Estimate now</Th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <Td className="text-muted">Revenue</Td>
                  <Td align="right">
                    {lastQ.revenue != null
                      ? money.fmt(scale(lastQ.revenue * TURNS_PER_DAY))
                      : "n/a"}
                  </Td>
                  <Td align="right">~{money.fmt(scale(revenue))}</Td>
                </tr>
                <tr>
                  <Td
                    className="text-muted"
                    title="Operating costs plus bond interest. Tax is not included."
                  >
                    Total costs
                  </Td>
                  <Td align="right">
                    {lastQ.totalCosts != null
                      ? `(${money.fmt(scale(lastQ.totalCosts * TURNS_PER_DAY))})`
                      : "n/a"}
                  </Td>
                  <Td align="right">~({money.fmt(scale(financials.totalCosts))})</Td>
                </tr>
                <tr>
                  <Td className="text-muted">Net income</Td>
                  <Td align="right" className={signTone(lastQ.income)}>
                    {lastQ.income != null
                      ? money.fmtSigned(scale(lastQ.income * TURNS_PER_DAY))
                      : "n/a"}
                  </Td>
                  <Td align="right" className={signTone(financials.income)}>
                    ~{money.fmtSigned(scale(financials.income))}
                  </Td>
                </tr>
              </tbody>
            </table>
          )}
        </DenseSection>
      )}

      {view === "income" && (
        <div className="grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_300px]">
          <DenseSection
            title={fogged ? "Income statement (estimate)" : "Income statement"}
            meta={MONEY_PERIOD_PER_LABEL[periodView]}
            actions={
              showCountries ? (
                <label className="flex items-center gap-1.5 text-body-sm text-muted">
                  Country
                  <select
                    aria-label="Country"
                    value={selectedCountry ? selectedCountry.countryId : "all"}
                    onChange={(e) => setCountry(e.target.value)}
                    className="h-7 rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm text-foreground focus:border-foreground focus:outline-none"
                  >
                    <option value="all">All</option>
                    {countryRows.map((r) => (
                      <option key={r.countryId} value={r.countryId}>
                        {countryName(r.countryId)}
                      </option>
                    ))}
                  </select>
                </label>
              ) : undefined
            }
          >
            {selectedCountry ? (
              <CountryStatement
                row={selectedCountry}
                name={countryName(selectedCountry.countryId)}
                money={(daily) => fmt(scale(daily))}
                cost={cost}
                signed={(daily) => fmtSigned(scale(daily))}
              />
            ) : (
              <>
                {showCountries && (
                  <CountryRevenueRing
                    rows={countryRows}
                    countryName={countryName}
                    money={(daily) => fmt(scale(daily))}
                    signed={(daily) => fmtSigned(scale(daily))}
                    onSelect={setCountry}
                  />
                )}
                <p className="py-2 text-body-sm text-muted">
                  Forecast figures use today&apos;s sectors and budgets, so they describe the next
                  turn. The last recorded turn is shown separately and can differ after changes to
                  capacity, production or spending.
                </p>
                <StatementTable>
                  <StatementGroup>Forecast, next turn</StatementGroup>
                  <StatementLine
                    strong
                    label="Gross revenue"
                    amount={fmt(scale(revenue))}
                    pct={revenue > 0 ? "100%" : null}
                    note={`${financials.growthRateIsRealized ? "Grew" : "Growing"} ${(financials.currentGrowthRate ?? 0).toFixed(2)}%${financials.growthRateIsRealized ? " over the past year" : " a turn on average"}`}
                    title="Total gross revenue from every owned sector."
                  />
                  {(financials.freightIncome ?? 0) > 0 && (
                    <StatementLine
                      indent
                      label="Freight revenue"
                      amount={fmt(scale(financials.freightIncome ?? 0))}
                      note="Included in gross revenue"
                    />
                  )}
                  {(financials.revenueEffects ?? []).map((effect) => (
                    <StatementLine
                      key={effect.key}
                      indent
                      label={effect.label}
                      amount={fmtSigned(scale(effect.amount))}
                      amountClass={signTone(effect.amount)}
                      note="Included in gross revenue"
                      title="A revenue effect that applied to your sectors on the last recorded turn. Sales plus these effects make gross revenue."
                    />
                  ))}
                  {(financials.subsidyReceived ?? 0) > 0 && (
                    <StatementLine
                      indent
                      label="Subsidy received"
                      amount={fmt(scale(financials.subsidyReceived ?? 0))}
                      note="Paid by the government, not in gross revenue"
                      title="Money the government paid you from its sector subsidy budget for the sectors a subsidy covers. It is added to operating income and is not counted as sales revenue."
                    />
                  )}
                  <StatementLine
                    indent
                    label="Sector maintenance"
                    amount={cost(financials.maintenanceCosts)}
                    amountClass={
                      financials.maintenanceCosts < 0 ? "text-success" : "text-foreground"
                    }
                    pct={pctOf(financials.maintenanceCosts)}
                    title={
                      financials.maintenanceCosts < 0
                        ? "A credit: wages exceed the derived operating bill. Gross profit already nets it against wages."
                        : "Non-labour running costs: upkeep, inputs, overhead."
                    }
                  />
                  {(financials.dominanceCost ?? 0) > 0 && (
                    <StatementLine
                      indent
                      label="Dominance cost"
                      amount={cost(financials.dominanceCost ?? 0)}
                      pct={pctOf(financials.dominanceCost ?? 0)}
                      note="Included in sector maintenance"
                      title="Extra running cost in states where you hold more than half of a sector. It applies to sites in those states only."
                    />
                  )}
                  {financials.laborCosts > 0 && (
                    <StatementLine
                      indent
                      label="Wages"
                      amount={cost(financials.laborCosts)}
                      pct={pctOf(financials.laborCosts)}
                      title="Pay for workers in every sector. Moves with headcount, local pay and union demands."
                    />
                  )}
                  {(financials.storeGoodsCost ?? 0) > 0 && (
                    <StatementLine
                      indent
                      label="Cost of goods resold"
                      amount={cost(financials.storeGoodsCost ?? 0)}
                      pct={pctOf(financials.storeGoodsCost ?? 0)}
                      title="What the company's stores paid producers for the goods they sold to households. Revenue includes the full value of those goods; the store keeps the markup."
                    />
                  )}
                  {(financials.freightCosts ?? 0) > 0 && (
                    <StatementLine
                      indent
                      label="Freight charges"
                      amount={cost(financials.freightCosts ?? 0)}
                      pct={pctOf(financials.freightCosts ?? 0)}
                      title="Shipping paid for inbound commodities, recorded separately from plant operating costs."
                    />
                  )}
                  {financials.subsidyBenefit > 0 && (
                    <StatementLine
                      indent
                      label="Subsidy benefit (estimate)"
                      amount={fmt(scale(financials.subsidyBenefit))}
                      amountClass="text-muted"
                      pct={pctOf(financials.subsidyBenefit)}
                      note="Already in the costs above"
                      title="Estimate of the +7.5% margin from active government subsidies on the sectors they cover. It lowers the sector costs above, so it is not added to gross profit again."
                    />
                  )}
                  {financials.growthCosts > 0 && (
                    <StatementLine
                      indent
                      label="Growth investment"
                      amount={cost(financials.growthCosts)}
                      pct={pctOf(financials.growthCosts)}
                      title="Cost of growing sector revenue. Scales with revenue and growth rate."
                    />
                  )}
                  <StatementLine
                    indent
                    label="Construction ordered on the latest turn"
                    amount={formatAnchor(constructionOrderedAnchor)}
                    amountClass="text-muted"
                    note="Paid up front, not in the costs above"
                    title="Cash paid in full when builds were ordered on the latest recorded turn. It is spent on capacity, so it is not part of this period's growth cost or profit. It reads 0 on a turn with no new orders."
                  />
                  <StatementLine
                    indent
                    label="Construction in progress (paid, still to arrive)"
                    amount={formatAnchor(constructionPaidAnchor)}
                    amountClass="text-muted"
                    note="Memo, not in the costs above"
                    title="The unfinished share of builds you have already paid for. It was charged in full when each build was ordered. It reads 0 when nothing is under way."
                  />
                  <StatementLine
                    strong
                    label="Gross profit"
                    amount={fmtSigned(scale(grossProfit))}
                    amountClass={signTone(grossProfit)}
                    pct={pctOf(grossProfit)}
                  />

                  <StatementGroup>Operating expenses</StatementGroup>
                  <StatementLine
                    indent
                    label="Marketing"
                    amount={cost(financials.marketingCosts)}
                    pct={pctOf(financials.marketingCosts)}
                  />
                  {financials.logisticsCosts > 0 && (
                    <StatementLine
                      indent
                      label="Logistics and operations"
                      amount={cost(financials.logisticsCosts)}
                      pct={pctOf(financials.logisticsCosts)}
                    />
                  )}
                  {financials.rdCosts > 0 && (
                    <StatementLine
                      indent
                      label="R&D"
                      amount={cost(financials.rdCosts)}
                      pct={pctOf(financials.rdCosts)}
                    />
                  )}
                  {financials.regulatoryBurden > 0 && (
                    <StatementLine
                      indent
                      label="Regulatory compliance"
                      amount={cost(financials.regulatoryBurden)}
                      pct={pctOf(financials.regulatoryBurden)}
                      title="The cost of the rules in force where you operate. Moves when governments change them."
                    />
                  )}
                  {financials.pensionContributionCost > 0 && (
                    <StatementLine
                      indent
                      label="Pension contributions"
                      amount={cost(financials.pensionContributionCost)}
                      pct={pctOf(financials.pensionContributionCost)}
                    />
                  )}
                  {financials.pensionTopUpCost > 0 && (
                    <StatementLine
                      indent
                      label="Pension deficit top-up"
                      amount={cost(financials.pensionTopUpCost)}
                      pct={pctOf(financials.pensionTopUpCost)}
                      note={`${financials.pensionSchemesInDeficit} scheme${financials.pensionSchemesInDeficit === 1 ? "" : "s"} in deficit`}
                    />
                  )}
                  {financials.ceoSalaryCost > 0 && (
                    <StatementLine
                      indent
                      label="CEO salary"
                      amount={cost(financials.ceoSalaryCost)}
                      pct={pctOf(financials.ceoSalaryCost)}
                    />
                  )}
                  <StatementLine
                    strong
                    label="Operating income"
                    amount={fmtSigned(scale(financials.operatingIncome))}
                    amountClass={signTone(financials.operatingIncome)}
                    pct={pctOf(financials.operatingIncome)}
                    title="Earnings before interest and tax."
                  />

                  {(financials.federalTax > 0 || financials.stateTax > 0) && (
                    <>
                      <StatementGroup>Tax</StatementGroup>
                      {financials.federalTax > 0 && (
                        <StatementLine
                          indent
                          label="Federal tax"
                          amount={cost(financials.federalTax)}
                          pct={pctOf(financials.federalTax)}
                          title={federalTitle}
                        />
                      )}
                      {(financials.bondCouponFederalTax ?? 0) > 0 && (
                        <StatementLine
                          indent
                          label="Of which: federal tax on bond coupon income"
                          amount={cost(financials.bondCouponFederalTax ?? 0)}
                          pct={pctOf(financials.bondCouponFederalTax ?? 0)}
                          title="Coupons from bonds the company holds are taxed at the home country's federal rate. The coupon income itself is listed under Interest and investment income below, not in operating income."
                        />
                      )}
                      {financials.stateTax > 0 && (
                        <StatementLine
                          indent
                          label="State or regional tax"
                          amount={cost(financials.stateTax)}
                          pct={pctOf(financials.stateTax)}
                        />
                      )}
                      {(financials.taxLossCarryforward ?? 0) > 0 && (
                        <StatementLine
                          indent
                          label="Losses carried forward"
                          amount={financials.taxLossCarryforward ?? 0}
                          pct={pctOf(financials.taxLossCarryforward ?? 0)}
                          title="Past losses are banked and offset up to 80% of taxable profit in later turns, so tax resumes gradually after a bad stretch."
                        />
                      )}
                      {(financials.passThroughOwnerTax ?? 0) > 0 && (
                        <StatementLine
                          indent
                          label={
                            (corporation.passThroughTaxPhase ?? 1) < 1
                              ? `Of which: owner tax on pass-through profit (${Math.round((corporation.passThroughTaxPhase ?? 0) * 100)}% phased in)`
                              : "Of which: owner tax on pass-through profit"
                          }
                          amount={cost(financials.passThroughOwnerTax ?? 0)}
                          pct={pctOf(financials.passThroughOwnerTax ?? 0)}
                          title="Owners of a pass-through are taxed on their full share of the profit, paid out or not. The company pays it for them, so payouts are not taxed again."
                        />
                      )}
                    </>
                  )}

                  {((financials.bankLoanInterestCost ?? 0) > 0 ||
                    financials.bondInterestCost > 0 ||
                    financials.governmentBondSubsidy > 0 ||
                    financials.bondCouponIncome > 0 ||
                    financials.dividendIncomeReceived > 0 ||
                    financials.imfFacilityInterestPaidDaily > 0 ||
                    financials.imfFacilityInterestReceivedDaily > 0 ||
                    balanceSheet?.assets.bankEquity != null) && (
                    <>
                      <StatementGroup>Interest and investment income</StatementGroup>
                      {(financials.bankLoanInterestCost ?? 0) > 0 && (
                        <StatementLine
                          indent
                          label="Bank loan interest"
                          amount={cost(financials.bankLoanInterestCost ?? 0)}
                          pct={pctOf(financials.bankLoanInterestCost ?? 0)}
                          note={
                            (financials.bankLoanPrincipalCost ?? 0) > 0
                              ? `tax-deductible · plus ${money.fmt(Math.round(scale(financials.bankLoanPrincipalCost ?? 0)))} scheduled principal`
                              : "tax-deductible"
                          }
                        />
                      )}
                      {financials.bondInterestCost > 0 && (
                        <StatementLine
                          indent
                          label="Bond interest"
                          amount={cost(financials.bondInterestCost)}
                          pct={pctOf(financials.bondInterestCost)}
                        />
                      )}
                      {financials.governmentBondSubsidy > 0 && (
                        <StatementLine
                          indent
                          label="Government bond subsidy"
                          amount={fmt(scale(financials.governmentBondSubsidy))}
                          amountClass="text-success"
                        />
                      )}
                      {financials.bondCouponIncome > 0 && (
                        <StatementLine
                          indent
                          label="Bond coupon income"
                          amount={fmt(scale(financials.bondCouponIncome))}
                          amountClass="text-success"
                        />
                      )}
                      {balanceSheet?.assets.bankEquity != null && (
                        <StatementLine
                          indent
                          label="Banking subsidiary income"
                          amount={fmtSigned(scale(financials.bankingIncome ?? 0))}
                          amountClass={signTone(financials.bankingIncome ?? 0)}
                          title="Realized net income from the ring-fenced bank last turn: loan interest less deposit interest, insurance, defaults and facility interest."
                        />
                      )}
                      {financials.dividendIncomeReceived > 0 && (
                        <StatementLine
                          indent
                          label="Dividend income"
                          amount={fmt(scale(financials.dividendIncomeReceived))}
                          amountClass="text-success"
                          note="half of it is taxed"
                        />
                      )}
                      {financials.imfFacilityInterestPaidDaily > 0 && (
                        <StatementLine
                          indent
                          label="IMF facility interest"
                          amount={cost(financials.imfFacilityInterestPaidDaily)}
                        />
                      )}
                      {financials.imfFacilityInterestReceivedDaily > 0 && (
                        <StatementLine
                          indent
                          label="IMF interest income"
                          amount={fmt(scale(financials.imfFacilityInterestReceivedDaily))}
                          amountClass="text-success"
                        />
                      )}
                    </>
                  )}

                  {basis.isRealized && (
                    <>
                      <StatementLine
                        strong
                        label="Net income, forecast"
                        amount={fmtSigned(scale(financials.income))}
                        amountClass={signTone(financials.income)}
                      />
                      <StatementGroup>
                        {financials.realizedIncomeTurn != null
                          ? `Last turn recorded (turn ${financials.realizedIncomeTurn})`
                          : "Last turn recorded"}
                      </StatementGroup>
                      <StatementLine
                        indent
                        label="Difference from forecast"
                        amount={fmtSigned(scale(basis.netIncome - financials.income))}
                        amountClass={signTone(basis.netIncome - financials.income)}
                        note="Recorded net income less the forecast"
                      />
                    </>
                  )}
                  <StatementLine
                    strong
                    label={
                      basis.isRealized
                        ? financials.historicalBondFeesUnavailable
                          ? "Net income, last turn estimate"
                          : "Net income, last turn"
                        : "Net income, forecast"
                    }
                    amount={fmtSigned(scale(basis.netIncome))}
                    amountClass={signTone(basis.netIncome)}
                    pct={pctOf(basis.netIncome)}
                    title={
                      basis.isRealized
                        ? "What the engine booked last turn. The lines above are the current projection and can differ."
                        : "Operating income after tax, interest and IMF flows, before dividends."
                    }
                  />
                  {basis.dividendPaid > 0 && (
                    <StatementLine
                      indent
                      label={
                        basis.isRealized
                          ? "Dividends paid, last turn"
                          : `Dividends (${financials.effectiveDividendRate}%)`
                      }
                      amount={est(`(${money.fmt(Math.round(scale(basis.dividendPaid)))})`)}
                      pct={pctOf(basis.dividendPaid)}
                    />
                  )}
                  <StatementLine
                    strong
                    label="Retained"
                    amount={fmtSigned(Math.round(scale(basis.retained)))}
                    amountClass={signTone(basis.retained)}
                    pct={pctOf(basis.retained)}
                  />
                  {hasContracts && (
                    <>
                      <StatementLine
                        indent
                        label="Supply agreement settlements"
                        amount={fmtSigned(Math.round(scale(settlement)))}
                        amountClass={signTone(settlement)}
                        title="Last turn's contract-for-difference cash on signed supply agreements. A cash transfer on top of operating income."
                      />
                      {unpaidSettlement > 0 && (
                        <StatementLine
                          indent
                          label="Unpaid settlement, last turn"
                          amount={formatAnchor(unpaidSettlement)}
                          amountClass="text-warning"
                          note="retried next settlement"
                        />
                      )}
                      <StatementLine
                        strong
                        label="Cash after contracts"
                        amount={fmtSigned(Math.round(scale(cashAfterContracts(financials))))}
                        amountClass={signTone(cashAfterContracts(financials))}
                      />
                    </>
                  )}
                </StatementTable>
              </>
            )}
          </DenseSection>

          <aside className="min-w-0 space-y-6">
            <DenseSection title="Cost mix" meta="share of revenue">
              {costMix.length === 0 ? (
                <p className="py-1 text-body-sm text-muted">No costs this period.</p>
              ) : (
                <table className="w-full border-collapse">
                  <tbody>
                    {costMix.map((c) => (
                      <tr key={c.key}>
                        <Td className="text-muted">{c.label}</Td>
                        <Td align="right">{fmt(c.value)}</Td>
                        <Td align="right" className="w-24 text-muted">
                          <span className="inline-flex items-center gap-2">
                            {c.pct.toFixed(1)}%
                            <MixBar pct={c.pct} />
                          </span>
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </DenseSection>

            {financials.historicalIncomeUnavailable && (
              <p className="text-body text-muted">
                Recorded net income is unavailable because currency or settlement evidence is
                incomplete. The statement shows a forecast.
              </p>
            )}
            {financials.historicalBondFeesUnavailable && (
              <p className="text-body text-muted">
                Historical bond settlement evidence is unavailable. Last-turn income includes
                estimated bond flows and may differ from cash received or paid.
              </p>
            )}
            <DenseSection title="Health">
              <KVList>
                <KVRow
                  label="Net margin"
                  value={
                    <span className={signTone(netMargin ?? 0)}>
                      {netMargin == null ? "n/a" : `${netMargin.toFixed(1)}%`}
                    </span>
                  }
                  title="Net income divided by income from the same period, including received dividends and bond coupons."
                />
                {creditRating && (
                  <KVRow
                    label="Leverage rating"
                    title="Measures debt load and the ability to service it, not profitability: a company with no debt rates AAA."
                    value={creditRating}
                    hint={creditScore != null ? `${creditScore}/100` : undefined}
                  />
                )}
                <KVRow
                  label="Dividend payout"
                  value={`${financials.dividendPolicyRate ?? financials.effectiveDividendRate}%`}
                />
              </KVList>
            </DenseSection>
          </aside>
        </div>
      )}

      {view === "balance" && balanceSheet && (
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
            <BalanceSheetRings sheet={balanceSheet} fmt={fmt} />
            <details className="group mt-5 border-t border-card-border pt-3">
              <summary className="cursor-pointer list-none text-body-sm [&::-webkit-details-marker]:hidden font-semibold text-muted hover:text-foreground">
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
                        ? `last report ${money.fmt(lastQ.liquidCapital)}`
                        : undefined
                    }
                  />
                  {(corporation.shareEscrowBalance ?? 0) > 0 && (
                    <StatementLine
                      indent
                      label="Share buyback escrow"
                      amount={money.fmt(corporation.shareEscrowBalance ?? 0)}
                      note="funds sell-backs, not spendable"
                    />
                  )}
                  {balanceSheet.assets.bankEquity != null && (
                    <>
                      <StatementLine
                        indent
                        label="Bank valuation"
                        amount={fmtSigned(balanceSheet.assets.bankValuation ?? 0)}
                        note="75% of book equity"
                        title="The ring-fenced bank's residual equity at the same 75% haircut the share-price model uses. Deposits belong to the bank."
                      />
                      <StatementLine
                        indent
                        label="Bank book equity"
                        amount={fmtSigned(balanceSheet.assets.bankEquity)}
                      />
                      {(balanceSheet.assets.bankNPV ?? 0) !== 0 && (
                        <StatementLine
                          indent
                          label="Banking NPV"
                          amount={fmt(balanceSheet.assets.bankNPV ?? 0)}
                        />
                      )}
                    </>
                  )}
                  <StatementLine
                    indent
                    label="Sector NPV"
                    amount={fmt(balanceSheet.assets.totalSectorNPV)}
                    note={`${npvRows.length} sector${npvRows.length === 1 ? "" : "s"}, discounted at 15% a year`}
                  />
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
                  {(balanceSheet.assets.heldFunds ?? []).map((holding) => (
                    <StatementLine
                      key={holding.fundId}
                      indent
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
                      amount={`${holding.units.toLocaleString("en-US")} units`}
                    />
                  ))}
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
                  <StatementLine
                    strong
                    label="Total assets"
                    amount={fmt(balanceSheet.assets.totalAssets)}
                  />

                  <StatementGroup>Liabilities</StatementGroup>
                  {balanceSheet.liabilities.totalDebt > 0 ? (
                    <>
                      {(balanceSheet.liabilities.bondCount > 0 ||
                        (balanceSheet.liabilities.debtBreakdown?.bonds ?? 0) > 0 ||
                        !balanceSheet.liabilities.debtBreakdown) && (
                        <StatementLine
                          indent
                          label={`Bond debt, ${balanceSheet.liabilities.bondCount} issue${balanceSheet.liabilities.bondCount === 1 ? "" : "s"}`}
                          amount={fmt(
                            balanceSheet.liabilities.debtBreakdown?.bonds ??
                              balanceSheet.liabilities.totalDebt
                          )}
                          note={`interest ${money.fmt(scaleMoney(balanceSheet.liabilities.dailyInterestCost, "turn"))} a turn`}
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
                                  ? `payment ${money.fmt(Math.round(loanTurnPayment))} a turn (P+I)`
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
                    <StatementLine indent label="No outstanding debt" amount={money.fmt(0)} />
                  )}

                  <StatementGroup>Equity</StatementGroup>
                  <StatementLine
                    strong
                    label="Book value"
                    amount={fmt(balanceSheet.equity.bookValue)}
                    title="Assets minus liabilities: the net worth attributable to shareholders."
                  />
                </StatementTable>
              </div>
            </details>
          </DenseSection>

          <aside className="min-w-0 space-y-6">
            <DenseSection title="Valuation">
              <KVList>
                <KVRow
                  label="Market cap"
                  value={money.fmt(balanceSheet.equity.marketCapitalization)}
                />
                {(() => {
                  const v = valuation(
                    balanceSheet.equity.marketCapitalization,
                    balanceSheet.equity.bookValue
                  );
                  return (
                    <KVRow
                      label="Price to book"
                      value={v.ratio > 0 ? `${v.ratio.toFixed(2)}x` : "N/A"}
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
                                row.npv === 0
                                  ? "Zero because the margin is zero or less."
                                  : undefined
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
      )}

      <GroupOverviewCard corpId={corpId} />

      {(hasForeignOperations || sectors.length > 0) && (
        <div className="grid gap-x-8 gap-y-6 md:grid-cols-2">
          {hasForeignOperations && (
            <DenseSection title="Trade restrictions">
              <TariffRestrictions
                corpHqCountryId={corporation.countryId}
                corporationId={corporation._id}
                operatingCountries={operatingCountries}
              />
            </DenseSection>
          )}
          {sectors.length > 0 && (
            <DenseSection title="Active subsidies">
              <SubsidyBenefits
                corpHqState={corporation.headquartersState}
                corpHqCountryId={corporation.countryId}
                sectors={sectors}
              />
            </DenseSection>
          )}
        </div>
      )}
    </div>
  );
}
