"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatCount } from "@/lib/ui/numbers";
import { toneBg, toneBorder, toneForDelta, toneText } from "@/lib/ui/tone";

type DealAskKind = "bill_vote" | "endorsement" | "primary_withdraw";
type DealOfferKind =
  "future_bill_support" | "regional_support" | "sector_policy" | "cabinet_consideration";

export interface NppDealsView {
  enabled: boolean;
  currentTurn: number;
  activeDeal: {
    id: string;
    askKind?: DealAskKind;
    askLabel: string;
    offerKind?: DealOfferKind;
    offerLabel: string;
    deadlineTurn: number;
    nppDelivered: boolean;
    playerDelivered: boolean;
    status: string;
  } | null;
  openDealCount: number;
  maxActiveDeals: number;
  reliability: { score: number; kept: number; broken: number };
  eligibleBills: { id: string; title: string }[];
  eligibleEndorsements?: { id: string; label: string }[];
  eligiblePrimaryWithdrawals?: { id: string; label: string }[];
}

function defaultAskSelection(data: NppDealsView): { kind: DealAskKind; targetId: string } {
  if (data.eligibleBills.length > 0) {
    return { kind: "bill_vote", targetId: data.eligibleBills[0].id };
  }
  if ((data.eligibleEndorsements?.length ?? 0) > 0) {
    return { kind: "endorsement", targetId: data.eligibleEndorsements![0].id };
  }
  if ((data.eligiblePrimaryWithdrawals?.length ?? 0) > 0) {
    return { kind: "primary_withdraw", targetId: data.eligiblePrimaryWithdrawals![0].id };
  }
  return { kind: "bill_vote", targetId: "" };
}

