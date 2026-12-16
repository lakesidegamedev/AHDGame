"use client";

import { useEffect, useState } from "react";

type MarketState = { _id: string; name: string; countryId: string };

export default function MarketStateSearch({ onSelect }: { onSelect: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const [opened, setOpened] = useState(false);
  const [states, setStates] = useState<MarketState[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!opened) return;
    const controller = new AbortController();
    fetch("/api/game/states?directory=1", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Could not load markets");
        setStates(await response.json());
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [opened]);

  const needle = query.trim().toLowerCase();
  const matches = needle
    ? states
        ?.filter(
          (state) => state.name.toLowerCase().includes(needle) || state._id.toLowerCase() === needle
        )
        .slice(0, 8)
    : [];

  return (
    <div>
      <label className="block space-y-1">
        <span className="text-body-sm font-medium text-foreground">Find a state or region</span>
        <input
          type="search"
          value={query}
          onFocus={() => setOpened(true)}
          onChange={(event) => setQuery(event.target.value)}
          className="w-full rounded-md border border-card-border bg-card px-3 py-2 text-body"
          placeholder="Search by name"
        />
      </label>
      {needle && failed && <p role="status">Could not load the market directory.</p>}
      {needle && !failed && (!matches || matches.length === 0) && (
        <p role="status" className="mt-1 text-body-sm text-muted">
          {states ? "No matching markets." : "Loading market directory…"}
        </p>
      )}
      {matches && matches.length > 0 && (
        <ul className="mt-1 max-h-52 overflow-y-auto rounded-md border border-card-border">
          {matches.map((state) => (
            <li key={state._id}>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  onSelect(state._id);
                }}
                className="flex w-full justify-between gap-2 px-3 py-2 text-left text-body hover:bg-card-elevated"
              >
                <span>{state.name}</span>
                <span className="text-muted">{state.countryId}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
