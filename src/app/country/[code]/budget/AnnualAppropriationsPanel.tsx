"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { readNationalAnnualBudget } from "@/lib/budget/nationalAnnualBudget";
import type { AnnualAppropriationCountry } from "@/lib/budget/rules/annualAppropriations";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  calculateLiveFiscalImpactPreview,
  type CountryFiscalBaseline,
} from "@/lib/legislature/rules/fiscalImpactPreview";
import { LiveFiscalImpactPreviewPanel } from "@/components/legislation/LiveFiscalImpactPreviewPanel";

export function AnnualAppropriationsPanel({
  countryId,
  reloadNonce,
  formatMoney,
  readOnly = false,
  currencyCode,
  fiscalBaseline,
}: {
  readOnly?: boolean;
  countryId: AnnualAppropriationCountry;
  reloadNonce: number;
  formatMoney: (amount: number) => string;
  currencyCode?: CurrencyCode;
  fiscalBaseline?: CountryFiscalBaseline | null;
}) {
  const endpoint = `/api/country/${countryId.toLowerCase()}/budget`;
  const [budget, setBudget] = useState<Awaited<ReturnType<typeof readNationalAnnualBudget>>>(null);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const fetchBudget = useCallback(
    async (signal?: AbortSignal): Promise<Awaited<ReturnType<typeof readNationalAnnualBudget>>> => {
      const response = await fetch(endpoint, { signal, cache: "no-store" });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("Could not load annual appropriations.");
      return response.json();
    },
    [endpoint]
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchBudget(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setBudget(data);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError("Could not load annual appropriations.");
      });
    return () => controller.abort();
  }, [fetchBudget, reloadNonce]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!budget || busy || readOnly) return;
    const limits = budget.departments.flatMap(({ departmentId }) => {
      const value = inputs[departmentId]?.trim();
      return value ? [{ departmentId, discretionaryLimit: Number(value) }] : [];
    });
    if (
      !limits.length ||
      limits.some(
        ({ discretionaryLimit }) =>
          !Number.isSafeInteger(discretionaryLimit) || discretionaryLimit < 0
      )
    ) {
      setError("Enter at least one spending limit in whole currency units.");
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fiscalYear: budget.fiscalYear, limits }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error || "Could not table the annual budget.");
      }
      setInputs({});
      setBudget(await fetchBudget());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not table the annual budget.");
    } finally {
      setBusy(false);
    }
  }

  if (!budget)
    return error ? (
      <p role="alert" className="text-body text-error">
        {error}
      </p>
    ) : null;
  const canTable = !readOnly && budget.canTable;
  const proposed = new Map(
    budget.proposal?.limits.map(({ departmentId, discretionaryLimit }) => [
      departmentId,
      discretionaryLimit,
    ])
  );
  const approved = new Map(
    budget.currentAuthority?.limits.map(({ departmentId, discretionaryLimit }) => [
      departmentId,
      discretionaryLimit,
    ])
  );
  const departments = budget.departments.filter(
    ({ departmentId, discretionaryDemand }) =>
      discretionaryDemand > 0 || approved.has(departmentId) || proposed.has(departmentId)
  );
  const draftEntries = departments.flatMap(({ departmentId, name, discretionaryDemand }) => {
    const raw = inputs[departmentId]?.trim();
    if (!raw) return [];
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < 0) return [];
    return [{ departmentId, name, value, demand: discretionaryDemand }];
  });
  const draftTotal = draftEntries.reduce((sum, entry) => sum + entry.value, 0);
  const draftDemandTotal = draftEntries.reduce((sum, entry) => sum + entry.demand, 0);
  const fiscalPreview = calculateLiveFiscalImpactPreview({
    baseline: fiscalBaseline ?? null,
    spendingProposals: draftEntries.map((entry) => ({
      id: entry.departmentId,
      label: entry.name,
      currentAnnualCost: entry.demand,
      proposedAnnualCost: Math.min(entry.demand, entry.value),
    })),
  });

  return (
    <section className="space-y-4 rounded-xl border border-card-border bg-card p-5">
      <div>
        <h2 className="text-heading font-semibold text-foreground">Annual spending limits</h2>
        <p className="mt-1 text-body-sm text-muted">
          Fiscal year {budget.fiscalYear}.{" "}
          {budget.enforcement
            ? budget.currentAuthority?.fiscalYear === budget.fiscalYear
              ? "The enacted budget sets the current limits."
              : budget.currentAuthority
                ? `Funding continues under the ${budget.currentAuthority.fiscalYear} budget until a new budget takes effect.`
                : "Existing funding continues until the first budget takes effect."
            : "Preview mode. Votes are recorded and the resulting limits are measured against existing funding."}
        </p>
      </div>
      {budget.proposal && (
        <Link
          className="inline-block text-body-sm font-medium text-primary hover:underline"
          href={`/congress/bills/${budget.proposal.billId}`}
        >
          View the budget bill ({budget.proposal.status.split("_").join(" ")}) →
        </Link>
      )}
      <form className="space-y-4" onSubmit={submit}>
        <div className="overflow-x-auto">
          <table className="w-full text-body-sm">
            <thead className="border-b border-card-border text-left text-muted">
              <tr>
                <th className="py-2 pr-3 font-medium">Department</th>
                <th className="px-3 py-2 text-right font-medium">Annual discretionary demand</th>
                <th className="px-3 py-2 text-right font-medium">Enacted annual limit</th>
                <th className="px-3 py-2 text-right font-medium">Total funding last turn</th>
                {(canTable || budget.proposal) && (
                  <th className="py-2 pl-3 text-right font-medium">Proposed annual limit</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-card-border/70">
              {departments.map(({ departmentId, name, discretionaryDemand, lastAuthorityPaid }) => {
                const enactedLimit = approved.get(departmentId);
                const proposedLimit = proposed.get(departmentId);
                return (
                  <tr key={departmentId} className="transition-colors hover:bg-card-elevated/35">
                    <th scope="row" className="py-2.5 pr-3 text-left font-medium text-foreground">
                      {name}
                    </th>
                    <td className="px-3 py-2.5 text-right tabular-nums text-foreground">
                      {formatMoney(discretionaryDemand)}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-muted">
                      {enactedLimit === undefined ? "None" : formatMoney(enactedLimit)}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-foreground">
                      {formatMoney(lastAuthorityPaid)}
                    </td>
                    {canTable && discretionaryDemand > 0 ? (
                      <td className="py-2 pl-3 text-right">
                        <input
                          type="number"
                          min={0}
                          step={1}
                          max={Number.MAX_SAFE_INTEGER}
                          aria-label={`${name} proposed annual limit`}
                          className="max-w-40 rounded-md border border-card-border bg-background px-2.5 py-1 text-right tabular-nums text-foreground focus:border-primary focus:outline-none"
                          value={inputs[departmentId] ?? ""}
                          placeholder="No limit"
                          onChange={(event) =>
                            setInputs((previous) => ({
                              ...previous,
                              [departmentId]: event.target.value,
                            }))
                          }
                        />
                      </td>
                    ) : (
                      (canTable || budget.proposal) && (
                        <td className="py-2.5 pl-3 text-right tabular-nums text-muted">
                          {proposedLimit === undefined ? "None" : formatMoney(proposedLimit)}
                        </td>
                      )
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {canTable && draftEntries.length > 0 && (
          <div className="space-y-3">
            <p className="rounded-lg border border-card-border bg-card-elevated/30 px-3 py-2 text-body-sm tabular-nums text-foreground">
              Proposed total across {draftEntries.length}{" "}
              {draftEntries.length === 1 ? "department" : "departments"}:{" "}
              <strong>{formatMoney(draftTotal)}</strong>{" "}
              <span className="text-muted">(demand: {formatMoney(draftDemandTotal)})</span>
            </p>
            {currencyCode && (
              <LiveFiscalImpactPreviewPanel
                preview={fiscalPreview}
                currencyCode={currencyCode}
                title="Live appropriations fiscal preview"
              />
            )}
          </div>
        )}
        {canTable && (
          <button
            className="rounded-md bg-primary px-4 py-2 text-body-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
            type="submit"
            disabled={busy || departments.length === 0}
          >
            {busy ? "Tabling budget" : "Table budget for a vote"}
          </button>
        )}
        {error && (
          <p role="alert" className="text-body-sm text-error">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}
