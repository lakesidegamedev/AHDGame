"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { formatCount, formatCountDelta, formatPercent } from "@/lib/ui/numbers";
import { useState } from "react";
import { MergerReviewCard, type MergerDecision } from "@/components/mergerReview/MergerReviewCard";
import type { MergerReviewQueueData } from "../useMergerReviewQueue";

interface Props {
  data: MergerReviewQueueData | null;
  onDecided: () => void;
  /** The seat's own action gate from the office briefing. */
  canAct: boolean;
}

/**
 * The competition officeholder's own surface: every merger referred to their
 * seat, and the decisions they have already handed down.
 *
 * Renders nothing when the duty does not apply, which the server decides. The
 * decision itself is authorized entirely server-side against the seat as it
 * stands at the moment of the request.
 */
export function MergerReviewQueuePanel({ data, onDecided, canAct }: Props) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState("");

  if (!data?.applies) return null;

  const pending = data.pending ?? [];
  const decided = data.decided ?? [];
  const compLevel = data.lawLevels?.competition ?? (data.enforcementLive ? 1 : 0);
  const subLevel = data.lawLevels?.subsidiaryLimits ?? 0;
  const fiLevel = data.lawLevels?.foreignInvestment ?? 0;
  const sbTaxLevel = data.lawLevels?.smallBusinessTax ?? 0;
  const sbLoanLevel = data.lawLevels?.smallBusinessLending ?? 0;
  const watchlist = data.concentrationWatchlist ?? [];

  const powers = [
    {
      title: "Merger review & 10% dominant cap",
      unlocked: compLevel >= 1,
      activeText: `Active (Competition Act L${compLevel})`,
      lockedText: "Locked · Requires Competition Act Level 1+",
    },
    {
      title: "General horizontal stake cap",
      unlocked: compLevel >= 3,
      activeText: compLevel >= 4 ? "Active · 15% cap (L4)" : "Active · 25% cap (L3)",
      lockedText: "Locked · Requires Competition Act Level 3+",
    },
    {
      title: "Structural breakup orders",
      unlocked: compLevel >= 3,
      activeText: compLevel >= 4 ? "Active · 40% trigger (L4)" : "Active · 50% trigger (L3)",
      lockedText: "Locked · Requires Competition Act Level 3+",
    },
    {
      title: "Subsidiary & foreign controls",
      unlocked: subLevel >= 1 || fiLevel >= 1,
      activeText: `Subsidiaries L${subLevel} · Foreign Inv. L${fiLevel}`,
      lockedText: "Open · Pass Subsidiary Limits or Foreign Investment Act",
    },
    {
      title: "Small business tax & credit support",
      unlocked: sbTaxLevel >= 1 || sbLoanLevel >= 1,
      activeText: `Tax Relief L${sbTaxLevel} · Credit Program L${sbLoanLevel}`,
      lockedText: "Inactive · Pass Small Business Tax Relief or Credit Program Act",
    },
  ];

  async function decide(id: string, decision: MergerDecision, note?: string) {
    setBusyId(id);
    setErr("");
    try {
      const res = await fetch(`/api/merger-reviews/${id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision, note }),
      });
      const d = await res.json();
      if (!res.ok) setErr(apiErrorText(d, "Decision failed"));
      else onDecided();
    } catch {
      setErr("Network error");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="rounded-xl border border-card-border bg-card p-4">
      <h3 className="text-body-lg font-semibold text-foreground">
        Competition authority &amp; antitrust
      </h3>
      <p className="mt-1 text-body-sm text-muted">
        Mergers referred to the {data.seatName}, plus national competition powers. Locked controls
        activate automatically once the legislature raises the relevant Competition, Subsidiary
        Limits, Foreign Investment, or Small Business Act.
      </p>

      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        {powers.map((p) => (
          <div
            key={p.title}
            className={
              p.unlocked
                ? "rounded-lg border border-card-border bg-card p-2.5"
                : "rounded-lg border border-dashed border-card-border bg-card/50 p-2.5 opacity-65"
            }
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-body-sm font-medium text-foreground">{p.title}</span>
              <span
                className={
                  p.unlocked
                    ? "rounded px-1.5 py-0.5 text-body-sm font-semibold text-success"
                    : "rounded px-1.5 py-0.5 text-body-sm font-medium text-muted"
                }
              >
                {p.unlocked ? "Active" : "Locked"}
              </span>
            </div>
            <p className="mt-1 text-body-sm text-muted">
              {p.unlocked ? p.activeText : p.lockedText}
            </p>
          </div>
        ))}
      </div>

      {watchlist.length > 0 && (
        <div className="mt-4">
          <h4 className="text-body-sm font-medium text-muted">
            Concentrated industries watchlist (Turn {watchlist[0]?.turn})
          </h4>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-left text-body-sm">
              <thead>
                <tr className="border-b border-card-border text-muted">
                  <th className="py-1.5 pr-3">Sector</th>
                  <th className="py-1.5 pr-3">Leader</th>
                  <th className="py-1.5 pr-3 text-right">Top-1</th>
                  <th className="py-1.5 pr-3 text-right">HHI / MHHI</th>
                  <th className="py-1.5 text-right">Breakup power</th>
                </tr>
              </thead>
              <tbody>
                {watchlist.slice(0, 8).map((item) => {
                  const breakupThreshold = compLevel >= 4 ? 40 : compLevel >= 3 ? 50 : null;
                  const eligible =
                    breakupThreshold != null && item.top1SharePct >= breakupThreshold;
                  const deltaStr =
                    item.mhhiDelta == null || item.mhhiDelta === 0
                      ? ""
                      : ` (${formatCountDelta(item.mhhiDelta)})`;
                  return (
                    <tr key={item.sectorType} className="border-b border-card-border/50">
                      <td className="py-1.5 pr-3 font-medium capitalize text-foreground">
                        {item.sectorType.split("_").join(" ")}
                      </td>
                      <td className="py-1.5 pr-3 text-muted">{item.topGroupName}</td>
                      <td className="py-1.5 pr-3 text-right tabular-nums text-foreground">
                        {formatPercent(item.top1SharePct, 1)}
                      </td>
                      <td className="py-1.5 pr-3 text-right tabular-nums text-foreground">
                        {formatCount(item.hhi)} / {formatCount(item.mhhi)}
                        {deltaStr && <span className="text-muted">{deltaStr}</span>}
                      </td>
                      <td className="py-1.5 text-right">
                        {breakupThreshold == null ? (
                          <span className="text-muted">Needs Competition Act L3+</span>
                        ) : eligible ? (
                          <span className="font-semibold text-error">Breakup eligible</span>
                        ) : (
                          <span className="text-muted">Below {breakupThreshold}% trigger</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {!data.enforcementLive && (
        <p className="mt-3 text-body-sm text-muted">
          Competition Act is currently at Level 0 (No Enforcement). Pass Competition Act Level 1+ in
          the legislature to enable merger referrals and the 10% dominant cross-ownership cap.
        </p>
      )}
      {err && <p className="mt-2 text-body-sm text-error">{err}</p>}

      <h4 className="mt-4 text-body-sm font-medium text-muted">Awaiting your decision</h4>
      {pending.length === 0 ? (
        <p className="mt-2 text-body-sm text-muted">No merger is waiting on you.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {pending.map((review) => (
            <MergerReviewCard
              key={review.id}
              review={review}
              busy={busyId === review.id}
              {...(canAct ? { onDecide: decide } : {})}
            />
          ))}
        </ul>
      )}

      {decided.length > 0 && (
        <>
          <h4 className="mt-4 text-body-sm font-medium text-muted">Already decided</h4>
          <ul className="mt-2 space-y-2">
            {decided.map((review) => (
              <MergerReviewCard
                key={review.id}
                review={review}
                busy={busyId === review.id}
                {...(canAct && review.status === "blocked" ? { onDecide: decide } : {})}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