export function NppDealsPanel({
  nppId,
  nppName,
  embedded = false,
  initialView,
  onViewChange,
}: {
  nppId: string;
  nppName: string;
  embedded?: boolean;
  initialView?: NppDealsView | null;
  onViewChange?: (view: NppDealsView) => void;
}) {
  const router = useRouter();
  const [view, setView] = useState<NppDealsView | null>(initialView ?? null);
  const [askKind, setAskKind] = useState<DealAskKind>(() =>
    initialView ? defaultAskSelection(initialView).kind : "bill_vote"
  );
  const [askTargetId, setAskTargetId] = useState(() =>
    initialView ? defaultAskSelection(initialView).targetId : ""
  );
  const [askDirection, setAskDirection] = useState<"for" | "against">("for");
  const [offerKind, setOfferKind] = useState<DealOfferKind>("regional_support");
  const [offerLabel, setOfferLabel] = useState("Back regional infrastructure and party support");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  async function reload() {
    const res = await fetch(`/api/npps/${nppId}/direct-action?view=deals`, { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as NppDealsView;
    setView(data);
    onViewChange?.(data);
    if (!askTargetId) {
      const next = defaultAskSelection(data);
      setAskKind(next.kind);
      setAskTargetId(next.targetId);
    }
  }

  useEffect(() => {
    if (initialView !== undefined) return;
    let cancelled = false;
    fetch(`/api/npps/${nppId}/direct-action?view=deals`, { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<NppDealsView>) : null))
      .then((data) => {
        if (cancelled || !data) return;
        setView(data);
        const next = defaultAskSelection(data);
        setAskKind(next.kind);
        setAskTargetId((prev) => (prev ? prev : next.targetId));
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setFeedback({
            tone: "err",
            text: err instanceof Error ? err.message : "Could not load deal status",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [nppId, initialView]);

  if (!view || !view.enabled) return null;

  const eligibleEndorsements = view.eligibleEndorsements ?? [];
  const eligiblePrimaryWithdrawals = view.eligiblePrimaryWithdrawals ?? [];
  const hasAnyEligibleAsk =
    view.eligibleBills.length > 0 ||
    eligibleEndorsements.length > 0 ||
    eligiblePrimaryWithdrawals.length > 0;

  function handleAskKindChange(nextKind: DealAskKind) {
    setAskKind(nextKind);
    if (nextKind === "bill_vote") {
      setAskTargetId(view?.eligibleBills[0]?.id ?? "");
    } else if (nextKind === "endorsement") {
      setAskTargetId(eligibleEndorsements[0]?.id ?? "");
    } else {
      setAskTargetId(eligiblePrimaryWithdrawals[0]?.id ?? "");
    }
  }

  async function submitProposal() {
    if (!askTargetId || !offerLabel.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/npps/${nppId}/direct-action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "propose_deal",
          askKind,
          askTargetId,
          ...(askKind === "bill_vote" ? { askDirection } : {}),
          offerKind,
          offerLabel: offerLabel.trim(),
        }),
      });
      const body = (await res.json()) as {
        accepted?: boolean;
        reason?: string;
        error?: string;
      };
      if (!res.ok || body.error) {
        setFeedback({ tone: "err", text: apiErrorText(body, "Deal could not be submitted.") });
      } else if (body.accepted) {
        setFeedback({ tone: "ok", text: body.reason ?? `${nppName} accepted the deal.` });
        await reload();
        router.refresh();
      } else {
        setFeedback({ tone: "err", text: body.reason ?? `${nppName} declined the deal.` });
      }
    } finally {
      setBusy(false);
    }
  }

  async function markHonored() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/npps/${nppId}/direct-action`, {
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
          text: `Promise honored with ${nppName}. Your reputation improved.`,
        });
        await reload();
        router.refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  const currentOptions =
    askKind === "bill_vote"
      ? view.eligibleBills.map((b) => ({ id: b.id, label: b.title }))
      : askKind === "endorsement"
        ? eligibleEndorsements
        : eligiblePrimaryWithdrawals;

  const wrapperClass = embedded
    ? "space-y-4"
    : "rounded-xl border border-card-border bg-card p-5 space-y-4";

  return (
    <div className={wrapperClass}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-card-border/60 pb-2.5">
        {!embedded && (
          <h2 className="text-body-lg font-semibold text-foreground">Political deals</h2>
        )}
        <span className="text-body-sm text-muted">
          Open deals: {formatCount(view.openDealCount)}/{formatCount(view.maxActiveDeals)} · Your
          word:{" "}
          <span className={`${toneText(toneForDelta(view.reliability.score))} font-medium`}>
            {formatCount(view.reliability.kept)} kept / {formatCount(view.reliability.broken)}{" "}
            broken
          </span>
        </span>
      </div>

      {view.activeDeal ? (
        <div className="space-y-2.5 rounded-lg border border-primary/40 bg-primary/5 p-3.5 text-body-sm">
          <p className="font-semibold text-foreground">Active deal with {nppName}</p>
          <p className="text-foreground/90">Their commitment: {view.activeDeal.askLabel}</p>
          <p className="text-foreground/90">Your promise: {view.activeDeal.offerLabel}</p>
          <p className="text-muted">
            Deadline: Turn {formatCount(view.activeDeal.deadlineTurn)} (
            {view.activeDeal.nppDelivered
              ? "They delivered; settle your side"
              : "Awaiting their delivery"}
            )
          </p>
          <button
            type="button"
            disabled={busy || !view.activeDeal.nppDelivered}
            onClick={() => void markHonored()}
            className={`w-full rounded-md border px-3 py-2 font-semibold disabled:opacity-50 ${toneBorder("gain")} ${toneBg("gain")} ${toneText("gain")}`}
          >
            {busy
              ? "Verifying…"
              : view.activeDeal.offerKind === "future_bill_support" ||
                  view.activeDeal.offerKind === "cabinet_consideration"
                ? "Verify fulfilled promise"
                : "Deliver backing (2 actions)"}
          </button>
        </div>
      ) : hasAnyEligibleAsk ? (
        <div className="space-y-3 text-body-sm">
          <div className="space-y-2">
            <label className="block text-body-sm font-medium text-muted">What you ask for</label>
            <select
              value={askKind}
              onChange={(e) => handleAskKindChange(e.target.value as DealAskKind)}
              className="w-full rounded-md border border-card-border bg-background px-3 py-2 text-foreground"
            >
              <option value="bill_vote" disabled={view.eligibleBills.length === 0}>
                Ask for bill vote ({formatCount(view.eligibleBills.length)})
              </option>
              <option value="endorsement" disabled={eligibleEndorsements.length === 0}>
                Ask for campaign endorsement ({formatCount(eligibleEndorsements.length)})
              </option>
              <option value="primary_withdraw" disabled={eligiblePrimaryWithdrawals.length === 0}>
                Ask for primary withdrawal ({formatCount(eligiblePrimaryWithdrawals.length)})
              </option>
            </select>
            <select
              value={askTargetId}
              onChange={(e) => setAskTargetId(e.target.value)}
              className="w-full rounded-md border border-card-border bg-background px-3 py-2 text-foreground"
            >
              {currentOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
            {askKind === "bill_vote" && (
              <select
                value={askDirection}
                onChange={(e) => setAskDirection(e.target.value as "for" | "against")}
                className="w-full rounded-md border border-card-border bg-background px-3 py-2 text-foreground"
              >
                <option value="for">Ask for Aye vote</option>
                <option value="against">Ask for Nay vote</option>
              </select>
            )}
          </div>

          <div className="space-y-2">
            <label className="block text-body-sm font-medium text-muted">What you offer</label>
            <select
              value={offerKind}
              onChange={(e) => setOfferKind(e.target.value as DealOfferKind)}
              className="w-full rounded-md border border-card-border bg-background px-3 py-2 text-foreground"
            >
              <option value="regional_support">Regional support</option>
              <option value="future_bill_support">Future bill backing</option>
              <option value="sector_policy">Sector policy alignment</option>
              <option value="cabinet_consideration">Cabinet consideration</option>
            </select>
            <input
              type="text"
              maxLength={120}
              value={offerLabel}
              onChange={(e) => setOfferLabel(e.target.value)}
              placeholder="Describe your end of the bargain"
              className="w-full rounded-md border border-card-border bg-background px-3 py-2 text-foreground"
            />
          </div>

          <button
            type="button"
            disabled={busy || !askTargetId || view.openDealCount >= view.maxActiveDeals}
            onClick={() => void submitProposal()}
            className="w-full rounded-md bg-primary px-4 py-2 font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
          >
            {busy ? "Negotiating…" : "Propose political deal (1 action)"}
          </button>
        </div>
      ) : (
        <p className="text-body-sm text-muted">
          No open bills, active campaigns, or shared primaries are available for a deal right now.
        </p>
      )}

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
  );
}
