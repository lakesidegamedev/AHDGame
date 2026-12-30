"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { BillListControls, type BillVoteFilter } from "@/components/bills/BillListControls";
import { BillsList } from "@/components/bills/BillsList";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { BillDisplay } from "@/lib/legislature/dto/billDisplay";
import type { LegislatureBillStatusFilter } from "@/lib/legislature/billStatusFilters";
import { legislatureApiUrl } from "@/lib/urls";
import { LegislatureRowsSkeleton } from "./components/shared/LegislaturePageShell";
import {
  LEGISLATURE_STATUS_FILTERS,
  filterLegislatureBills,
} from "./components/shared/legislaturePresentation";

export interface FallbackBillsChamber {
  key: string;
  name: string;
}

interface BillsResponse {
  bills: BillDisplay[];
  canPropose?: boolean;
  total?: number;
}

/**
 * Bills list for legislatures that render the shared overview instead of a
 * dedicated parliament page. Rows are the shared BillCard, which links to
 * /congress/bills/{id}, so the overview is not a dead end for bills.
 */
export function FallbackBillsSection({
  countryId,
  chambers,
}: {
  countryId: CountryId;
  chambers: FallbackBillsChamber[];
}) {
  const [activeChamber, setActiveChamber] = useState(chambers[0]?.key ?? "");
  const [result, setResult] = useState<{
    chamber: string;
    reloadKey: number;
    data: BillsResponse | null;
    failed: boolean;
  } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [voteFilter, setVoteFilter] = useState<BillVoteFilter>("all");
  const [statusFilter, setStatusFilter] = useState<LegislatureBillStatusFilter>("all");

  useEffect(() => {
    if (!activeChamber) return;
    let cancelled = false;
    fetch(
      `${legislatureApiUrl(countryId)}/bills?page=1&chamber=${encodeURIComponent(activeChamber)}`,
      { cache: "no-store" }
    )
      .then(async (res) => {
        if (!res.ok) throw new Error(`Bills request failed: ${res.status}`);
        return (await res.json()) as BillsResponse;
      })
      .then((payload) => {
        if (!cancelled) {
          setResult({ chamber: activeChamber, reloadKey, data: payload, failed: false });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResult({ chamber: activeChamber, reloadKey, data: null, failed: true });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [countryId, activeChamber, reloadKey]);

  const current =
    result && result.chamber === activeChamber && result.reloadKey === reloadKey ? result : null;
  const loading = Boolean(activeChamber) && !current;
  const failed = current?.failed ?? false;
  const data = current?.data ?? null;

  const refresh = useCallback(() => setReloadKey((k) => k + 1), []);

  const filtered = useMemo(() => {
    if (!data) return [];
    return filterLegislatureBills(data.bills ?? [], voteFilter, statusFilter);
  }, [data, voteFilter, statusFilter]);

  if (chambers.length === 0) return null;

  const canVote = Boolean(
    data?.canPropose ||
    data?.bills?.some((bill) => bill.myVote != null || bill.canVoteOrigin || bill.canVoteOther)
  );

  return (
    <section className="space-y-4 rounded-xl border border-card-border bg-card p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-body-lg font-semibold text-foreground">Bills</h2>
        {chambers.length > 1 && (
          <div className="flex items-center rounded-lg border border-card-border bg-card p-0.5">
            {chambers.map((chamber) => (
              <button
                key={chamber.key}
                type="button"
                aria-pressed={activeChamber === chamber.key}
                onClick={() => setActiveChamber(chamber.key)}
                className={`rounded-md px-2.5 py-1.5 text-body-sm font-medium transition-all ${
                  activeChamber === chamber.key
                    ? "bg-primary text-primary-foreground border-transparent"
                    : "bg-card text-muted hover:text-foreground"
                }`}
              >
                {chamber.name}
              </button>
            ))}
          </div>
        )}
      </div>

      {loading ? (
        <LegislatureRowsSkeleton kind="bills" />
      ) : failed || !data ? (
        <div className="flex flex-wrap items-center justify-between gap-3 py-6 text-body text-muted">
          <p>Bills could not be loaded.</p>
          <button
            type="button"
            onClick={refresh}
            className="rounded-lg border border-card-border px-3 py-1.5 text-body-sm font-medium text-foreground hover:text-primary"
          >
            Try again
          </button>
        </div>
      ) : (
        <>
          <BillListControls
            voteFilter={voteFilter}
            onVoteFilterChange={setVoteFilter}
            showVoteFilter={canVote}
            statusFilter={statusFilter}
            statusFilterOptions={LEGISLATURE_STATUS_FILTERS}
            onStatusFilterChange={(filter) =>
              setStatusFilter(filter as LegislatureBillStatusFilter)
            }
          />
          <BillsList bills={filtered} onVoted={refresh} />
          <p className="text-body-sm text-muted">
            {filtered.length} bill{filtered.length !== 1 ? "s" : ""} total
          </p>
        </>
      )}
    </section>
  );
}
