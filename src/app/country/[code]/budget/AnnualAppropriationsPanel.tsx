"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { readNationalAnnualBudget } from "@/lib/budget/nationalAnnualBudget";
import type { AnnualAppropriationCountry } from "@/lib/budget/rules/annualAppropriations";

export function AnnualAppropriationsPanel({
  countryId,
  reloadNonce,
  formatMoney,
  readOnly = false,
}: {
  readOnly?: boolean;
  countryId: AnnualAppropriationCountry;
  reloadNonce: number;
  formatMoney: (amount: number) => string;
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
      <p role="alert" className="text-body text-destructive">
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

  return (
    <section className="rounded-xl border border-border bg-card p-5 space-y-4">
      <div>
        <h2 className="text-heading font-semibold">Annual spending limits</h2>
        <p className="text-body text-muted-foreground">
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
        <Link className="text-body underline" href={`/congress/bills/${budget.proposal.billId}`}>
          View the budget bill ({budget.proposal.status.split("_").join(" ")})
        </Link>
      )}
      <form className="space-y-4" onSubmit={submit}>
        <div className="overflow-x-auto">
          <table className="w-full text-body">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="py-2 pr-3">Department</th>
                <th className="pr-3">Annual discretionary demand</th>
                <th className="pr-3">Enacted annual limit</th>
                <th className="pr-3">Total funding last turn</th>
                {(canTable || budget.proposal) && <th>Proposed annual limit</th>}
              </tr>
            </thead>
            <tbody>
              {departments.map(({ departmentId, name, discretionaryDemand, lastAuthorityPaid }) => {
                const enactedLimit = approved.get(departmentId);
                const proposedLimit = proposed.get(departmentId);
                return (
                  <tr key={departmentId} className="border-t border-border">
                    <th scope="row" className="py-2 pr-3 text-left font-medium">
                      {name}
                    </th>
                    <td className="pr-3 tabular-nums">{formatMoney(discretionaryDemand)}</td>
                    <td className="pr-3 tabular-nums">
                      {enactedLimit === undefined ? "None" : formatMoney(enactedLimit)}
                    </td>
                    <td className="pr-3 tabular-nums">{formatMoney(lastAuthorityPaid)}</td>
                    {canTable && discretionaryDemand > 0 ? (
                      <td>
                        <input
                          type="number"
                          min={0}
                          step={1}
                          max={Number.MAX_SAFE_INTEGER}
                          aria-label={`${name} proposed annual limit`}
                          className="max-w-40 rounded-md border border-border bg-background px-2 py-1"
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
                        <td className="tabular-nums">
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
        {canTable && (
          <button
            className="rounded-md bg-primary px-4 py-2 text-body font-medium text-primary-foreground disabled:opacity-50"
            type="submit"
            disabled={busy || departments.length === 0}
          >
            {busy ? "Tabling budget" : "Table budget for a vote"}
          </button>
        )}
        {error && (
          <p role="alert" className="text-body text-destructive">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}
