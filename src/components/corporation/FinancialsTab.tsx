"use client";

import { resolveCreditStanding } from "@/lib/corporations/creditStanding";
import { TURNS_PER_DAY } from "@/lib/constants/corporationsClient";
import {
  computeIncomeStatementWaterfall,
  hasActiveCashArrears,
} from "@/lib/corporations/rules/incomeStatementWaterfall";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useCurrency } from "@/contexts/CurrencyContext";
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
import { BalanceSheetView } from "./finance/BalanceSheetView";
import { CashFlowView } from "./finance/CashFlowView";
import { LastTurnReconciliation } from "./finance/LastTurnReconciliation";
import { CountryRevenueRing } from "./finance/CountryRevenueRing";
import { CountryStatement } from "./finance/CountryStatement";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";
import type { CountryId } from "@/lib/constants/countriesCore";
import {
  bondCouponNote,
  bondCouponSettlementStatus,
  buildAllocation,
  cashAfterContracts,
  corpIncomeBasis,
  forecastGapNote,
  netMarginPct,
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
  Td,
  Th,
  signTone,
  useCorpMoney,
} from "./dense/DenseKit";
import { ToolbarSelect } from "@/components/ui/Toolbar";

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

type StatementView = "income" | "cash" | "balance";
type IncomeBasis = "forecast" | "recorded";

