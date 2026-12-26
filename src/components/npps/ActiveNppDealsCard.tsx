"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { apiErrorText } from "@/lib/errors/catalog";
import { toneBg, toneBorder, toneForDelta, toneText } from "@/lib/ui/tone";

interface ActiveDealRow {
  nppId: string;
  nppSequentialId: number | null;
  nppName: string;
  nppParty: string;
  nppHomeState: string;
  deal: {
    id: string;
    askLabel: string;
    offerKind?: string;
    offerLabel: string;
    deadlineTurn: number;
    nppDelivered: boolean;
    playerDelivered: boolean;
    status: string;
  };
}

interface MyActiveDealsResponse {
  enabled: boolean;
  currentTurn: number;
  maxActiveDeals: number;
  reliability: { score: number; kept: number; broken: number };
  deals: ActiveDealRow[];
}

export function ActiveNppDealsCard() {
  const [data, setData] = useState<MyActiveDealsResponse | null>(null);
  const [busyNppId, setBusyNppId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/npps?view=my-deals", { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<MyActiveDealsResponse>) : null))
      .then((payload) => {
        if (!cancelled && payload) setData(payload);
      })
      .catch((err: unknown) => {
        if (!cancelled && err instanceof Error) {
          setFeedback({ tone: "err", text: err.message });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function refresh() {
    const res = await fetch("/api/npps?view=my-deals", { cache: "no-store" });
    if (!res.ok) return;
    setData((await res.json()) as MyActiveDealsResponse);
  }

  async function settleDeal(row: ActiveDealRow) {
    setBusyNppId(row.nppId);
    setFeedback(null);
    try {
      const res = await fetch(`/api/npps/${row.nppId}/direct-action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "fulfill_deal" }),
      });
      const body = (await res.json()) as { settled?: boolean; error?: string };
      if (!res.ok || body.error) {
        setFeedback({ tone: "err", text: apiErrorText(body, "Could not settle deal.") });
      } else {
        setFeedback({
          tone: "ok",
          text: `Honored deal with ${row.nppName}. Your reputation improved.`,
        });
        await refresh();
      }
    } finally {
      setBusyNppId(null);
    }
  }

  if (!data || !data.enabled || data.deals.length === 0) return null;

  return (
    <section
      aria-label="Your active political deals"
      className="mx-auto max-w-7xl px-4 sm:px-6 pt-5"
    >
      <div className="rounded-xl border border-cyan-500/30 bg-card/80 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-body-lg font-semibold text-foreground">
            Your Active Political Deals ({data.deals.length}/{data.maxActiveDeals})
          </h2>
          <span className="text-body-sm text-muted">
            Your word:{" "}
            <span className={`${toneText(toneForDelta(data.reliability.score))} font-medium`}>
              {data.reliability.kept} kept / {data.reliability.broken} broken
            </span>
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {data.deals.map((row) => {
            const href = `/politicians/npp/${row.nppSequentialId ?? row.nppId}`;
            const isBusy = busyNppId === row.nppId;
            return (
              <div
                key={row.deal.id}
                className="rounded-lg border border-card-border bg-background/70 p-3 flex flex-col justify-between gap-2 text-body-sm"
              >
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <Link
                      href={href}
                      className="font-semibold text-primary hover:underline truncate"
                    >
                      {row.nppName}
                    </Link>
                    <span className="text-body-sm text-muted shrink-0">
                      Due T{row.deal.deadlineTurn}
                    </span>
                  </div>
                  <p className="text-foreground">{row.deal.askLabel}</p>
                  <p className="text-body-sm text-muted">Promise: {row.deal.offerLabel}</p>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <span
                    className={`text-body-sm font-medium ${row.deal.nppDelivered ? toneText("gain") : "text-muted"}`}
                  >
                    {row.deal.nppDelivered ? "NPP delivered" : "Awaiting NPP"}
                  </span>
                  <button
                    type="button"
                    disabled={isBusy || !row.deal.nppDelivered}
                    onClick={() => void settleDeal(row)}
                    className={`rounded-md border px-2.5 py-1 text-body-sm font-semibold disabled:opacity-50 ${toneBorder("gain")} ${toneBg("gain")} ${toneText("gain")}`}
                  >
                    {isBusy
                      ? "Verifying..."
                      : row.deal.offerKind === "future_bill_support" ||
                          row.deal.offerKind === "cabinet_consideration"
                        ? "Verify promise"
                        : "Deliver (2 AP)"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {feedback && (
          <div
            className={`rounded-md border px-3 py-2 text-body-sm ${
              feedback.tone === "ok"
                ? `${toneBorder("gain")} ${toneBg("gain")} ${toneText("gain")}`
                : `${toneBorder("loss")} ${toneBg("loss")} ${toneText("loss")}`
            }`}
          >
            {feedback.text}
          </div>
        )}
      </div>
    </section>
  );
}
