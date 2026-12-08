"use client";

import { useState, type ReactNode } from "react";
import type { SupplyPlan } from "@/lib/appropriations/rules";
import { projectSupplyStatement, type SupplyStatement } from "@/lib/appropriations/rules/statement";

import {
  statementForUSAppropriation,
  US_APPROPRIATIONS,
} from "@/lib/appropriations/rules/usAppropriations";

type StatementLine = SupplyStatement["lines"][number];

const kindLabels = {
  annual: "Annual appropriation",
  standing: "Protected by standing law",
  external: "Funded separately",
  credit: "Offsetting credit",
  unitemized: "Other booked spending",
  unpriced: "Program authorization",
};

const basisLabels = {
  "national-budget": "National budget",
  "department-authority": "Department spending authority",
  "state-budget": "State budget",
  "regional-budget": "Regional budget",
};

const field = "rounded border border-card-border bg-background px-3 py-2 text-foreground";
const numeric = "min-w-0 break-words px-1 py-2 align-top tabular-nums md:text-right";
const columnLabel = "block text-xs font-medium text-muted md:hidden";

function subtotal(lines: StatementLine[], key: "currentAnnual" | "proposedAnnual"): number | null {
  const amounts = lines.flatMap((line) => {
    const value = line[key];
    return value === null ? [] : [value];
  });
  return amounts.length ? amounts.reduce((sum, amount) => sum + amount, 0) : null;
}

function spendingGroups(statement: SupplyStatement, currentOnly: boolean) {
  if (currentOnly) {
    const scopes = [
      ...US_APPROPRIATIONS,
      { id: null, shortTitle: "Standing and separately funded spending" },
    ];
    return scopes.map(({ id, shortTitle: name }) => {
      const slice = statementForUSAppropriation(statement, id);
      return { name, lines: slice.lines, current: slice.currentTotal };
    });
  }
  const categories = new Map<string, StatementLine[]>();
  for (const line of statement.lines) {
    const group = categories.get(line.category);
    if (group) group.push(line);
    else categories.set(line.category, [line]);
  }
  return Array.from(categories, ([name, lines]) => ({
    name,
    lines,
    current: subtotal(lines, "currentAnnual"),
  }));
}