const PERIOD_OPTIONS = MONEY_PERIODS.map((p) => ({ value: p, label: MONEY_PERIOD_LABEL[p] }));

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
  const [incomeBasis, setIncomeBasis] = useState<IncomeBasis>("forecast");
  // "all" or a country id. A country the corporation has left falls back to All.
  const [country, setCountry] = useState("all");
  const displayCountry = useCountryDisplayName();
  // Country ids arrive from sector rows as plain strings.
  const countryName = (id: string) => displayCountry(id as CountryId);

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
  const waterfall = computeIncomeStatementWaterfall(financials);
  const grossProfit = waterfall.grossProfit;
  const basis = corpIncomeBasis(financials);
  const couponStatus = bondCouponSettlementStatus(financials);
  const couponArrears = financials.sovereignCouponArrears ?? [];
  const unpaidCouponTotal = couponArrears.reduce((sum, row) => sum + row.amountUnpaid, 0);
  const settlement = financials.supplyAgreementSettlementDaily ?? 0;
  const unpaidSettlement = financials.supplyAgreementUnpaidAnchor ?? 0;
  const hasContracts = Math.abs(settlement) > 0 || unpaidSettlement > 0;
  const recordedTurn = !fogged ? (financials.lastTurnReconciliation ?? null) : null;
  const activeView: StatementView = view === "cash" && !recordedTurn ? "income" : view;
  const showActiveArrears = !fogged && hasActiveCashArrears(financials.arrears);
  const viewOptions = recordedTurn
    ? [
        { value: "income" as const, label: "Income statement" },
        { value: "cash" as const, label: `Cash flow (Turn ${recordedTurn.turn})` },
        { value: "balance" as const, label: "Balance sheet" },
      ]
    : [
        { value: "income" as const, label: "Income statement" },
        { value: "balance" as const, label: "Balance sheet" },
      ];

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

  const lastQ = financialFogOfWar?.lastQuarterly;

  const activeIncomeBasis: IncomeBasis =
    recordedTurn && !selectedCountry ? incomeBasis : "forecast";
  const showPeriodControl =
    activeView !== "cash" && !(activeView === "income" && activeIncomeBasis === "recorded");
  const hasConstructionMemo = constructionOrderedAnchor > 0 || constructionPaidAnchor > 0;

  return (
    <div className="space-y-6">
      <TaxReformNotice corporation={corporation} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented
          ariaLabel="Statement"
          options={viewOptions}
          value={activeView}
          onChange={setView}
        />
        {showPeriodControl && (
          <Segmented
            ariaLabel="Money period"
            options={PERIOD_OPTIONS}
            value={periodView}
            onChange={onPeriodViewChange}
          />
        )}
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
            <div className="overflow-x-auto">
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
            </div>
          )}
        </DenseSection>
      )}

      {activeView === "income" && (
        <div className="space-y-6">
          <div className="grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_300px]">
            <DenseSection
              title={fogged ? "Income statement (estimate)" : "Income statement"}
              meta={
                activeIncomeBasis === "recorded" && recordedTurn
                  ? `turn ${recordedTurn.turn}, recorded`
                  : MONEY_PERIOD_PER_LABEL[periodView]
              }
              actions={
                (recordedTurn && !selectedCountry) || showCountries ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {recordedTurn && !selectedCountry && (
                      <Segmented
                        ariaLabel="Income statement basis"
                        options={[
                          { value: "forecast" as const, label: "Forecast (next turn)" },
                          {
                            value: "recorded" as const,
                            label: `Recorded (Turn ${recordedTurn.turn})`,
                          },
                        ]}
                        value={activeIncomeBasis}
                        onChange={setIncomeBasis}
                      />
                    )}
                    {showCountries && (
                      <label className="flex items-center gap-1.5 text-body-sm text-muted">
                        Country
                        <ToolbarSelect
                          aria-label="Country"
                          value={selectedCountry ? selectedCountry.countryId : "all"}
                          onChange={(e) => setCountry(e.target.value)}
                        >
                          <option value="all">All</option>
                          {countryRows.map((r) => (
                            <option key={r.countryId} value={r.countryId}>
                              {countryName(r.countryId)}
                            </option>
                          ))}
                        </ToolbarSelect>
                      </label>
                    )}
                  </div>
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
              ) : activeIncomeBasis === "recorded" && recordedTurn ? (
                <>
                  <LastTurnReconciliation
                    data={recordedTurn}
                    fmt={money.fmt}
                    fmtSigned={money.fmtSigned}
                    section="income"
                    bare
                  />
                  <div className="pt-3 text-right">
                    <button
                      type="button"
                      onClick={() => setView("cash")}
                      className="text-body-sm font-medium text-primary hover:underline"
                    >
                      See Turn {recordedTurn.turn} cash flow bridge &rarr;
                    </button>
                  </div>
                </>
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
                    turn.
                    {recordedTurn
                      ? ` Switch to Recorded (Turn ${recordedTurn.turn}) for settled actuals.`
                      : ""}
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
                    {(financials.groupSupplyRebatePaid ?? 0) > 0 && (
                      <StatementLine
                        indent
                        label="Group supply rebates paid"
                        amount={cost(financials.groupSupplyRebatePaid ?? 0)}
                        amountClass="text-muted"
                        note="Already netted from gross revenue"
                        title="Revenue rebated back to group members under your group supply discount. Excluded from gross revenue and corporate tax."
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
                        title="Extra running cost in states where you hold more than half of a sector. It applies to sites in those states only, and goes to the national Treasury."
                      />
                    )}
                    {(financials.groupSupplyRebateReceived ?? 0) > 0 && (
                      <StatementLine
                        indent
                        label="Group supply rebates received"
                        amount={fmt(scale(financials.groupSupplyRebateReceived ?? 0))}
                        amountClass="text-success"
                        note="Already netted from sector maintenance"
                        title="Rebates refunded by your corporate group for discounted or free group-supplied inputs. Already subtracted from sector maintenance."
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
                      strong
                      label="Gross profit"
                      amount={fmtSigned(scale(grossProfit))}
                      amountClass={signTone(grossProfit)}
                      pct={pctOf(grossProfit)}
                    />

                    <StatementGroup>
                      {waterfall.subsidyReceived !== 0
                        ? "Government subsidies and operating expenses"
                        : waterfall.rivalPayout !== 0
                          ? "Other income and operating expenses"
                          : "Operating expenses"}
                    </StatementGroup>
                    {waterfall.subsidyReceived !== 0 && (
                      <StatementLine
                        indent
                        label="Subsidy received"
                        amount={fmtSigned(scale(waterfall.subsidyReceived))}
                        amountClass={signTone(waterfall.subsidyReceived)}
                        pct={pctOf(waterfall.subsidyReceived)}
                        note="Paid by the government"
                        title="Money paid from the government's sector subsidy budget for covered sectors. Added after gross profit to reach operating income."
                      />
                    )}
                    {waterfall.rivalPayout !== 0 && (
                      <StatementLine
                        indent
                        label="Share of monopoly charges"
                        amount={fmtSigned(scale(waterfall.rivalPayout))}
                        amountClass={signTone(waterfall.rivalPayout)}
                        pct={pctOf(waterfall.rivalPayout)}
                        note="Paid by dominant companies"
                        title="Dominant companies pay a monopoly charge. Part of it goes to smaller companies in the same country, with the most for those in the same sector."
                      />
                    )}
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
                      couponArrears.length > 0 ||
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
                            note={bondCouponNote(couponStatus, fmt, scale)}
                          />
                        )}
                        {couponArrears.length > 0 && (
                          <>
                            <StatementLine
                              indent
                              label="Unpaid bond coupons"
                              amount={est(money.fmt(Math.round(unpaidCouponTotal)))}
                              amountClass="text-warning"
                              note={`${couponArrears.length} issuer${couponArrears.length === 1 ? "" : "s"}`}
                              title="Coupons due on bonds the company holds that the issuer has not paid yet. Unpaid coupons stay queued and are paid when the issuer treasury has the cash."
                            />
                            {couponArrears.map((row) => (
                              <StatementLine
                                key={row.countryId}
                                indent
                                label={`  ${countryName(row.countryId)}`}
                                amount={est(money.fmt(row.amountUnpaid))}
                                amountClass="text-warning"
                                note={`${row.turnsOverdue} turn${row.turnsOverdue === 1 ? "" : "s"} overdue · since turn ${row.oldestDueTurn}`}
                              />
                            ))}
                          </>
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
                          note={forecastGapNote(couponStatus, fmt, scale)}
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
                    {hasConstructionMemo && (
                      <>
                        <StatementGroup>Capital expenditure (memo)</StatementGroup>
                        {constructionOrderedAnchor > 0 && (
                          <StatementLine
                            indent
                            label="Construction ordered on the latest turn"
                            amount={formatAnchor(constructionOrderedAnchor)}
                            amountClass="text-muted"
                            note="Paid up front, outside operating costs"
                            title="Cash paid in full when builds were ordered on the latest recorded turn."
                          />
                        )}
                        {constructionPaidAnchor > 0 && (
                          <StatementLine
                            indent
                            label="Construction in progress (paid, still to arrive)"
                            amount={formatAnchor(constructionPaidAnchor)}
                            amountClass="text-muted"
                            note="Unfinished capacity already paid for"
                            title="The unfinished share of builds you have already paid for. Charged when each build was ordered."
                          />
                        )}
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
                  <div className="overflow-x-auto">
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
                  </div>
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

              {showActiveArrears && !recordedTurn && financials.arrears && (
                <DenseSection
                  title={tArrears("title")}
                  meta={tArrears("turn", { turn: financials.arrears.turn })}
                >
                  <KVList>
                    <KVRow
                      label={tArrears("paid")}
                      value={money.fmt(financials.arrears.paidLastTurn)}
                    />
                    <KVRow
                      label={tArrears("remaining")}
                      value={money.fmt(financials.arrears.remaining)}
                    />
                  </KVList>
                  <p className="mt-2 text-body-sm text-muted">{tArrears("explanation")}</p>
                </DenseSection>
              )}
            </aside>
          </div>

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
      )}

      {activeView === "cash" && recordedTurn && (
        <CashFlowView
          data={recordedTurn}
          fmt={money.fmt}
          fmtSigned={money.fmtSigned}
          actions={
            <SmallButton
              onClick={() => {
                setView("income");
                setIncomeBasis("recorded");
              }}
            >
              Recorded income (Turn {recordedTurn.turn})
            </SmallButton>
          }
          arrearsPanel={
            showActiveArrears && financials.arrears ? (
              <DenseSection
                title={tArrears("title")}
                meta={tArrears("turn", { turn: financials.arrears.turn })}
              >
                <KVList>
                  <KVRow
                    label={tArrears("paid")}
                    value={money.fmt(financials.arrears.paidLastTurn)}
                  />
                  <KVRow
                    label={tArrears("remaining")}
                    value={money.fmt(financials.arrears.remaining)}
                  />
                </KVList>
                <p className="mt-2 text-body-sm text-muted">{tArrears("explanation")}</p>
              </DenseSection>
            ) : undefined
          }
        />
      )}

      {activeView === "balance" && balanceSheet && (
        <BalanceSheetView
          corporation={corporation}
          balanceSheet={balanceSheet}
          bondInfo={bondInfo}
          corpId={corpId}
          fogged={fogged}
          lastQ={lastQ}
          creditRating={creditRating}
          creditScore={creditScore}
          fmtRaw={money.fmt}
        />
      )}
    </div>
  );
}
