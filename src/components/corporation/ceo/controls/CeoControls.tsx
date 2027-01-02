"use client";

import { useMemo, useState } from "react";
import { scaleMoney } from "@/lib/constants/moneyTimescale";
import { DIVIDEND_COOLDOWN_MS } from "@/lib/constants/corporationsClient";
import { budgetStrength, budgetStrengthText } from "@/lib/corporations/rules/budgetStrength";
import { scopedChange } from "@/lib/corporations/rules/companyControls";
import type { CompanyControlsView } from "@/lib/corporations/queries/corporationDetail/companyControls";
import type { CorporationDetail, Financials, SectorDetail } from "../../CorporationPageTypes";
import { useCorpMoney } from "../../dense/DenseKit";
import { apiErrorText } from "@/lib/errors/catalog";
import {
  CorporateControlPanel,
  type BudgetKey,
  type ControlPanelCompany,
  type ControlPanelSettings,
} from "./CorporateControlPanel";

const BUDGET_FIELDS = {
  marketing: "marketingBudget",
  logistics: "logisticsBudget",
  research: "rdBudget",
} as const;
const BUDGET_KEYS = Object.keys(BUDGET_FIELDS) as BudgetKey[];
const HOUR_MS = 60 * 60 * 1000;

async function post(url: string, body: unknown): Promise<string | null> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (response.ok) return null;
    return apiErrorText(await response.json().catch(() => ({})), "Could not save");
  } catch {
    return "Network error";
  }
}

/** The control panel fed from the company's own figures, sending only what the CEO moved. */
export function CeoControls({
  corporation,
  financials,
  sectors,
  controls,
  corpId,
  onRefresh,
}: {
  corporation: CorporationDetail;
  financials: Financials;
  sectors: readonly SectorDetail[];
  /** Absent in a world without plants: only the company's own budgets and payout remain. */
  controls?: CompanyControlsView;
  corpId: string;
  onRefresh: () => void | Promise<void>;
}) {
  const money = useCorpMoney(corporation.liquidCurrencyCode, corporation.countryId);
  const [openedAt] = useState(() => Date.now());
  const revenue = financials.totalRevenue;

  const saved = useMemo<ControlPanelSettings>(() => {
    // Two decimals: finer than any step, and rounding a budget to whole money never shows as a change.
    const share = (daily: number | undefined) =>
      revenue > 0 ? Math.round(((daily ?? 0) / revenue) * 10_000) / 100 : 0;
    return {
      pricing: controls?.pricing ?? {
        company: { target: 0, floor: null, tolerance: "quick", inputs: "normal" },
        byGood: {},
      },
      production: controls?.production ?? {
        company: { output: 0, plantsRunning: 100 },
        byGood: {},
      },
      wage: controls?.wage ?? 100,
      dividend: corporation.dividendRate ?? 0,
      marketing: share(corporation.marketingBudget),
      logistics: share(corporation.logisticsBudget),
      research: share(corporation.rdBudget),
      expansion: controls?.expansion.sharePct ?? 0,
      expansionFocus: controls?.expansion.focus ?? "profit",
    };
  }, [controls, corporation, revenue]);

  const siteName = (sectorId: string) => {
    const site = sectors.find((sector) => sector._id === sectorId);
    return site
      ? (site.displayName ?? `${site.stateName} ${site.sectorLabel}`)
      : "a site you no longer own";
  };
  const perTurn = (daily: number) => scaleMoney(daily, "turn");
  const policyRate = financials.dividendPolicyRate ?? financials.effectiveDividendRate;
  const changedAt = corporation.lastDividendChange
    ? new Date(corporation.lastDividendChange).getTime()
    : null;

  const company: ControlPanelCompany = {
    revenuePerTurn: perTurn(revenue),
    incomePerTurn: perTurn(financials.income),
    wageBillPerTurn: perTurn(financials.laborCosts),
    wageFloors: controls?.wageFloors ?? [],
    dividendFloor: policyRate > (corporation.dividendRate ?? 0) ? policyRate : null,
    dividendWaitHours:
      changedAt === null
        ? 0
        : Math.max(0, Math.ceil((changedAt + DIVIDEND_COOLDOWN_MS - openedAt) / HOUR_MS)),
    expansion: {
      saved: controls?.expansion.saved ?? 0,
      hold: controls?.expansion.hold ?? null,
      next: controls?.expansion.next
        ? {
            site: siteName(controls.expansion.next.sectorId),
            cost: controls.expansion.next.cost,
          }
        : null,
      lastOrders: (controls?.expansion.lastOrders ?? []).map(({ sectorId, ...order }) => ({
        ...order,
        site: siteName(sectorId),
      })),
    },
    exceptions: {
      pricing: controls?.pricingExceptions ?? 0,
      production: controls?.productionExceptions ?? 0,
      wage: controls?.wageExceptions ?? 0,
    },
    autopilot: corporation.autopilot?.runs ?? null,
  };

  const apply = async (next: ControlPanelSettings): Promise<{ ok: boolean; error?: string }> => {
    const base = `/api/corporations/${corpId}`;
    const requests: { what: string; url: string; body: Record<string, unknown> }[] = [];

    const pricing = scopedChange(saved.pricing, next.pricing);
    const production = scopedChange(saved.production, next.production);
    const expands =
      next.expansion !== saved.expansion || next.expansionFocus !== saved.expansionFocus;
    const sites = {
      ...(pricing ? { pricing } : {}),
      ...(production ? { production } : {}),
      ...(next.wage !== saved.wage ? { wage: next.wage } : {}),
      ...(expands ? { expansion: { sharePct: next.expansion, focus: next.expansionFocus } } : {}),
    };
    if (Object.keys(sites).length > 0)
      requests.push({
        what: "Site settings",
        url: `${base}/sectors/bulk`,
        body: { controls: sites },
      });

    const budgets = BUDGET_KEYS.filter((key) => next[key] !== saved[key]);
    if (budgets.length > 0)
      requests.push({
        what: "Budgets",
        url: `${base}/settings`,
        body: Object.fromEntries(
          budgets.map((key) => [BUDGET_FIELDS[key], Math.round((next[key] / 100) * revenue)])
        ),
      });
    if (next.dividend !== saved.dividend)
      requests.push({
        what: "Dividend",
        url: `${base}/dividends`,
        body: { dividendRate: next.dividend },
      });

    const failed: string[] = [];
    for (const { what, url, body } of requests) {
      const error = await post(url, body);
      if (error) failed.push(`${what} not saved: ${error}`);
    }
    if (failed.length < requests.length) await onRefresh();
    return failed.length > 0 ? { ok: false, error: failed.join(" ") } : { ok: true };
  };

  return (
    <CorporateControlPanel
      goods={controls?.goods ?? []}
      company={company}
      saved={saved}
      onApply={apply}
      formatMoney={money.fmt}
      budgetEffect={(budget, sharePct) =>
        budgetStrengthText(
          budgetStrength(corporation, budget, money.toAnchor((revenue * sharePct) / 100))
        )
      }
    />
  );
}
