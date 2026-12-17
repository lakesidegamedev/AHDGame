"use client";

import { useEffect, useState } from "react";
import { InlineError } from "@/components/ui/InlineError";
import { apiErrorText } from "@/lib/errors/catalog";
import { fetchJson } from "@/lib/observability/fetchJson";

type Writer = { id: string; name: string; homeState?: string | null };
type Company = { id: string; name: string; writers: Writer[] | null };
type BylineList = { companies: Company[]; party?: { id: string; name: string } | null };
const fieldClass =
  "w-full min-w-0 rounded-lg border border-card-border bg-background px-3 py-2 text-body text-foreground";

export function MediaByline({
  authorName,
  value,
  onChange,
}: {
  authorName: string;
  value: string;
  onChange: (id: string) => void;
}) {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [party, setParty] = useState<BylineList["party"]>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const selected = companies.find((company) => company.id === value);

  useEffect(() => {
    let current = true;
    fetchJson<BylineList>("/api/news?view=bylines", { feature: "news-bylines" })
      .then((data) => {
        if (current) {
          setCompanies(data.companies);
          setParty(data.party);
        }
      })
      .catch(() => {
        if (current) setError("Could not load publisher options. Reopen the composer to retry.");
      });
    return () => {
      current = false;
    };
  }, []);

  async function change(action: "appoint" | "remove", characterId: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/news", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, characterId, publisherId: value }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(apiErrorText(data, "Could not update writers."));
        return;
      }
      setCompanies(data.companies);
    } catch {
      setError("Could not update writers. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!companies.length && !party) return <InlineError error={error} />;
  return (
    <div className="mb-3 space-y-2 text-body-sm">
      <label className="block font-medium">
        Publish as
        <select
          className={fieldClass + " mt-1"}
          value={value}
          disabled={busy}
          onChange={(event) => {
            setError(null);
            onChange(event.target.value);
          }}
        >
          <option value="">{authorName} (personal)</option>
          {party && <option value={`party:${party.id}`}>{party.name} (party)</option>}
          {companies.map((company) => (
            <option key={company.id} value={company.id}>
              {company.name}
            </option>
          ))}
        </select>
      </label>
      {selected && (
        <p className="text-muted break-words">
          <strong>{selected.name}</strong> by {authorName}
        </p>
      )}
      {selected?.writers && (
        <details key={selected.id} className="rounded-lg border border-card-border p-3">
          <summary className="cursor-pointer font-medium text-primary">
            Manage writers ({selected.writers.length})
          </summary>
          <p className="mt-2 text-muted">
            Appointed writers can publish for this company. Changes take effect immediately.
          </p>
          {selected.writers.map((writer) => (
            <div className="flex items-center justify-between gap-2 py-1" key={writer.id}>
              <span className="break-words min-w-0">{writer.name}</span>
              <button
                type="button"
                className="text-error disabled:opacity-50"
                disabled={busy}
                onClick={() => change("remove", writer.id)}
              >
                Remove
              </button>
            </div>
          ))}
          <WriterSearch
            writers={selected.writers}
            busy={busy}
            appoint={(id) => change("appoint", id)}
          />
        </details>
      )}
      <InlineError error={error} />
    </div>
  );
}

function WriterSearch({
  writers,
  busy,
  appoint,
}: {
  writers: Writer[];
  busy: boolean;
  appoint: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Writer[]>([]);
  const [message, setMessage] = useState("");
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return;
    let current = true;
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q, limit: "8" });
        const data = await fetchJson<{ results: Writer[] }>(`/api/characters/search?${params}`, {
          feature: "news-writer-search",
        });
        if (current) {
          const available = data.results.filter(
            (item) => !writers.some((writer) => writer.id === item.id)
          );
          setResults(available);
          setMessage(available.length ? "" : "No new writers found.");
        }
      } catch {
        if (current) setMessage("Character search failed. Try again.");
      }
    }, 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, writers]);

  return (
    <>
      <input
        type="search"
        className={fieldClass + " mt-2"}
        aria-label="Find a writer"
        placeholder="Search for a character"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setResults([]);
          setMessage(event.target.value.trim().length >= 2 ? "Searching…" : "");
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
      />
      <p role="status" className="text-muted">
        {message}
      </p>
      {results.map((item) => (
        <div key={item.id} className="flex items-center justify-between gap-2 py-1">
          <span className="break-words min-w-0">
            {item.name}
            {item.homeState && ` · ${item.homeState}`}
          </span>
          <button
            type="button"
            className="font-medium text-primary disabled:opacity-50"
            disabled={busy}
            onClick={() => {
              setQuery("");
              setResults([]);
              appoint(item.id);
            }}
          >
            Appoint
          </button>
        </div>
      ))}
    </>
  );
}