export function SupplyStatementTable({
  statement,
  plan,
  rateControl,
  currentOnly = false,
}: {
  statement: SupplyStatement;
  plan: SupplyPlan;
  rateControl?: (line: StatementLine) => ReactNode;
  currentOnly?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [changedOnly, setChangedOnly] = useState(false);
  const money = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: statement.currencyCode,
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
  const amount = (value: number | null) => (value === null ? "Unavailable" : money.format(value));
  const annualChange =
    statement.currentTotal === null || statement.proposedTotal === null
      ? null
      : statement.proposedTotal - statement.currentTotal;
  const amendments = new Set(plan.lines.map((line) => line.programId));
  const neutral = projectSupplyStatement(statement, {
    periodStart: plan.periodStart,
    kind: plan.kind,
    lines: [],
  });
  const renewalAmounts = new Map(neutral.lines.map((line) => [line.id, line.proposedAnnual]));
  const amendmentEffects = new Map<string, number | null>();
  for (const line of statement.lines) {
    if (line.programId === null || !amendments.has(line.programId)) continue;
    const renewed = renewalAmounts.get(line.id);
    amendmentEffects.set(
      line.id,
      renewed == null || line.proposedAnnual === null ? null : line.proposedAnnual - renewed
    );
  }
  const effects = Array.from(amendmentEffects.values());
  const amendmentTotal = effects.reduce<number | null>(
    (sum, value) => (sum === null || value === null ? null : sum + value),
    0
  );
  const signed = (value: number | null) => (value !== null && value > 0 ? "+" : "") + amount(value);
  const term = query.trim().toLowerCase();
  const groups = spendingGroups(statement, currentOnly)
    .map(({ name, lines, current }) => ({
      name,
      lines,
      current,
      visible: lines.filter(
        (line) =>
          (!changedOnly || (line.programId !== null && amendments.has(line.programId))) &&
          [name, line.title, line.category, line.kind, kindLabels[line.kind]].some((text) =>
            text.toLowerCase().includes(term)
          )
      ),
    }))
    .filter((group) => group.visible.length > 0 || (currentOnly && !term && !group.lines.length));
  const visibleCount = groups.reduce((sum, group) => sum + group.visible.length, 0);
  const continuation = plan.kind === "continuation";
  const totals: [string, number | null][] = [
    [plan.packageId ? "Bill baseline" : "Budget baseline", statement.baselineTotal],
    [currentOnly ? "In force" : "In force before bill", statement.currentTotal],
  ];
  if (!currentOnly) {
    totals.push(
      [
        statement.unpricedChanges ? "Proposed at known amounts" : "Proposed",
        statement.proposedTotal,
      ],
      [statement.unpricedChanges ? "Change at known amounts" : "Change from in force", annualChange]
    );
  }

  return (
    <section className="min-w-0 space-y-4 rounded-xl border border-card-border bg-card p-4">
      <div>
        <h2 className="text-lg font-semibold">
          {currentOnly
            ? "Full federal spending statement"
            : plan.packageId
              ? "Bill spending statement"
              : "Government spending statement"}
        </h2>
        <p className="text-body-sm text-muted">
          {statement.fiscalYear !== null && `Fiscal year ${statement.fiscalYear}. `}
          Fiscal period beginning on turn {plan.periodStart}.{" "}
          {plan.packageId ? "Annual authority covered by this bill" : basisLabels[statement.basis]}.
          Annual amounts in {statement.currencyCode}.
        </p>
      </div>
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {totals.map(([label, value]) => (
          <div key={label} className="min-w-0 rounded-lg border border-card-border p-3">
            <dt className="text-body-sm text-muted">{label}</dt>
            <dd className="break-words text-lg font-semibold tabular-nums">
              {label.startsWith("Change") ? signed(value) : amount(value)}
            </dd>
          </div>
        ))}
        {!currentOnly && (
          <div className="min-w-0 rounded-lg border border-card-border bg-background p-3 sm:col-span-2">
            <dt className="text-body-sm font-medium">Change from renewing existing rates</dt>
            <dd className="break-words text-lg font-semibold tabular-nums">
              {signed(amendmentTotal)}
            </dd>
            <dd className="text-body-sm text-muted">
              {amendmentTotal === null
                ? "At least one amended rate has no separate booked amount."
                : "Only the sponsor's rate amendments contribute to this figure."}
            </dd>
          </div>
        )}
      </dl>
      <div className="space-y-1 text-body-sm">
        <p>
          The baseline values each program at its enacted level. Funding in force uses the rates on
          turn {statement.asOfTurn}.{" "}
          {currentOnly
            ? "This ledger includes statutory payments, debt service and separately funded accounts."
            : "Proposed spending includes renewals, restorations and rate changes."}
        </p>
        {continuation && (
          <p>Amounts are annualized. This resolution continues funding for up to four turns.</p>
        )}
        {!statement.complete && (
          <p className="text-warning">
            The budget record is incomplete. Some totals may be unavailable.
          </p>
        )}
        {statement.unpricedChanges && (
          <p className="text-warning">
            Some programs with a funding change have no separate booked amount. Their financial
            effect is unknown and is excluded from the change shown.
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-end gap-3 border-t border-card-border pt-4">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-body-sm font-medium">
          Find a program or category
          <input
            type="search"
            className={field}
            value={query}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        {!currentOnly && (
          <label className="flex flex-col gap-1 text-body-sm font-medium">
            Show funding lines
            <select
              className={field}
              value={changedOnly ? "amended" : "all"}
              onChange={(event) => setChangedOnly(event.target.value === "amended")}
            >
              <option value="all">All funding lines</option>
              <option value="amended">Amended rates only</option>
            </select>
          </label>
        )}
        {(query || changedOnly) && (
          <button
            type="button"
            className="py-2 text-body-sm text-primary-ink underline"
            onClick={() => {
              setQuery("");
              setChangedOnly(false);
            }}
          >
            Show all lines
          </button>
        )}
      </div>
      <p className="text-body-sm text-muted" aria-live="polite">
        Showing {visibleCount} of {statement.lines.length} funding lines.
        {!currentOnly && ` ${amendments.size} amended ${amendments.size === 1 ? "rate" : "rates"}.`}
      </p>
      {groups.length > 0 ? (
        <table className="block w-full text-left text-body-sm md:table">
          <caption className="sr-only">Annual spending by category and program</caption>
          <thead className="hidden text-xs text-muted md:table-header-group">
            <tr>
              <th scope="col" className="py-2">
                Program or obligation
              </th>
              <th scope="col" className="px-1 py-2 text-right">
                In force
              </th>
              {!currentOnly && (
                <th scope="col" className="px-1 py-2 text-right">
                  Proposed
                </th>
              )}
            </tr>
          </thead>
          {groups.map(({ name, lines, visible, current }) => (
            <tbody key={name} className="block md:table-row-group">
              <tr className="grid grid-cols-2 border-y border-card-border bg-background md:table-row">
                <th scope="rowgroup" className="col-span-2 px-1 py-2 align-top">
                  {name}
                  <span className="block text-xs font-normal text-muted">
                    {lines.some(
                      (line) => line.proposedAnnual === null || line.currentAnnual === null
                    )
                      ? "Priced category subtotal"
                      : !lines.length
                        ? "No booked lines"
                        : currentOnly
                          ? "In-force subtotal"
                          : "Full category subtotal"}
                  </span>
                </th>
                <td className={numeric}>
                  <span className={columnLabel}>In force</span>
                  {amount(current)}
                </td>
                {!currentOnly && (
                  <td className={numeric}>
                    <span className={columnLabel}>Proposed</span>
                    {amount(subtotal(lines, "proposedAnnual"))}
                  </td>
                )}
              </tr>
              {visible.map((line) => (
                <tr
                  key={line.id}
                  className="grid grid-cols-2 border-b border-card-border md:table-row"
                >
                  <th scope="row" className="col-span-2 py-2 pr-2 align-top font-medium">
                    {line.title}
                    <span className="block text-xs font-normal text-muted">
                      {line.kind === "unpriced" && line.fixed && "Protected by standing law · "}
                      {kindLabels[line.kind]}
                      {currentOnly && ` · ${line.category}`}
                      {!currentOnly &&
                        line.programId !== null &&
                        line.editable &&
                        (amendments.has(line.programId) ? " · Amended rate" : " · Renewed rate")}
                    </span>
                    <span className="block text-xs font-normal text-muted">
                      {line.baselineAnnual === null
                        ? "No separate amount recorded"
                        : `Baseline ${amount(line.baselineAnnual)}`}
                    </span>
                  </th>
                  <td className={numeric}>
                    <span className={columnLabel}>In force</span>
                    {amount(line.currentAnnual)}
                    {line.currentPercent !== null && (
                      <span className="block text-xs text-muted">
                        {line.currentPercent}% active
                      </span>
                    )}
                  </td>
                  {!currentOnly && (
                    <td className={numeric}>
                      <span className={columnLabel}>Proposed</span>
                      {amount(line.proposedAnnual)}
                      {amendmentEffects.has(line.id) && (
                        <span className="block text-xs font-medium">
                          {signed(amendmentEffects.get(line.id) ?? null)} vs renewal
                        </span>
                      )}
                      {rateControl?.(line) ??
                        (line.proposedPercent !== null && (
                          <span className="block text-xs text-muted">
                            {line.proposedPercent}% proposed
                          </span>
                        ))}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      ) : (
        <p className="text-body-sm">
          {statement.lines.length === 0
            ? plan.packageId
              ? "This budget records no annual spending lines for this bill."
              : "No funding lines are available for this budget."
            : "No funding lines match these filters."}
        </p>
      )}
      {statement.bookedReference && (
        <details className="rounded-lg border border-card-border p-3 text-body-sm">
          <summary className="cursor-pointer font-semibold">Published budget for reference</summary>
          <p className="my-2">
            These figures are reported separately from the department spending above.
          </p>
          <dl className="space-y-1">
            {statement.bookedReference.lines.map((line) => (
              <div key={line.title} className="flex justify-between gap-3">
                <dt>{line.title}</dt>
                <dd className="tabular-nums">{amount(line.annual)}</dd>
              </div>
            ))}
            <div className="flex justify-between gap-3 border-t border-card-border pt-2 font-semibold">
              <dt>Published total</dt>
              <dd>{amount(statement.bookedReference.total)}</dd>
            </div>
          </dl>
        </details>
      )}
    </section>
  );
}
