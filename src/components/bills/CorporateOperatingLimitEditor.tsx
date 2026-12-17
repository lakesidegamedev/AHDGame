"use client";

import { useEffect, useState } from "react";
import {
  OPERATING_SECTOR_TYPES,
  OPERATING_SECTOR_TYPE_LABELS,
  type OperatingSectorType,
} from "@/lib/constants/corporationsClient";
import {
  CORPORATE_OPERATING_LIMIT_PERCENT,
  CORPORATE_OPERATING_LIMIT_TURNS,
} from "@/lib/corporations/rules/corporateOperatingLimits";

interface Company {
  id: string;
  name: string;
  countryId: string | null;
  ticker: string | null;
}

export interface CorporateOperatingLimitDraft {
  company?: Company;
  sectorType?: OperatingSectorType;
}

export function operatingLimitPayload(draft: CorporateOperatingLimitDraft) {
  return {
    type: "corporate_operating_limit" as const,
    targetCorporationId: draft.company?.id,
    ...(draft.sectorType ? { sectorType: draft.sectorType } : {}),
  };
}

export function CorporateOperatingLimitEditor({
  countryId,
  value,
  onChange,
}: {
  countryId: string;
  value: CorporateOperatingLimitDraft;
  onChange: (value: CorporateOperatingLimitDraft) => void;
}) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<{ query: string; results?: Company[] }>({ query: "" });
  const term = query.trim();
  useEffect(() => {
    if (term.length < 2 || value.company) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(
          `/api/corporations/search?q=${encodeURIComponent(term)}&limit=20`,
          {
            signal: controller.signal,
          }
        );
        if (!response.ok) throw new Error("Company search failed");
        const data = (await response.json()) as { results: Company[] };
        if (!controller.signal.aborted) setSearch({ query: term, results: data.results });
      } catch {
        if (!controller.signal.aborted) setSearch({ query: term });
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [term, value.company]);
  const choices =
    search.query === term
      ? search.results?.filter((company) => company.countryId && company.countryId !== countryId)
      : undefined;

  return (
    <div className="space-y-3 rounded-xl border border-card-border p-4">
      <p className="text-body-sm text-muted">
        Caps the selected foreign company’s sites in this country at{" "}
        {CORPORATE_OPERATING_LIMIT_PERCENT}% active plant capacity for{" "}
        {CORPORATE_OPERATING_LIMIT_TURNS} turns.
      </p>
      {value.company ? (
        <div className="flex items-center justify-between gap-3">
          <span>
            {value.company.name} ({value.company.countryId})
          </span>
          <button
            type="button"
            className="underline"
            onClick={() => onChange({ ...value, company: undefined })}
          >
            Change company
          </button>
        </div>
      ) : (
        <>
          <label className="block text-body-sm">
            Foreign company
            <input
              className="mt-1 w-full rounded-lg border border-card-border bg-card px-3 py-2"
              placeholder="Name or ticker"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          {term.length >= 2 && search.query === term && (
            <div className="space-y-1">
              {!choices && <p role="status">Company search is unavailable.</p>}
              {choices?.length === 0 && <p role="status">No foreign companies found.</p>}
              {choices?.map((company) => (
                <button
                  type="button"
                  className="block rounded border border-card-border px-3 py-1 text-left"
                  key={company.id}
                  onClick={() => onChange({ ...value, company })}
                >
                  {company.name} ({company.ticker ? `${company.ticker}, ` : ""}
                  {company.countryId})
                </button>
              ))}
            </div>
          )}
        </>
      )}
      <label className="block text-body-sm">
        Industry
        <select
          className="mt-1 w-full rounded-lg border border-card-border bg-card px-3 py-2"
          value={value.sectorType ?? ""}
          onChange={(event) =>
            onChange({
              ...value,
              sectorType: (event.target.value || undefined) as OperatingSectorType | undefined,
            })
          }
        >
          <option value="">All industries</option>
          {OPERATING_SECTOR_TYPES.map((sector) => (
            <option key={sector} value={sector}>
              {OPERATING_SECTOR_TYPE_LABELS[sector]}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
