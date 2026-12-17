"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useToast } from "@/contexts/ToastContext";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatCount } from "@/lib/ui/numbers";

interface SwayOfferRow {
  offerId: string;
  groupId: string;
  groupName: string;
  targetName: string;
  targetKind: "character" | "npp";
  direction: "for" | "against";
  mode: "conditional" | "upfront";
  amount: number;
  status: string;
  createdTurn: number;
  resolvedTurn: number | null;
}

interface PendingOffer {
  offerId: string;
  groupName: string;
  direction: "for" | "against";
  mode: "conditional" | "upfront";
  amount: number;
  createdTurn: number;
}

interface SwayState {
  offers: SwayOfferRow[];
  pendingForViewer: PendingOffer[];
}

export function BillSwayPanel({ billId }: { billId: string }) {
  const { showToast } = useToast();
  const [state, setState] = useState<SwayState>({ offers: [], pendingForViewer: [] });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/congress/bills/${billId}/sway`, { cache: "no-store" });
      if (response.ok) setState((await response.json()) as SwayState);
    } catch {
      // Supplementary panel; a failed read leaves it empty.
    }
  }, [billId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function respond(offerId: string, action: "accept" | "reject") {
    setBusy(true);
    try {
      const response = await fetch(`/api/congress/bills/${billId}/sway/${offerId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const json = await response.json();
      if (!response.ok) {
        showToast(apiErrorText(json, "Could not respond to the offer"), "error");
        return;
      }
      showToast(action === "accept" ? "Sway offer accepted." : "Sway offer rejected.");
      await load();
    } catch {
      showToast("Network error - please try again", "error");
    } finally {
      setBusy(false);
    }
  }

  if (state.offers.length === 0 && state.pendingForViewer.length === 0) return null;

  return (
    <section
      className="rounded-xl border border-card-border bg-card p-4"
      aria-label="Lobbying on this bill"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-body-lg font-semibold text-foreground">Interest group lobbying</h2>
        <Link href="/pacs" className="text-body-sm underline">
          PACs and lobbies
        </Link>
      </div>
      <p className="mt-1 text-body-sm text-muted">
        Disclosed lobby offers to vote on this bill. Conditional offers pay only on the pledged
        vote; upfront offers pay immediately and damage the relationship if the vote breaks.
      </p>

      {state.pendingForViewer.length > 0 && (
        <div className="mt-3 space-y-2 rounded-lg border border-card-border/70 p-3">
          <div className="text-body-sm font-medium text-foreground">Offers addressed to you</div>
          {state.pendingForViewer.map((offer) => (
            <div key={offer.offerId} className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-body-sm text-muted">
                {offer.groupName} offers {formatCount(offer.amount)} to vote {offer.direction} (
                {offer.mode})
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void respond(offer.offerId, "accept")}
                  className="rounded-md bg-primary px-3 py-1 text-body-sm text-primary-foreground"
                >
                  Accept
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void respond(offer.offerId, "reject")}
                  className="rounded-md border border-card-border px-3 py-1 text-body-sm"
                >
                  Reject
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-body-sm">
          <thead>
            <tr className="text-left text-muted">
              <th className="pr-3">Group</th>
              <th className="pr-3">Legislator</th>
              <th className="pr-3">Pledge</th>
              <th className="pr-3">Amount</th>
              <th className="pr-3">Mode</th>
              <th className="pr-3">Status</th>
              <th>Turn</th>
            </tr>
          </thead>
          <tbody>
            {state.offers.map((offer) => (
              <tr key={offer.offerId} className="border-t border-card-border">
                <td className="pr-3">{offer.groupName}</td>
                <td className="pr-3">{offer.targetName}</td>
                <td className="pr-3">{offer.direction}</td>
                <td className="pr-3 tabular-nums">{formatCount(offer.amount)}</td>
                <td className="pr-3">{offer.mode}</td>
                <td className="pr-3">{offer.status}</td>
                <td className="tabular-nums">{offer.resolvedTurn ?? offer.createdTurn}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
