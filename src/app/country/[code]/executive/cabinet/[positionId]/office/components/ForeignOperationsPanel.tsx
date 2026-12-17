"use client";

import { useEffect, useState } from "react";
import {
  OPERATING_SECTOR_CHOICES,
  type OperatingSectorType,
} from "@/lib/constants/corporationsClient";
import type { CountryId } from "@/lib/constants/countriesCore";

type Company = { id: string; name: string; ticker: string | null; countryId: string | null };
type Restriction = {
  corporationId: string;
  name: string;
  ticker: string | null;
  sectorType: OperatingSectorType;
};
const endpoint = "/api/world/trade/embargoes?view=foreign-operations";

export function ForeignOperationsPanel({
  countryId,
  canAct,
  onUpdate,
}: {
  countryId: CountryId;
  canAct: boolean;
  onUpdate?: () => void;
}) {
  const [rows, setRows] = useState<Restriction[]>([]);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Company[]>([]);
  const [sector, setSector] = useState<OperatingSectorType>("manufacturing");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refresh = async () => {
    const response = await fetch(`${endpoint}&country=${countryId}`, { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load company restrictions.");
    const data = await response.json();
    setRows(data.results);
  };
  useEffect(() => {
    void fetch(`${endpoint}&country=${countryId}`, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((data) => setRows(data.results))
      .catch(() => setError("Could not load company restrictions."));
  }, [countryId]);
  useEffect(() => {
    if (query.trim().length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void fetch(`/api/corporations/search?q=${encodeURIComponent(query.trim())}`, {
        signal: controller.signal,
      })
        .then((response) => (response.ok ? response.json() : Promise.reject()))
        .then((data) => setMatches(data.results))
        .catch(() => {
          if (!controller.signal.aborted) setError("Could not search companies.");
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);
  const change = async (
    corporationId: string,
    sectorType: OperatingSectorType,
    enabled: boolean
  ) => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ hostCountryId: countryId, corporationId, sectorType, enabled }),
      });
      const data = await response.json();
      if (!response.ok)
        throw new Error(
          typeof data.error === "string" ? data.error : "Could not update the restriction."
        );
      onUpdate?.();
      await refresh();
      setQuery("");
      setMatches([]);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update the restriction.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="space-y-3 rounded-lg border border-card-border p-4">
      <h3 className="font-semibold">Foreign company restrictions</h3>
      <p className="text-body-sm text-muted">
        Restrict a foreign company and its controlled subsidiaries from starting new operations in
        an industry. Existing sites may keep operating and add capacity. Restrictions last until
        lifted and do not block trade.
      </p>
      {error && (
        <p role="alert" className="text-body-sm text-danger">
          {error}
        </p>
      )}
      {canAct && (
        <>
          <label className="block text-body-sm">
            Industry
            <select
              className="mt-1 w-full rounded border border-card-border bg-background px-3 py-2"
              value={sector}
              onChange={(event) => setSector(event.target.value as OperatingSectorType)}
            >
              {OPERATING_SECTOR_CHOICES.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-body-sm">
            Find a foreign company
            <input
              className="mt-1 w-full rounded border border-card-border bg-background px-3 py-2"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Name or ticker"
            />
          </label>
          {(query.trim().length >= 2 ? matches : [])
            .filter(
              (company) =>
                company.countryId &&
                company.countryId !== countryId &&
                !rows.some((row) => row.corporationId === company.id && row.sectorType === sector)
            )
            .map((company) => (
              <div
                key={company.id}
                className="flex items-center justify-between gap-3 text-body-sm"
              >
                <span>
                  {company.name}
                  {company.ticker ? ` (${company.ticker})` : ""}
                </span>
                <button
                  type="button"
                  className="underline"
                  disabled={busy}
                  onClick={() => void change(company.id, sector, true)}
                >
                  Restrict
                </button>
              </div>
            ))}
          <p className="text-body-sm text-muted">
            Imposing a restriction costs one cabinet action.
          </p>
        </>
      )}
      {rows.length === 0 ? (
        <p className="text-body-sm text-muted">No company restrictions.</p>
      ) : (
        rows.map((row) => (
          <div
            key={`${row.corporationId}:${row.sectorType}`}
            className="flex items-center justify-between gap-3 text-body-sm"
          >
            <span>
              {row.name}
              {row.ticker ? ` (${row.ticker})` : ""} -{" "}
              {OPERATING_SECTOR_CHOICES.find((option) => option.key === row.sectorType)?.label ??
                row.sectorType}
            </span>
            {canAct && (
              <button
                type="button"
                className="underline"
                disabled={busy}
                onClick={() => void change(row.corporationId, row.sectorType, false)}
              >
                Lift
              </button>
            )}
          </div>
        ))
      )}
    </section>
  );
}
