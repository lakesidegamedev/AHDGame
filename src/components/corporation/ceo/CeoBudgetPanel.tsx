"use client";

import { WikiHelpLink } from "@/components/wiki/WikiHelpLink";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import {
  MONEY_PERIODS,
  MONEY_PERIOD_LABEL,
  MONEY_PERIOD_PER_LABEL,
  MONEY_PERIOD_SUFFIX,
  scaleMoney,
  unscaleMoney,
  type MoneyPeriod,
} from "@/lib/constants/moneyTimescale";
import {
  calcLogisticsGrowth,
  calcMarketingGrowth,
  calcRdGrowth,
  CEO_SALARY_MAX_REVENUE_MULTIPLE,
  CORP_OVERHEAD_MAX_REVENUE_MULTIPLE,
  getSprawlModifier,
  LOGISTICS_DECAY_RATE,
  LOGISTICS_MAX_SPRAWL_EFFECT,
  sprawlLimits,
  MARKETING_DIMINISHING_THRESHOLD,
  RD_DECAY_RATE,
  RD_DIMINISHING_THRESHOLD,
  RD_INNOVATION_INTERVAL,
  RD_INNOVATION_SCORE_THRESHOLD,
} from "@/lib/constants/corporations";
import {
  marketingStrengthEquilibrium,
  productDevelopmentDailyAnchor,
  remainingDevelopmentAnchor,
} from "@/lib/corporations/strengthProjection";
import { AUTOPILOT_MODIFIERS } from "@/lib/corporations/autopilot";
import {
  AUTOPILOT_BUDGET_MARGIN_STRONG,
  AUTOPILOT_BUDGET_MARGIN_THIN,
  AUTOPILOT_BUDGET_SHARES,
  type AutopilotBudgetBand,
} from "@/lib/corporations/rules/autopilotBudgetRule";
import { CURRENCY_SYMBOLS, type CurrencyCode } from "@/lib/constants/currencyCodes";
import { computeIncomeStatementWaterfall } from "@/lib/corporations/rules/incomeStatementWaterfall";
import { fetchJson } from "@/lib/observability/fetchJson";
import { apiErrorText } from "@/lib/errors/catalog";
import type { CorporationDetail, Financials } from "../CorporationPageTypes";
import {
  bondCouponNote,
  bondCouponSettlementStatus,
  corpIncomeBasis,
  forecastGapNote,
} from "../financials/financialsModel";
import {
  DenseSection,
  InlineStatus,
  Segmented,
  SmallButton,
  StatementGroup,
  StatementLine,
  StatementTable,
  signTone,
  useCorpMoney,
} from "../dense/DenseKit";

/**
 * Whole-number amounts typed digit by digit can pass Number's safe range (a
 * 279-digit string becomes 1e+278, ticket #1237). Parse through BigInt and
 * clamp so a budget is always an integer the server can store.
 */
export function parseDisplayDigits(text: string): number {
  const cleaned = text.replace(/\D/g, "");
  if (cleaned === "") return 0;
  try {
    const big = BigInt(cleaned);
    if (big <= BigInt(0)) return 0;
    const max = BigInt(Number.MAX_SAFE_INTEGER);
    return Number(big > max ? max : big);
  } catch {
    return 0;
  }
}

const AUTOPILOT_LEVERS = [
  ["marketing", "Marketing"],
  ["logistics", "Logistics"],
  ["rd", "R&D"],
] as const;

function pctText(share: number): string {
  return `${Math.round(share * 1000) / 10}%`;
}

function sharesText(band: AutopilotBudgetBand): string {
  const s = AUTOPILOT_BUDGET_SHARES[band];
  return `marketing ${pctText(s.marketing * AUTOPILOT_MODIFIERS.marketingMult)}, logistics ${pctText(s.logistics)}, R&D ${pctText(s.rd * AUTOPILOT_MODIFIERS.rdMult)}`;
}

type BudgetKey = "marketing" | "logistics" | "rd";

interface CeoBudgetPanelProps {
  corporation: CorporationDetail;
  financials: Financials;
  /** Sectors operated; drives the sprawl readout on the logistics line. */
  sectorCount: number;
  /** True when every sector is a logistics sector, which never pays sprawl. */
  allSectorsSprawlExempt?: boolean;
  editMarketingBudget: string;
  setEditMarketingBudget: (val: string) => void;
  editLogisticsBudget: string;
  setEditLogisticsBudget: (val: string) => void;
  editRdBudget: string;
  setEditRdBudget: (val: string) => void;
  saving: boolean;
  budgetError?: string;
  budgetSuccess?: string;
  onSaveSettings: () => void;
  /** Corporation id for the board chair lookup behind the salary hint. */
  corpId?: string;
  /** Viewer's character id, matched against the board seats. */
  myCharacterId?: string | null;
  /** Opens the Board tab at the seats or Director desk sub-tab. */
  onOpenBoard?: (sub: "seats" | "director") => void;
  /** Re-reads the corporation after the owner-CEO sets their own salary. */
  onRefresh?: () => void;
}

