"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { apiErrorText } from "@/lib/errors/catalog";
import type { CorporateOfficerRole } from "@/lib/db/types/corporation";

type Person = { characterId: string; name: string };
type FinanceField =
  "marketingBudget" | "logisticsBudget" | "rdBudget" | "escrowFundingPerTurn" | "dividendRate";
type Finance = Record<FinanceField, number> & { currency: string | null };
type OfficerView = {
  appointments: { role: CorporateOfficerRole; officer: Person | null }[];
  canAppoint: boolean;
  canManageOperations: boolean;
  finance: Finance | null;
  sites: { id: string; name: string }[];
};

const roleInfo: Record<CorporateOfficerRole, { title: string; description: string }> = {
  finance: {
    title: "Finance officer",
    description: "Sets operating budgets, buyback escrow funding, and the dividend rate.",
  },
  operations: {
    title: "Operations officer",
    description: "Builds plants and manages production, pricing, wages, inventory, and strategies.",
  },
};
const financeFields: { key: FinanceField; label: string }[] = [
  { key: "marketingBudget", label: "Marketing budget" },
  { key: "logisticsBudget", label: "Logistics budget" },
  { key: "rdBudget", label: "Research budget" },
  { key: "escrowFundingPerTurn", label: "Buyback escrow per turn" },
  { key: "dividendRate", label: "Dividend rate" },
];

const inputClass = "w-full rounded-md border border-card-border bg-background px-3 py-2";
const buttonClass =
  "rounded-md border border-card-border px-3 py-2 font-medium hover:border-primary disabled:opacity-50";

export function CorporateOfficersPanel({ corporationId }: { corporationId: string }) {
  const [view, setView] = useState<OfficerView | null>(null);
  const [role, setRole] = useState<CorporateOfficerRole | null>(null);
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<Person[] | null>(null);
  const [budgetField, setBudgetField] = useState<FinanceField>("marketingBudget");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const base = `/api/corporations/${corporationId}`;

  useEffect(() => {
    const request = new AbortController();
    fetch(`${base}/board?view=officers`, { signal: request.signal })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(apiErrorText(data, "Could not load officers."));
        setView(data);
      })
      .catch((cause) => {
        if (!request.signal.aborted)
          setError(cause instanceof Error ? cause.message : "Could not load officers.");
      });
    return () => request.abort();
  }, [base]);

  async function submitAppointment(selectedRole: CorporateOfficerRole, characterId: string | null) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`${base}/board`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "appoint_officer", role: selectedRole, characterId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(apiErrorText(data, "Could not update the appointment."));
      setView(
        (previous) =>
          previous && {
            ...previous,
            appointments: previous.appointments.map((appointment) =>
              appointment.role === selectedRole
                ? { ...appointment, officer: data.officer }
                : appointment
            ),
          }
      );
      setRole(null);
      setSearch("");
      setResults(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the appointment.");
    } finally {
      setBusy(false);
    }
  }

  async function searchCharacters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/characters/search?q=${encodeURIComponent(search.trim())}`);
      const data = await response.json();
      if (!response.ok) throw new Error(apiErrorText(data, "Could not find players."));
      setResults(
        data.results.map((person: { id: string; name: string }) => ({
          characterId: person.id,
          name: person.name,
        }))
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not find players.");
    } finally {
      setBusy(false);
    }
  }

  async function saveFinance(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const value = Number(amount);
      const response = await fetch(
        `${base}/${budgetField === "dividendRate" ? "dividends" : "settings"}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ [budgetField]: value }),
        }
      );
      const data = await response.json();
      if (!response.ok) throw new Error(apiErrorText(data, "Could not save this amount."));
      setView((previous) =>
        previous?.finance
          ? { ...previous, finance: { ...previous.finance, [budgetField]: value } }
          : previous
      );
      setNotice("Saved.");
      setAmount("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save this amount.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3 rounded-xl border border-card-border bg-card p-4">
      <h2 className="text-heading font-semibold">Corporate officers</h2>
      {!view && !error && (
        <p className="text-muted" role="status">
          Loading officers…
        </p>
      )}
      {view?.appointments.map(({ role: office, officer }) => (
        <div key={office} className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="font-medium">{roleInfo[office].title}</p>
            <p className="text-body-sm text-muted">{roleInfo[office].description}</p>
            <p className="text-muted">{officer?.name ?? "Vacant"}</p>
          </div>
          {view.canAppoint && (
            <div className="flex gap-2">
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() => {
                  setRole(office);
                  setSearch("");
                  setResults(null);
                }}
              >
                {officer ? "Replace" : "Appoint"}
              </button>
              {officer && (
                <button
                  type="button"
                  className={buttonClass}
                  disabled={busy}
                  onClick={() => void submitAppointment(office, null)}
                >
                  Remove
                </button>
              )}
            </div>
          )}
        </div>
      ))}
      {role && (
        <div className="space-y-2 border-t border-card-border pt-3">
          <form onSubmit={searchCharacters} className="flex flex-wrap items-end gap-2">
            <label className="min-w-52 flex-1">
              Appoint {roleInfo[role].title.toLowerCase()}
              <input
                className={inputClass}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search by player or character name"
              />
            </label>
            <button
              type="submit"
              className={buttonClass}
              disabled={busy || search.trim().length < 2}
            >
              Search
            </button>
            <button type="button" className={buttonClass} onClick={() => setRole(null)}>
              Cancel
            </button>
          </form>
          {results?.length === 0 && <p className="text-muted">No matching characters.</p>}
          {results?.map((person) => (
            <button
              key={person.characterId}
              type="button"
              className={buttonClass}
              disabled={busy}
              onClick={() => void submitAppointment(role, person.characterId)}
            >
              Appoint {person.name}
            </button>
          ))}
        </div>
      )}
      {view?.finance && (
        <form
          onSubmit={saveFinance}
          className="grid items-end gap-2 border-t border-card-border pt-3 sm:grid-cols-[1fr_1fr_auto]"
        >
          <label>
            Finance setting
            <select
              className={inputClass}
              value={budgetField}
              onChange={(event) => {
                setBudgetField(event.target.value as FinanceField);
                setAmount("");
              }}
            >
              {financeFields.map(({ key, label }) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            New amount{" "}
            {budgetField === "dividendRate"
              ? "(%)"
              : view.finance.currency && `(${view.finance.currency})`}
            <input
              className={inputClass}
              type="number"
              step="any"
              min="0"
              max={budgetField === "dividendRate" ? 100 : undefined}
              required
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              placeholder={String(view.finance[budgetField])}
            />
          </label>
          <button type="submit" className={buttonClass} disabled={busy || amount === ""}>
            Save
          </button>
        </form>
      )}
      {view?.canManageOperations && (
        <div className="space-y-1 border-t border-card-border pt-3">
          <h3 className="font-medium">Manage sites</h3>
          {view.sites.length === 0 ? (
            <p className="text-muted">This company has no operating sites.</p>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {view.sites.map((site) => (
                <li key={site.id}>
                  <Link
                    className="text-primary hover:underline"
                    href={`/corporation/${corporationId}/sector/${site.id}`}
                  >
                    {site.name}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {notice && (
        <p role="status" className="text-success">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-error">
          {error}
        </p>
      )}
    </section>
  );
}
