"use client";

import { useEffect, useState } from "react";
import { fetchJson } from "@/lib/observability/fetchJson";
import { NppCapitalPanel } from "./NppCapitalPanel";
import { NppDealsPanel, type NppDealsView } from "./NppDealsPanel";

type Tab = "actions" | "deals";

/**
 * Tabbed interaction card matching player profile `InteractCard` styling.
 */
export function NppInteractCard({ nppId, nppName }: { nppId: string; nppName: string }) {
  const [tab, setTab] = useState<Tab>("actions");
  const [dealsView, setDealsView] = useState<NppDealsView | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchJson<NppDealsView>(`/api/npps/${nppId}/direct-action?view=deals`, {
      cache: "no-store",
      feature: "npp-deals-view",
    })
      .then((data) => {
        if (!cancelled && data) setDealsView(data);
      })
      .catch((_err: unknown) => {
        // Deals tab stays hidden if deals state fails to load; direct actions remain available.
      });
    return () => {
      cancelled = true;
    };
  }, [nppId]);

  const dealsEnabled = dealsView?.enabled === true;
  const activeTab: Tab = tab === "deals" && dealsEnabled ? "deals" : "actions";

  const tabClass = (active: boolean) =>
    `shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2 text-body-sm font-medium transition-colors ${
      active
        ? "border-primary text-foreground"
        : "border-transparent text-muted hover:border-card-border hover:text-foreground"
    }`;

  return (
    <div className="rounded-xl border border-card-border bg-card p-5 shadow-card">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-card-border">
        <h2 className="pb-2 text-body-lg font-semibold text-foreground">Interact</h2>
        {dealsEnabled && (
          <div className="flex gap-1" role="tablist" aria-label="Interaction options">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "actions"}
              className={tabClass(activeTab === "actions")}
              onClick={() => setTab("actions")}
            >
              Actions
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "deals"}
              className={tabClass(activeTab === "deals")}
              onClick={() => setTab("deals")}
            >
              Deals
              {dealsView?.activeDeal && (
                <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-primary align-middle" />
              )}
            </button>
          </div>
        )}
      </div>

      {activeTab === "actions" && <NppCapitalPanel nppId={nppId} nppName={nppName} embedded />}
      {activeTab === "deals" && dealsEnabled && (
        <NppDealsPanel
          nppId={nppId}
          nppName={nppName}
          embedded
          initialView={dealsView}
          onViewChange={setDealsView}
        />
      )}
    </div>
  );
}
