"use client";

import type { MilitaryUnitView, ForceSummaryView } from "../../useCabinetOffice";
import { getBranches } from "@/lib/constants/military";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { SectionCard } from "../dossier/SectionCard";
import { Meter } from "../dossier/Meter";
import { fmtMoneyAbs } from "./militaryUi";

export function MilitaryBudgetTab({
  countryId,
  units,
  forceSummary,
  currencySymbol,
  liveYear = null,
}: {
  countryId: string;
  units: MilitaryUnitView[];
  forceSummary: ForceSummaryView;
  currencySymbol: string;
  /** Live in-game year for era-gated branches (null = modern catalog). */
  liveYear?: number | null;
}) {
  // Real money on both sides: what the line brings in each turn against what the
  // standing force costs to sustain.

  const income = forceSummary.appropriationAccrual;
  const upkeep = forceSummary.appropriationUpkeep;
  const use = income > 0 ? upkeep / income : upkeep > 0 ? 1 : 0;
  const over = income > 0 && upkeep > income;
  const remaining = income - upkeep;
  const enactedLine = income > 0 ? income * TURNS_PER_YEAR : 0;
  const countryCode = countryId.toLowerCase();

  // `effectiveUpkeep` and the category split are shares of the abstract upkeep aggregate;
  // this converts a share of it into the real money the appropriation is charged.
  const toMoney = (share: number) =>
    forceSummary.totalUpkeep > 0 ? (share / forceSummary.totalUpkeep) * upkeep : 0;

  const branches = getBranches(countryId, liveYear);
  const branchCosts = branches
    .map((b) => ({
      abbr: b.abbr,
      cost: units.filter((u) => u.branchId === b.id).reduce((s, u) => s + u.effectiveUpkeep, 0),
    }))
    .filter((b) => b.cost > 0)
    .sort((a, b) => b.cost - a.cost);
  const maxCost = Math.max(...branchCosts.map((b) => b.cost), 1);

  const total = forceSummary.totalUpkeep;
  const categories: Array<[string, number, string]> = [
    ["Personnel & pay", total * 0.42, "#3b82f6"],
    ["Operations & maintenance", total * 0.3, "#eab308"],
    ["Procurement", total * 0.18, "#22c55e"],
    ["R&D / modernization", total * 0.1, "#a855f7"],
  ];

  return (
    <div className="space-y-4">
      <SectionCard
        title="Defence account"
        sub="What the enacted line accrues each turn against what the force costs to sustain"
      >
        <div className="flex items-end justify-between">
          <div>
            <div className="dossier-label text-muted">Force upkeep / turn</div>
            <div
              className={`tabular mt-1 text-heading font-bold ${over ? "text-error" : "text-foreground"}`}
            >
              {fmtMoneyAbs(currencySymbol, upkeep)}
            </div>
          </div>
          <div className="text-right">
            <div className="dossier-label text-muted">
              {over ? "Drawn from reserve" : "Left to spend"}
            </div>
            <div
              className={`tabular mt-1 text-heading font-bold ${over ? "text-error" : "text-success"}`}
            >
              {fmtMoneyAbs(currencySymbol, Math.abs(remaining))}
            </div>
          </div>
        </div>
        <div className="mt-3">
          <Meter
            value={Math.min(100, use * 100)}
            color={over ? "linear-gradient(90deg,#b91c1c,#ef4444)" : "var(--gov)"}
            height={10}
          />
        </div>
        <div className="mt-1 flex justify-between text-body-sm text-muted">
          <span>{Math.round(use * 100)}% of each turn&apos;s accrual</span>
          {over ? (
            <span className="font-semibold text-error">Overspend → budget-balance penalty</span>
          ) : (
            <span>Accrues {fmtMoneyAbs(currencySymbol, income)}/turn</span>
          )}
        </div>
        <div className="mt-3 grid grid-cols-2 gap-3 text-body-sm">
          <div className="flex justify-between rounded-lg border border-card-border bg-card-muted px-3 py-2">
            <span className="text-muted">Enacted line / year</span>
            <span className="tabular text-foreground">
              {fmtMoneyAbs(currencySymbol, enactedLine)}
            </span>
          </div>
          <div className="flex justify-between rounded-lg border border-card-border bg-card-muted px-3 py-2">
            <span className="text-muted">Appropriation balance</span>
            <span className="tabular text-foreground">
              {fmtMoneyAbs(currencySymbol, forceSummary.appropriation)}
            </span>
          </div>
        </div>
        <p className="mt-3 text-body-sm leading-relaxed text-muted">
          This tab does not set the line. Raise or cut defence spending by proposing a defence bill
          in the legislature; the national budget page shows the booked category.
        </p>
        <div className="mt-2 flex flex-wrap gap-3 text-body-sm font-semibold">
          <a href={`/country/${countryCode}/legislature`} className="text-gov-soft hover:underline">
            Propose a defence bill
          </a>
          <a href={`/country/${countryCode}/budget`} className="text-gov-soft hover:underline">
            National budget
          </a>
        </div>
      </SectionCard>

      <div className="grid gap-4 lg:grid-cols-2">
        <SectionCard title="Cost of force · by branch" sub="Share of each turn's accrual">
          <div className="space-y-2.5">
            {branchCosts.length === 0 && (
              <div className="text-body-sm text-muted">No units in service.</div>
            )}
            {branchCosts.map((b) => (
              <div key={b.abbr} className="flex items-center gap-3">
                <span className="w-16 shrink-0 truncate text-body-sm text-foreground">
                  {b.abbr}
                </span>
                <div className="flex-1">
                  <Meter value={(b.cost / maxCost) * 100} height={6} />
                </div>
                <span className="mono w-16 shrink-0 text-right text-body-sm font-semibold tabular text-foreground">
                  {fmtMoneyAbs(currencySymbol, toMoney(b.cost))}
                </span>
              </div>
            ))}
          </div>
        </SectionCard>

        <SectionCard title="Spending by category" sub="Illustrative split of the per-turn charge">
          {categories.map(([label, val, col]) => (
            <div
              key={label}
              className="flex items-center justify-between border-b border-card-border py-2 last:border-0"
            >
              <span className="flex items-center gap-2 text-body-sm text-muted">
                <span className="h-2.5 w-2.5 rounded-sm" style={{ background: col }} />
                {label}
              </span>
              <span className="tabular text-body-sm font-semibold text-foreground">
                {fmtMoneyAbs(currencySymbol, toMoney(val))}
              </span>
            </div>
          ))}
        </SectionCard>
      </div>
    </div>
  );
}
