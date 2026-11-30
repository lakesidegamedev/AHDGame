"use client";

import { useEffect, useState } from "react";

interface Company {
  id: string;
  name: string;
  ticker: string | null;
}

export function TradeBlocksSection({ corpId }: { corpId: string }) {
  const [blocked, setBlocked] = useState<Company[]>([]);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<Company[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    const response = await fetch(`/api/corporations/${corpId}/trade-blocks`);
    if (!response.ok) throw new Error("Could not load blocked companies.");
    const data = await response.json();
    setBlocked(data.results);
  };
  useEffect(() => {
    void fetch(`/api/corporations/${corpId}/trade-blocks`)
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((data) => setBlocked(data.results))
      .catch(() => setError("Could not load blocked companies."));
  }, [corpId]);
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

  const change = async (id: string, action: "block" | "unblock") => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/corporations/${corpId}/trade-blocks`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ corporationId: id, action }),
      });
      if (!response.ok) throw new Error("Could not update the blocked companies list.");
      await refresh();
      setQuery("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update the list.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="rounded-lg border border-card-border p-4 space-y-3">
      <h3 className="font-semibold">Blocked trading partners</h3>
      <p className="text-body-sm text-muted">
        Block new direct purchases and sales in either direction. Existing signed agreements
        continue. Market trades use the settings when the producer market runs; automated agreements
        use the settings when their agreement pass runs. Electricity allocated by an active grid is
        not covered.
      </p>
      {error && (
        <p role="alert" className="text-body-sm text-danger">
          {error}
        </p>
      )}
      <label className="block text-body-sm">
        Find a company
        <input
          className="mt-1 w-full rounded border border-card-border bg-background px-3 py-2"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Name or ticker"
        />
      </label>
      {(query.trim().length >= 2 ? matches : [])
        .filter((company) => company.id !== corpId && !blocked.some((row) => row.id === company.id))
        .map((company) => (
          <div key={company.id} className="flex items-center justify-between gap-3 text-body-sm">
            <span>
              {company.name}
              {company.ticker ? ` (${company.ticker})` : ""}
            </span>
            <button
              type="button"
              className="underline"
              disabled={busy}
              onClick={() => void change(company.id, "block")}
            >
              Block
            </button>
          </div>
        ))}
      {blocked.length === 0 ? (
        <p className="text-body-sm text-muted">No blocked companies.</p>
      ) : (
        blocked.map((company) => (
          <div key={company.id} className="flex items-center justify-between gap-3 text-body-sm">
            <span>
              {company.name}
              {company.ticker ? ` (${company.ticker})` : ""}
            </span>
            <button
              type="button"
              className="underline"
              disabled={busy}
              onClick={() => void change(company.id, "unblock")}
            >
              Remove
            </button>
          </div>
        ))
      )}
    </section>
  );
}