/** The slice of the board payload needed to point the CEO at the pay control. */
interface BoardPayRoute {
  boardChairSeat: number | null;
  board: Array<{
    seat: number;
    directorCharacterId: string | null;
    directorName: string | null;
  }>;
  boardChairVoteResolvesTurn?: number | null;
  /** True when the viewer is the CEO of a corporation with no board chrome. */
  maySetOwnSalary?: boolean;
}

const PERIOD_OPTIONS = MONEY_PERIODS.map((p) => ({ value: p, label: MONEY_PERIOD_LABEL[p] }));

/**
 * The CEO's income statement with the operating budgets edited in place.
 *
 * Every budget is a row of the statement it changes, beside its share of
 * revenue and what it buys per turn, so a CEO sees the cost and the effect on
 * the same line. Budgets are stored as daily rates in the corp's currency; the
 * period toggle only rescales what is displayed and typed.
 */
export default function CeoBudgetPanel({
  corporation,
  financials,
  sectorCount,
  allSectorsSprawlExempt = false,
  editMarketingBudget,
  setEditMarketingBudget,
  editLogisticsBudget,
  setEditLogisticsBudget,
  editRdBudget,
  setEditRdBudget,
  saving,
  budgetError,
  budgetSuccess,
  onSaveSettings,
  corpId,
  myCharacterId,
  onOpenBoard,
  onRefresh,
}: CeoBudgetPanelProps) {
  const [periodView, setPeriodView] = useState<MoneyPeriod>("turn");
  const [boardPayRoute, setBoardPayRoute] = useState<BoardPayRoute | null>(null);
  const [salaryDraft, setSalaryDraft] = useState<string | null>(null);
  const [salarySaving, setSalarySaving] = useState(false);
  const [salaryStatus, setSalaryStatus] = useState<{ error?: string; success?: string }>({});

  useEffect(() => {
    if (!corpId) return;
    let cancelled = false;
    fetchJson<BoardPayRoute>(`/api/corporations/${corpId}/board`, { feature: "ceo-pay-route" })
      .then((data) => {
        if (!cancelled) setBoardPayRoute(data);
      })
      .catch(() => {
        // The generic route hint still names where the board sets pay.
      });
    return () => {
      cancelled = true;
    };
  }, [corpId]);
  const [drafts, setDrafts] = useState<Partial<Record<BudgetKey, string>>>({});
  const money = useCorpMoney(corporation.liquidCurrencyCode, corporation.countryId);
  // Falls back to the HQ country's currency when the payload has no code, and
  // to the game dollar when there is neither.
  const code = (money.code as CurrencyCode | undefined) ?? undefined;
  const symbol = code ? (CURRENCY_SYMBOLS[code] ?? "$") : "$";
  const suffix = MONEY_PERIOD_SUFFIX[periodView];
  const scale = (daily: number) => Math.round(scaleMoney(daily, periodView));
  const revenue = financials.totalRevenue;
  const pctOfRevenue = (daily: number) =>
    revenue > 0 ? `${((daily / revenue) * 100).toFixed(1)}%` : null;
  const cost = (daily: number) =>
    daily === 0
      ? money.fmt(0)
      : daily < 0
        ? money.fmt(-scale(daily))
        : `(${money.fmt(scale(daily))})`;

  const costLine = (label: string, value: number) =>
    value > 0 ? (
      <StatementLine indent label={label} amount={cost(value)} pct={pctOfRevenue(value)} />
    ) : null;

  const daily: Record<BudgetKey, number> = {
    marketing: Math.max(0, Number(editMarketingBudget) || 0),
    logistics: Math.max(0, Number(editLogisticsBudget) || 0),
    rd: Math.max(0, Number(editRdBudget) || 0),
  };
  const stored: Record<BudgetKey, number> = {
    marketing: corporation.marketingBudget ?? 0,
    logistics: corporation.logisticsBudget ?? 0,
    rd: corporation.rdBudget ?? 0,
  };
  const ceoSalary = Math.max(0, corporation.ceoSalary ?? 0);
  // A 100%-private single-owner corporation shows no Board tab, so it has no
  // chair to approve pay: its CEO edits the salary here.
  const maySetOwnSalary = boardPayRoute?.maySetOwnSalary === true;
  const salaryDisplay = String(scale(ceoSalary));
  // The owner-CEO salary row edits like the three budgets: a pending salary
  // edit counts in the change summary, the overhead cap, the projected
  // operating income and the Save budgets action.
  const salaryDirty = maySetOwnSalary && salaryDraft !== null && salaryDraft !== salaryDisplay;
  const pendingSalary = salaryDirty
    ? Math.max(
        0,
        Math.round(unscaleMoney(parseDisplayDigits(salaryDraft ?? salaryDisplay), periodView))
      )
    : ceoSalary;
  const viewerCharacterId = myCharacterId ?? corporation.ceoCharacterId ?? null;
  const chairSeatRow =
    boardPayRoute?.boardChairSeat != null
      ? boardPayRoute.board.find((seat) => seat.seat === boardPayRoute.boardChairSeat)
      : undefined;
  const viewerIsChair =
    viewerCharacterId != null && chairSeatRow?.directorCharacterId === viewerCharacterId;
  const viewerIsDirector =
    viewerCharacterId != null &&
    (boardPayRoute?.board.some((seat) => seat.directorCharacterId === viewerCharacterId) ?? false);
  const seatedDirectorCount =
    boardPayRoute?.board.filter((seat) => Boolean(seat.directorName)).length ?? 0;
  const hasSeatedDirector = seatedDirectorCount > 0;
  const ceoPayRouteNote = (() => {
    if (!boardPayRoute) {
      return "Only the board chair can change it. Seated directors elect the chair in Board > Seats, and the chair sets pay in Board > Director desk, under CEO compensation.";
    }
    if (viewerIsChair) {
      return "You are the board chair. Set or approve your own pay in Board > Director desk, under CEO compensation.";
    }
    if (chairSeatRow?.directorName) {
      const seatNote = viewerIsDirector
        ? "You hold a board seat and can vote in the chair vote."
        : "To vote, run for a seat there first.";
      return `The board chair, ${chairSeatRow.directorName}, sets the pay. Only the chair can use the Director desk to approve it. Seated directors elect the chair in Board > Seats, and a chair vote stays open for at least 6 turns. ${seatNote}`;
    }
    if (hasSeatedDirector) {
      const voteNote = viewerIsDirector
        ? "You hold a board seat, so you can vote for a chair in Board > Seats."
        : "Directors vote for the chair in Board > Seats. To vote, run for a seat there first.";
      const openNote =
        boardPayRoute.boardChairVoteResolvesTurn != null
          ? ` The current chair vote closes at turn ${boardPayRoute.boardChairVoteResolvesTurn}.`
          : "";
      const chairWindowNote =
        seatedDirectorCount === 1
          ? "A chair vote stays open for at least 6 turns, or confirms the sole seated director as chair at the next turn."
          : "A chair vote stays open for at least 6 turns.";
      return `No one is board chair yet. ${voteNote} ${chairWindowNote}${openNote}`;
    }
    return "No one is board chair yet and no directors are seated. Shareholders elect directors in Board > Seats, then the seated directors elect the chair there.";
  })();
  const budgetsDirty = (Object.keys(daily) as BudgetKey[]).some((k) => daily[k] !== stored[k]);
  const dirty = budgetsDirty || salaryDirty;

  // Overhead cap: marketing + logistics + R&D + CEO salary may not pass 150% of
  // daily revenue. Zero revenue makes the ceiling 0 (ticket #1237). A save that
  // lowers total overhead stays allowed so leftover budgets can be cleared.
  const combined = daily.marketing + daily.logistics + daily.rd + pendingSalary;
  const storedCombined = stored.marketing + stored.logistics + stored.rd + ceoSalary;
  const maxOverhead = Math.max(0, revenue) * CORP_OVERHEAD_MAX_REVENUE_MULTIPLE;
  const isOverCap = combined > maxOverhead && combined > storedCombined;
  // CEO salary alone is capped at 1.25x revenue (server rule, bug #0728).
  const maxCeoSalary = Math.floor(Math.max(0, revenue) * CEO_SALARY_MAX_REVENUE_MULTIPLE);
  const overheadPct = revenue > 0 ? (combined / revenue) * 100 : 0;

  // What each budget buys this turn, from the same formulas the turn runs.
  const anchor = (local: number) => money.toAnchor(local);
  const currentMs = corporation.marketingStrength ?? 0;
  const msGain = calcMarketingGrowth(anchor(daily.marketing), currentMs);
  // Ticket 1695: since marketing decay went live the gross gain alone read as a
  // rise while strength was falling. Show the net change, as for logistics.
  const msDecayRate = corporation.marketingDecayRate ?? 0;
  const msNet = msGain - currentMs * msDecayRate;
  const msEquilibrium = marketingStrengthEquilibrium(anchor(daily.marketing), msDecayRate);
  const currentLs = corporation.logisticsStrength ?? 0;
  // Every logistics benefit curve (sprawl threshold, rate relief,
  // shipping discount) is flat at or past LOGISTICS_MAX_SPRAWL_EFFECT, so a
  // budget beyond holding strength steady buys nothing. The row says so.
  const lsBenefitsMaxed = currentLs >= LOGISTICS_MAX_SPRAWL_EFFECT;
  const lsNet = calcLogisticsGrowth(anchor(daily.logistics)) - currentLs * LOGISTICS_DECAY_RATE;
  // A group leader pays its formalized subsidiaries part of the strength they gain, taken off this corporation's own total. The figure above counts only the budget's growth and decay, so it may not match the turn's result.
  const groupTransfer = corporation.groupStrengthTransfer ?? null;
  const lsEquilibrium =
    daily.logistics > 0 ? calcLogisticsGrowth(anchor(daily.logistics)) / LOGISTICS_DECAY_RATE : 0;
  const currentRd = corporation.rdScore ?? 0;
  // While a product is in development it takes a bounded share of the R&D
  // budget; only the rest earns points (#1724).
  const rdProjects = corporation.rdDevelopmentProjects ?? [];
  const rdFundedProject = rdProjects.find((project) => project.stage === "development");
  const rdDevelopmentAnchor = productDevelopmentDailyAnchor(anchor(daily.rd), rdProjects);
  const rdGenericAnchor = Math.max(0, anchor(daily.rd) - rdDevelopmentAnchor);
  const researchClimate = corporation.researchClimateFactor ?? 1;
  const researchClimateNote =
    researchClimate > 1
      ? `. Home country science makes this budget count ${Math.round((researchClimate - 1) * 100)}% more`
      : "";
  const rdNet =
    calcRdGrowth(rdGenericAnchor * researchClimate, currentRd) - currentRd * RD_DECAY_RATE;
  const rdDevelopmentShare =
    daily.rd > 0 && anchor(daily.rd) > 0 ? rdDevelopmentAnchor / anchor(daily.rd) : 0;
  const rdFundsProduct = rdFundedProject != null && rdDevelopmentShare > 0;
  const anchorPerLocal = money.toAnchor(1);
  const rdRemainingCost =
    anchorPerLocal > 0 ? remainingDevelopmentAnchor(rdProjects) / anchorPerLocal : 0;
  const sprawlCap = sprawlLimits(currentLs, Boolean(corporation.secondaryType)).threshold;
  const sprawlSlots = corporation.sprawlSlots ?? sectorCount;
  const sprawlPenalty = allSectorsSprawlExempt
    ? 0
    : getSprawlModifier(sprawlSlots, currentLs, Boolean(corporation.secondaryType));
  const innovationPct = Math.min(1, Math.max(0, currentRd) / RD_INNOVATION_SCORE_THRESHOLD) * 100;

  const setters: Record<BudgetKey, (displayValue: number) => void> = {
    marketing: (v) => setEditMarketingBudget(String(Math.round(unscaleMoney(v, periodView)))),
    logistics: (v) => setEditLogisticsBudget(String(Math.round(unscaleMoney(v, periodView)))),
    rd: (v) => setEditRdBudget(String(Math.round(unscaleMoney(v, periodView)))),
  };

  function commit(key: BudgetKey) {
    const draft = drafts[key];
    if (draft === undefined) return;
    setters[key](parseDisplayDigits(draft));
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function commitAll() {
    for (const key of Object.keys(drafts) as BudgetKey[]) commit(key);
  }

  function reset() {
    setDrafts({});
    setSalaryDraft(null);
    setSalaryStatus({});
    setEditMarketingBudget(String(stored.marketing));
    setEditLogisticsBudget(String(stored.logistics));
    setEditRdBudget(String(stored.rd));
  }

  async function saveOwnSalary(options?: { refresh?: boolean }): Promise<boolean> {
    if (salarySaving) return false;
    if (!corpId) {
      setSalaryStatus({ error: "Cannot save the CEO salary for this company." });
      return false;
    }
    const typed = salaryDraft ?? salaryDisplay;
    const daily = Math.max(0, Math.round(unscaleMoney(parseDisplayDigits(typed), periodView)));
    if (daily > maxCeoSalary) {
      setSalaryStatus({
        error: `CEO salary is capped at 1.25x revenue (${money.fmt(scale(maxCeoSalary))}${suffix})`,
      });
      return false;
    }
    setSalarySaving(true);
    setSalaryStatus({});
    try {
      const res = await fetch(`/api/corporations/${corpId}/board`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve_ceo_compensation", salary: daily }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.ok) {
        setSalaryDraft(null);
        setSalaryStatus({ success: "CEO salary saved." });
        if (options?.refresh !== false) onRefresh?.();
        return true;
      }
      setSalaryStatus({ error: apiErrorText(data, "Failed to save CEO salary") });
      return false;
    } catch {
      setSalaryStatus({ error: "Network error" });
      return false;
    } finally {
      setSalarySaving(false);
    }
  }

  function budgetInput(key: BudgetKey, label: string) {
    const display = String(scale(daily[key]));
    const changed = daily[key] !== stored[key];
    return (
      <span className="inline-flex items-center gap-1">
        <span className="text-body-sm text-muted">{symbol}</span>
        <input
          type="text"
          inputMode="numeric"
          aria-label={`${label} budget ${suffix}`}
          placeholder="0"
          value={drafts[key] ?? display}
          onFocus={() => setDrafts((prev) => ({ ...prev, [key]: display }))}
          onChange={(e) => setDrafts((prev) => ({ ...prev, [key]: e.target.value }))}
          onBlur={() => commit(key)}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "Escape") {
              setDrafts((prev) => {
                const next = { ...prev };
                delete next[key];
                return next;
              });
            }
          }}
          className={`h-7 w-32 rounded-md border bg-background px-2 text-right text-body-sm tabular-nums text-foreground focus:border-foreground focus:outline-none ${
            changed ? "border-foreground/70" : "border-card-border"
          }`}
        />
      </span>
    );
  }

  const waterfall = computeIncomeStatementWaterfall(financials);
  const grossProfit = waterfall.grossProfit;
  const basis = corpIncomeBasis(financials);
  const couponStatus = bondCouponSettlementStatus(financials);
  const tax = financials.federalTax + financials.stateTax;
  // A flow-through LLC pays no corporate income tax: the charge is the owners'
  // tax on its profit, collected at source (same split the Financials tab shows).
  const passThroughOwnerTax = Math.min(financials.passThroughOwnerTax ?? 0, tax);
  const passThroughPhase = corporation.passThroughTaxPhase ?? 1;
  const otherTax = tax - passThroughOwnerTax;

  return (
    <DenseSection
      id="ceo-budget"
      title="Budget and income"
      meta={`${MONEY_PERIOD_PER_LABEL[periodView]}, forecast`}
      actions={
        <>
          <WikiHelpLink screen="corporation-budget" />
          <Segmented
            ariaLabel="Budget period"
            options={PERIOD_OPTIONS}
            value={periodView}
            onChange={(p) => {
              setDrafts({});
              setSalaryDraft(null);
              setPeriodView(p);
            }}
          />
        </>
      }
    >
      {corporation.autopilot != null && (
        <div className="space-y-1 pb-2 text-body-sm text-muted" data-testid="budget-autopilot-note">
          <p>
            Autopilot sets these budgets every turn, so changes you save here are reset on the next
            turn. Turn autopilot off to set them yourself. Autopilot does not change your CEO
            salary.
          </p>
          <details className="pt-0.5">
            <summary className="cursor-pointer select-none text-body-sm text-muted hover:text-foreground">
              Autopilot budget rules &amp; targets
            </summary>
            <div className="mt-1 space-y-1 border-l-2 border-card-border pl-3">
              <p data-testid="budget-autopilot-rule">
                The rule: autopilot sizes each budget as a share of revenue after overhead, by
                margin. Under {AUTOPILOT_BUDGET_MARGIN_THIN}%: {sharesText("thin")}. From{" "}
                {AUTOPILOT_BUDGET_MARGIN_THIN}% to {AUTOPILOT_BUDGET_MARGIN_STRONG}%:{" "}
                {sharesText("healthy")}. {AUTOPILOT_BUDGET_MARGIN_STRONG}% and over:{" "}
                {sharesText("strong")}. Losing money or short of cash: {sharesText("distress")}.
                Marketing and R&D are scaled by {AUTOPILOT_MODIFIERS.marketingMult} and{" "}
                {AUTOPILOT_MODIFIERS.rdMult} for the cautious style.
              </p>
              <p>
                Current targets: marketing {money.fmt(scale(corporation.marketingBudget ?? 0))},
                logistics {money.fmt(scale(corporation.logisticsBudget ?? 0))}, R&amp;D{" "}
                {money.fmt(scale(corporation.rdBudget ?? 0))} {suffix}.
              </p>
              {AUTOPILOT_LEVERS.map(([lever, label]) => {
                const change = corporation.autopilot?.budgetChanges?.[lever];
                if (!change) return null;
                return (
                  <p key={lever} data-testid={`budget-autopilot-change-${lever}`}>
                    Autopilot set {label} to {money.fmt(scale(change.to))} {suffix} (
                    {(change.pctOfRevenue * 100).toFixed(1)}% of revenue) on turn {change.turn}.
                  </p>
                );
              })}
            </div>
          </details>
        </div>
      )}
      <StatementTable>
        <StatementLine
          label="Gross revenue"
          amount={money.fmt(scale(revenue))}
          pct={revenue > 0 ? "100%" : null}
          strong
        />
        {(financials.groupSupplyRebatePaid ?? 0) > 0 && (
          <StatementLine
            indent
            label="Group supply rebates paid"
            amount={cost(financials.groupSupplyRebatePaid ?? 0)}
            amountClass="text-muted"
            note="Already netted from gross revenue"
          />
        )}
        <StatementLine
          indent
          label="Sector maintenance"
          amount={cost(financials.maintenanceCosts)}
          amountClass={financials.maintenanceCosts < 0 ? "text-success" : "text-foreground"}
          pct={pctOfRevenue(financials.maintenanceCosts)}
        />
        {(financials.groupSupplyRebateReceived ?? 0) > 0 && (
          <StatementLine
            indent
            label="Group supply rebates received"
            amount={money.fmt(scale(financials.groupSupplyRebateReceived ?? 0))}
            amountClass="text-success"
            note="Already netted from sector maintenance"
          />
        )}
        {costLine("Wages", financials.laborCosts)}
        {costLine("Cost of goods resold", financials.storeGoodsCost ?? 0)}
        {costLine("Growth investment", financials.growthCosts)}
        {costLine("Freight charges", financials.freightCosts ?? 0)}
        <StatementLine
          label="Gross profit"
          amount={money.fmtSigned(scale(grossProfit))}
          amountClass={signTone(grossProfit)}
          pct={pctOfRevenue(grossProfit)}
          strong
        />
        {waterfall.subsidyReceived !== 0 && (
          <StatementLine
            indent
            label="Subsidy received"
            amount={money.fmtSigned(scale(waterfall.subsidyReceived))}
            amountClass={signTone(waterfall.subsidyReceived)}
            pct={pctOfRevenue(waterfall.subsidyReceived)}
            note="Paid by the government"
          />
        )}
        {waterfall.rivalPayout !== 0 && (
          <StatementLine
            indent
            label="Share of monopoly charges"
            amount={money.fmtSigned(scale(waterfall.rivalPayout))}
            amountClass={signTone(waterfall.rivalPayout)}
            pct={pctOfRevenue(waterfall.rivalPayout)}
            note="Paid by dominant companies"
          />
        )}

        <StatementGroup>
          Operating budgets{dirty ? <span className="ml-2 text-foreground">unsaved</span> : null}
        </StatementGroup>
        <StatementLine
          indent
          label="Marketing"
          amount={budgetInput("marketing", "Marketing")}
          pct={pctOfRevenue(daily.marketing)}
          note={
            daily.marketing > 0
              ? `${msNet >= 0 ? "+" : ""}${msNet.toFixed(2)}/turn (now ${Math.round(currentMs)}${msEquilibrium !== null ? `, settles near ${Math.round(msEquilibrium)}` : `, diminishing above ${MARKETING_DIMINISHING_THRESHOLD}`})`
              : msDecayRate > 0 && currentMs > 0
                ? `Decaying ${(currentMs * msDecayRate).toFixed(2)}/turn, no spend`
                : `Strength ${Math.round(currentMs)}, no spend`
          }
        />
        <StatementLine
          indent
          label="Logistics and operations"
          amount={budgetInput("logistics", "Logistics")}
          pct={pctOfRevenue(daily.logistics)}
          note={
            <>
              {daily.logistics > 0 ? (
                <>
                  {lsNet >= 0 ? "+" : ""}
                  {lsNet.toFixed(2)}/turn
                  {groupTransfer ? (
                    <>
                      {" "}
                      before the group payment. Your company also hands strength to its{" "}
                      {groupTransfer.subsidiaryCount === 1
                        ? "subsidiary"
                        : `${groupTransfer.subsidiaryCount} subsidiaries`}{" "}
                      each turn, which is not counted here.
                    </>
                  ) : (
                    <>, settles near {Math.round(lsEquilibrium)}</>
                  )}
                </>
              ) : currentLs > 0 ? (
                <span className="text-warning">
                  Decaying {(currentLs * LOGISTICS_DECAY_RATE).toFixed(2)}/turn
                </span>
              ) : (
                "No spend"
              )}
              {". "}
              <span
                className={
                  !allSectorsSprawlExempt && sprawlSlots > sprawlCap ? "text-warning" : undefined
                }
              >
                {allSectorsSprawlExempt
                  ? "Logistics sectors are exempt from sprawl"
                  : `${sprawlSlots.toLocaleString(undefined, { maximumFractionDigits: 1 })} of ${Math.floor(sprawlCap)} size slots before sprawl${
                      sprawlSlots > sprawlCap ? `, margin penalty ${sprawlPenalty.toFixed(1)}%` : ""
                    }`}
              </span>
              {lsBenefitsMaxed ? (
                <>
                  {". "}
                  <span className="text-warning">
                    All logistics benefits are maxed at strength {LOGISTICS_MAX_SPRAWL_EFFECT};
                    extra budget only offsets the {Math.round(LOGISTICS_DECAY_RATE * 100)}% per-turn
                    decay.
                  </span>
                </>
              ) : (
                <>
                  {". "}
                  Logistics benefits improve up to strength {LOGISTICS_MAX_SPRAWL_EFFECT}.
                </>
              )}
            </>
          }
        />
        <StatementLine
          indent
          label="R&D"
          amount={budgetInput("rd", "R&D")}
          pct={pctOfRevenue(daily.rd)}
          note={
            rdFundsProduct ? (
              <span>
                {`${rdNet >= 0 ? "+" : ""}${rdNet.toFixed(2)}/turn (now ${Math.round(currentRd)}). `}
                <span className="text-warning">
                  {rdFundedProject.label} development takes {Math.round(rdDevelopmentShare * 100)}%
                  of this budget ({money.fmt(rdRemainingCost)} still to pay). The rest goes to
                  research.
                </span>
              </span>
            ) : daily.rd > 0 ? (
              `${rdNet >= 0 ? "+" : ""}${rdNet.toFixed(2)}/turn (now ${Math.round(currentRd)}). Innovation ${innovationPct.toFixed(0)}% every ${RD_INNOVATION_INTERVAL} turns; diminishing above ${RD_DIMINISHING_THRESHOLD}${researchClimateNote}`
            ) : currentRd > 0 ? (
              <span className="text-warning">
                Decaying {(currentRd * RD_DECAY_RATE).toFixed(2)}/turn
              </span>
            ) : (
              "No spend"
            )
          }
        />
        <StatementLine
          indent
          label="CEO salary"
          amount={
            maySetOwnSalary ? (
              <span className="inline-flex items-center gap-1">
                <span className="text-body-sm text-muted">{symbol}</span>
                <input
                  type="text"
                  inputMode="numeric"
                  aria-label={`CEO salary budget ${suffix}`}
                  placeholder="0"
                  value={salaryDraft ?? salaryDisplay}
                  onFocus={() => setSalaryDraft((prev) => prev ?? salaryDisplay)}
                  onChange={(e) => setSalaryDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                  }}
                  className={`h-7 w-32 rounded-md border bg-background px-2 text-right text-body-sm tabular-nums text-foreground focus:border-foreground focus:outline-none ${
                    salaryDraft != null && salaryDraft !== salaryDisplay
                      ? "border-foreground/70"
                      : "border-card-border"
                  }`}
                />
              </span>
            ) : (
              cost(ceoSalary)
            )
          }
          pct={pctOfRevenue(pendingSalary)}
          note={
            maySetOwnSalary
              ? `You own all of this private company, so you set your own pay. Capped at 1.25x revenue (${money.fmt(scale(maxCeoSalary))}${suffix})`
              : `Set by the board. Capped at 1.25x revenue (${money.fmt(scale(maxCeoSalary))}${suffix})`
          }
        />
        <tr>
          <td
            colSpan={4}
            className="border-b border-card-border/60 py-2 pl-4 pr-2 text-body-sm text-muted"
          >
            {maySetOwnSalary ? (
              <div className="flex flex-wrap items-center gap-2">
                <span>
                  There is no board chair on a company you own outright, so you set your salary
                  here. It is paid from company cash each turn, and Save budgets saves it too.
                </span>
                <SmallButton
                  onClick={() => {
                    void saveOwnSalary();
                  }}
                  disabled={salarySaving}
                >
                  {salarySaving ? "Saving..." : "Save salary"}
                </SmallButton>
                <InlineStatus message={salaryStatus.error} tone="error" />
                <InlineStatus message={salaryStatus.success} tone="success" />
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span>{ceoPayRouteNote}</span>
                {onOpenBoard && (
                  <SmallButton onClick={() => onOpenBoard(viewerIsChair ? "director" : "seats")}>
                    {viewerIsChair ? "Open Director desk" : "Open Seats & elections"}
                  </SmallButton>
                )}
              </div>
            )}
          </td>
        </tr>
        <StatementLine
          indent
          label="Total overhead"
          amount={
            <span className={isOverCap ? "text-error" : undefined}>
              ({money.fmt(scale(combined))})
            </span>
          }
          pct={revenue > 0 ? `${overheadPct.toFixed(1)}%` : null}
          note={
            <span className={isOverCap ? "text-error" : undefined}>
              Cap 150% of revenue, {money.fmt(scale(maxOverhead))}
              {suffix}
              {isOverCap
                ? revenue > 0
                  ? ". Lower a budget to save."
                  : ". No revenue, so no positive budgets."
                : ""}
            </span>
          }
        />
        {dirty && (
          <StatementLine
            indent
            label="Change from edits"
            amount={money.fmtSigned(scale(storedCombined - combined))}
            amountClass={signTone(storedCombined - combined)}
            note="To operating income once saved, before tax."
          />
        )}
        <tr>
          <td colSpan={4} className="border-b border-card-border/60 py-2">
            <div className="flex flex-wrap items-center justify-end gap-2">
              <InlineStatus message={budgetError} tone="error" />
              <InlineStatus message={budgetSuccess} tone="success" />
              <SmallButton
                onClick={reset}
                disabled={saving || (!dirty && Object.keys(drafts).length === 0)}
              >
                Reset
              </SmallButton>
              <SmallButton
                tone="primary"
                disabled={saving || salarySaving || isOverCap}
                onClick={async () => {
                  // Save budgets covers every row in the panel, including an
                  // edited owner-CEO salary. Stop if the salary is refused so
                  // the CEO is not told budgets saved while pay did not.
                  if (salaryDirty && !(await saveOwnSalary({ refresh: false }))) return;
                  flushSync(() => commitAll());
                  onSaveSettings();
                }}
              >
                {saving ? "Saving" : "Save budgets"}
              </SmallButton>
            </div>
          </td>
        </tr>

        {costLine("Regulatory compliance", financials.regulatoryBurden)}
        {costLine("Pension contributions", financials.pensionContributionCost)}
        {costLine("Pension deficit top-up", financials.pensionTopUpCost)}
        <StatementLine
          label="Operating income"
          amount={money.fmtSigned(
            scale(
              dirty
                ? financials.operatingIncome + (storedCombined - combined)
                : financials.operatingIncome
            )
          )}
          amountClass={signTone(
            dirty
              ? financials.operatingIncome + (storedCombined - combined)
              : financials.operatingIncome
          )}
          pct={pctOfRevenue(
            dirty
              ? financials.operatingIncome + (storedCombined - combined)
              : financials.operatingIncome
          )}
          note={dirty ? "Projected with unsaved budget edits" : undefined}
          strong
          title={
            dirty
              ? "Projected earnings before interest and tax with unsaved budget edits."
              : "Earnings before interest and tax, at the saved budgets."
          }
        />
        {tax > 0 && passThroughOwnerTax > 0 && (
          <>
            <StatementLine
              indent
              label={
                passThroughPhase < 1
                  ? `Owner tax on pass-through profit (${Math.round(passThroughPhase * 100)}% phased in)`
                  : "Owner tax on pass-through profit"
              }
              amount={cost(passThroughOwnerTax)}
              pct={pctOfRevenue(passThroughOwnerTax)}
              title="Owners of a pass-through are taxed on their full share of the profit, paid out or not. The company pays it for them, so payouts are not taxed again."
            />
            {otherTax > 0 && (
              <StatementLine
                indent
                label="Other tax"
                amount={cost(otherTax)}
                pct={pctOfRevenue(otherTax)}
              />
            )}
          </>
        )}
        {tax > 0 && passThroughOwnerTax <= 0 && (
          <StatementLine indent label="Corporate tax" amount={cost(tax)} pct={pctOfRevenue(tax)} />
        )}
        {(financials.bankLoanInterestCost ?? 0) > 0 && (
          <StatementLine
            indent
            label="Bank loan interest"
            amount={cost(financials.bankLoanInterestCost ?? 0)}
            pct={pctOfRevenue(financials.bankLoanInterestCost ?? 0)}
            note={
              (financials.bankLoanPrincipalCost ?? 0) > 0
                ? `tax-deductible · plus ${money.fmt(scale(financials.bankLoanPrincipalCost ?? 0))} scheduled principal`
                : "tax-deductible"
            }
          />
        )}
        {financials.bondInterestCost > 0 && (
          <StatementLine indent label="Bond interest" amount={cost(financials.bondInterestCost)} />
        )}
        {financials.governmentBondSubsidy > 0 && (
          <StatementLine
            indent
            label="Government bond subsidy"
            amount={money.fmt(scale(financials.governmentBondSubsidy))}
          />
        )}
        {financials.imfFacilityInterestPaidDaily > 0 && (
          <StatementLine
            indent
            label="IMF facility interest"
            amount={cost(financials.imfFacilityInterestPaidDaily)}
          />
        )}
        {financials.bondCouponIncome > 0 && (
          <StatementLine
            indent
            label="Bond coupon income"
            amount={money.fmt(scale(financials.bondCouponIncome))}
            note={bondCouponNote(couponStatus, money.fmt, scale)}
          />
        )}
        {financials.imfFacilityInterestReceivedDaily > 0 && (
          <StatementLine
            indent
            label="IMF interest income"
            amount={money.fmt(scale(financials.imfFacilityInterestReceivedDaily))}
          />
        )}
        {financials.dividendIncomeReceived > 0 && (
          <StatementLine
            indent
            label="Dividend income"
            amount={money.fmt(scale(financials.dividendIncomeReceived))}
          />
        )}
        <StatementLine
          label="Net income, forecast"
          amount={money.fmtSigned(scale(financials.income))}
          amountClass={signTone(financials.income)}
          pct={pctOfRevenue(financials.income)}
          strong
          title="Projected from the saved budgets and current rates."
        />
        {basis.isRealized && (
          <>
            <StatementGroup>
              {financials.realizedIncomeTurn != null
                ? `Last turn recorded (turn ${financials.realizedIncomeTurn})`
                : "Last turn recorded"}
            </StatementGroup>
            <StatementLine
              indent
              label="Difference from forecast"
              amount={money.fmtSigned(scale(basis.netIncome - financials.income))}
              amountClass={signTone(basis.netIncome - financials.income)}
              note={forecastGapNote(couponStatus, money.fmt, scale)}
            />
            <StatementLine
              label={
                financials.historicalBondFeesUnavailable
                  ? "Net income, last turn estimate"
                  : "Net income, last turn"
              }
              amount={money.fmtSigned(scale(basis.netIncome))}
              amountClass={signTone(basis.netIncome)}
              pct={pctOfRevenue(basis.netIncome)}
              strong
              title="What the engine booked last turn. The lines above are the current forecast and can differ."
            />
          </>
        )}
      </StatementTable>
    </DenseSection>
  );
}
