"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui";
import { useToast } from "@/contexts/ToastContext";
import { apiErrorText } from "@/lib/errors/catalog";
import {
  entityHref,
  swayDirectionLabel,
  swayModeDescription,
  swayModeLabel,
  swayStatusLabel,
} from "@/lib/pacs/labels";
import { formatPacMoney } from "@/lib/pacs/rules/view";

interface SwayOfferRow {
  offerId: string;
  groupId: string;
  countryId?: string;
  groupName: string;
  targetKind: "character" | "npp";
  targetId: string;
  targetName: string;
  direction: "for" | "against";
  mode: "conditional" | "upfront";
  amount: number;
  status: string;
  createdTurn: number;
  resolvedTurn: number | null;
}

interface PendingOffer {
  offerId: string;
  groupId: string;
  countryId?: string;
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

function LinkedName({
  name,
  kind,
  id,
  className = "font-medium text-primary-ink hover:underline",
}: {
  name: string;
  kind: string | null | undefined;
  id: string | null | undefined;
  className?: string;
}) {
  const href = entityHref(kind, id);
  if (!href) return <span className="font-medium text-foreground">{name}</span>;
  return (
    <Link href={href} className={className}>
      {name}
    </Link>
  );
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
      showToast(action === "accept" ? "Offer accepted." : "Offer rejected.");
      await load();
    } catch {
      showToast("Network error. Please try again.", "error");
    } finally {
      setBusy(false);
    }
  }

  if (state.offers.length === 0 && state.pendingForViewer.length === 0) return null;

  return (
    <section
      className="rounded-xl border border-card-border bg-card p-4 sm:p-5"
      aria-label="Lobbying on this bill"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-body-lg font-semibold text-foreground">Group lobbying on this bill</h2>
        <Link href="/pacs" className="text-body-sm font-medium text-primary-ink hover:underline">
          All PACs and groups
        </Link>
      </div>
      <p className="mt-1 text-body-sm text-muted">
        These are disclosed offers from political groups. A conditional offer pays only if the final
        vote matches the pledge. An upfront offer pays immediately and damages the group&apos;s
        relationship with the legislator if the pledge is broken.
      </p>

      {state.pendingForViewer.length > 0 && (
        <div className="mt-4 space-y-3 rounded-lg border border-primary/35 bg-primary/5 p-3 sm:p-4">
          <h3 className="text-body-lg font-semibold text-foreground">
            Offers waiting for your answer
          </h3>
          {state.pendingForViewer.map((offer) => (
            <div
              key={offer.offerId}
              className="flex flex-col gap-3 border-t border-card-border pt-3 first:border-t-0 first:pt-0 sm:flex-row sm:items-start sm:justify-between"
            >
              <div className="min-w-0 space-y-1">
                <p className="text-body text-foreground">
                  <Link
                    href={`/pacs/${offer.groupId}`}
                    className="font-semibold text-primary-ink hover:underline"
                  >
                    {offer.groupName}
                  </Link>{" "}
                  offers{" "}
                  <span className="font-mono font-semibold tabular-nums">
                    {formatPacMoney(offer.amount, offer.countryId)}
                  </span>{" "}
                  to {swayDirectionLabel(offer.direction).toLowerCase()} on this bill.
                </p>
                <p className="text-body-sm text-muted">
                  {swayModeLabel(offer.mode)}. {swayModeDescription(offer.mode)}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  onClick={() => void respond(offer.offerId, "accept")}
                >
                  Accept offer
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  onClick={() => void respond(offer.offerId, "reject")}
                  variant="secondary"
                >
                  Reject offer
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      {state.offers.length > 0 && (
        <div className="mt-4 space-y-2">
          <h3 className="text-body-lg font-semibold text-foreground">All offers on this bill</h3>
          <ul className="divide-y divide-card-border border-y border-card-border">
            {state.offers.map((offer) => (
              <li
                key={offer.offerId}
                className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
              >
                <div className="min-w-0 space-y-1">
                  <p className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-body-sm text-foreground">
                    <Link
                      href={`/pacs/${offer.groupId}`}
                      className="font-semibold text-primary-ink hover:underline"
                    >
                      {offer.groupName}
                    </Link>
                    <span className="text-muted">pledges</span>
                    <LinkedName
                      name={offer.targetName}
                      kind={offer.targetKind}
                      id={offer.targetId}
                    />
                    <span className="text-muted">
                      to {swayDirectionLabel(offer.direction).toLowerCase()}
                    </span>
                  </p>
                  <p className="text-body-sm text-muted">
                    Payment: {swayModeLabel(offer.mode)} · Turn{" "}
                    {offer.resolvedTurn ?? offer.createdTurn}
                  </p>
                </div>
                <div className="flex shrink-0 items-center justify-between gap-4 sm:flex-col sm:items-end sm:justify-start sm:gap-1">
                  <span className="font-mono text-body font-semibold tabular-nums">
                    {formatPacMoney(offer.amount, offer.countryId)}
                  </span>
                  <span className="rounded-md border border-card-border px-2 py-0.5 text-body-sm text-muted">
                    {swayStatusLabel(offer.status)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
