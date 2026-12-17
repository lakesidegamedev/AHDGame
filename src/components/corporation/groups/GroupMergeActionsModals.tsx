"use client";
import { useMemo, useState } from "react";
import { useCurrency } from "@/contexts/CurrencyContext";
import {
  GROUP_MERGE_MIN_TURNS,
  computeAdvisoryCancellation,
  groupMergeBaseTurns,
  quoteGroupMergeExpedite,
} from "@/lib/corporations/subsidiaries/rules/restructuring";
import type { GroupManagementView } from "./useGroupManagement";
import {
  BTN_DANGER,
  BTN_PRIMARY,
  BTN_SECONDARY,
  ModalShell,
  type RestructureFn,
} from "./RestructureModalShell";

type MergeTransition = Extract<
  GroupManagementView["pendingTransitions"][number],
  { kind: "merge" }
>;

function findMergeTransition(
  data: GroupManagementView,
  transitionId: string
): MergeTransition | undefined {
  return (data.pendingTransitions ?? []).find(
    (t): t is MergeTransition => t.kind === "merge" && t.id === transitionId
  );
}

export function CancelMergeModal({
  data,
  transitionId,
  busy,
  onClose,
  onSubmit,
}: {
  data: GroupManagementView;
  transitionId: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: RestructureFn;
}) {
  const { formatAmount } = useCurrency();
  const [localError, setLocalError] = useState("");
  const tr = findMergeTransition(data, transitionId);

  if (!tr) {
    return (
      <ModalShell title="Cancel merger" onClose={onClose}>
        <p className="text-body-sm text-muted">This merger is no longer active.</p>
      </ModalShell>
    );
  }

  const turnsLeft = Math.max(0, tr.endsTurn - data.currentTurn);
  const cancellation = computeAdvisoryCancellation(
    tr.advisorySchedules ?? [],
    tr.startedTurn,
    data.currentTurn
  );
  const blocked =
    turnsLeft <= 0 ? "This merger is already due to settle and can no longer be cancelled." : null;

  async function submit() {
    if (blocked || !tr) return;
    setLocalError("");
    const res = await onSubmit({ action: "cancel_merge", transitionId: tr.id }, data.rootId);
    if (res.ok) onClose();
    else setLocalError(res.error);
  }

  return (
    <ModalShell title="Cancel merger" onClose={onClose}>
      <p className="text-body-sm text-muted">
        Cancel the in-progress merger of <strong className="text-foreground">{tr.fromName}</strong>{" "}
        into <strong className="text-foreground">{tr.toName}</strong> ({turnsLeft}t remaining)?
      </p>

      <dl className="divide-y divide-card-border/60 border-t border-card-border pt-2 text-body-sm">
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Unspent financial services refund</dt>
          <dd className="font-mono font-semibold tabular-nums text-success">
            {formatAmount(cancellation.refundAnchor)} ({cancellation.unspentTurns}t)
          </dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Advisory spend already delivered</dt>
          <dd className="font-mono tabular-nums text-muted">
            {formatAmount(cancellation.deliveredAnchor)} ({cancellation.elapsedTurns}t)
          </dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Regulatory filing fee (20% of base fee)</dt>
          <dd className="font-mono text-muted">Non-refundable</dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Margin penalty &amp; cooldown</dt>
          <dd className="text-foreground">Clears -10 pts drag now; no merge cooldown</dd>
        </div>
      </dl>

      {tr.buyoutPaidAnchor > 0 && (
        <p className="rounded-[var(--corp-rad,6px)] border border-warning/40 bg-card px-3 py-2 text-body-sm text-warning">
          The {formatAmount(tr.buyoutPaidAnchor)} minority cash buyout already settled and will not
          be reversed. The parent keeps its 100% ownership of the bought-out shares.
        </p>
      )}

      {(blocked || localError) && (
        <p role="alert" className="text-body-sm text-error">
          {localError || blocked}
        </p>
      )}

      <div className="flex justify-end gap-2 pt-1">
        <button type="button" onClick={onClose} className={BTN_SECONDARY}>
          Keep merger
        </button>
        <button
          type="button"
          disabled={busy || Boolean(blocked)}
          onClick={submit}
          className={BTN_DANGER}
        >
          {busy ? "Cancelling..." : "Cancel merger"}
        </button>
      </div>
    </ModalShell>
  );
}

export function ExpediteMergeModal({
  data,
  transitionId,
  busy,
  onClose,
  onSubmit,
}: {
  data: GroupManagementView;
  transitionId: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: RestructureFn;
}) {
  const { formatAmount } = useCurrency();
  const [localError, setLocalError] = useState("");
  const tr = findMergeTransition(data, transitionId);

  const baseTurns = tr ? (tr.baseTurns ?? groupMergeBaseTurns(tr.twoBanks)) : 24;
  const baseIntegrationFeeAnchor = tr ? (tr.baseIntegrationFeeAnchor ?? tr.upfrontFeeAnchor) : 0;
  const bounds = useMemo(() => {
    if (!tr) return null;
    return quoteGroupMergeExpedite({
      startedTurn: tr.startedTurn,
      currentEndsTurn: tr.endsTurn,
      baseTurns,
      baseIntegrationFeeAnchor,
      currentTurn: data.currentTurn,
      existingSchedules: tr.advisorySchedules ?? [],
    });
  }, [tr, baseTurns, baseIntegrationFeeAnchor, data.currentTurn]);

  const [requestedEndsTurn, setRequestedEndsTurn] = useState<number | null>(null);
  const selectedEndsTurn = useMemo(() => {
    if (!bounds || !bounds.canExpedite) return null;
    if (requestedEndsTurn == null) return bounds.maxEndsTurn;
    return Math.max(bounds.minEndsTurn, Math.min(bounds.maxEndsTurn, requestedEndsTurn));
  }, [bounds, requestedEndsTurn]);

  const quote = useMemo(() => {
    if (!tr || selectedEndsTurn == null) return null;
    return quoteGroupMergeExpedite({
      startedTurn: tr.startedTurn,
      currentEndsTurn: tr.endsTurn,
      baseTurns,
      baseIntegrationFeeAnchor,
      currentTurn: data.currentTurn,
      existingSchedules: tr.advisorySchedules ?? [],
      requestedEndsTurn: selectedEndsTurn,
    });
  }, [tr, selectedEndsTurn, baseTurns, baseIntegrationFeeAnchor, data.currentTurn]);

  if (!tr || !bounds) {
    return (
      <ModalShell title="Speed up merger" onClose={onClose}>
        <p className="text-body-sm text-muted">This merger is no longer active.</p>
      </ModalShell>
    );
  }

  if (!bounds.canExpedite || !quote) {
    return (
      <ModalShell title="Speed up merger" onClose={onClose}>
        <p className="text-body-sm text-muted">
          {bounds.blockReason ?? "This merger cannot be sped up further."}
        </p>
        <div className="flex justify-end pt-1">
          <button type="button" onClick={onClose} className={BTN_SECONDARY}>
            Close
          </button>
        </div>
      </ModalShell>
    );
  }

  const currentLeft = Math.max(0, tr.endsTurn - data.currentTurn);
  const parentCash = data.parentCashAnchor ?? 0;
  const canAfford = parentCash >= quote.extraAdvisoryAnchor;
  const blocked = !canAfford
    ? `Parent needs ${formatAmount(quote.extraAdvisoryAnchor)} cash.`
    : null;

  const midEndsTurn = Math.floor((bounds.minEndsTurn + bounds.maxEndsTurn) / 2);
  const presets = [...new Set([bounds.maxEndsTurn, midEndsTurn, bounds.minEndsTurn])].sort(
    (a, b) => b - a
  );

  async function submit() {
    if (blocked || !tr || !quote) return;
    setLocalError("");
    const res = await onSubmit(
      {
        action: "expedite_merge",
        transitionId: tr.id,
        targetTotalTurns: quote.nextTotalTurns,
      },
      data.rootId
    );
    if (res.ok) onClose();
    else setLocalError(res.error);
  }

  return (
    <ModalShell title="Speed up merger" onClose={onClose}>
      <p className="text-body-sm text-muted">
        Hire extra financial services advisors to accelerate{" "}
        <strong className="text-foreground">{tr.fromName}</strong> into{" "}
        <strong className="text-foreground">{tr.toName}</strong>. Minimum total merger time is{" "}
        {GROUP_MERGE_MIN_TURNS} turns; each additional turn cut costs more than the last.
      </p>

      <div className="space-y-2.5 rounded-[var(--corp-rad,6px)] border border-card-border bg-card p-3 text-body-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-foreground">
            New timeline: {quote.remainingTurnsAfter}t left (saving {quote.turnsSaved}t)
          </span>
          <div className="flex flex-wrap gap-1">
            {presets.map((ends) => {
              const saved = tr.endsTurn - ends;
              const isFastest = ends === bounds.minEndsTurn;
              return (
                <button
                  key={ends}
                  type="button"
                  onClick={() => setRequestedEndsTurn(ends)}
                  className={`rounded-[4px] border px-2 py-0.5 font-mono text-body-sm ${
                    quote.nextEndsTurn === ends
                      ? "border-primary bg-background font-semibold text-foreground"
                      : "border-card-border text-muted hover:text-foreground"
                  }`}
                >
                  {isFastest ? `Fastest (-${saved}t)` : `-${saved}t`}
                </button>
              );
            })}
          </div>
        </div>
        {bounds.minEndsTurn < bounds.maxEndsTurn && (
          <label className="block space-y-1">
            <span className="sr-only">Turns to cut</span>
            <input
              type="range"
              min={1}
              max={tr.endsTurn - bounds.minEndsTurn}
              value={quote.turnsSaved}
              onChange={(e) => {
                const cut = Number(e.target.value) || 1;
                setRequestedEndsTurn(tr.endsTurn - cut);
              }}
              className="w-full accent-primary"
            />
            <div className="flex justify-between font-mono text-body-sm text-muted">
              <span>-1t ({currentLeft - 1}t left)</span>
              <span>
                -{tr.endsTurn - bounds.minEndsTurn}t ({bounds.minEndsTurn - data.currentTurn}t left)
              </span>
            </div>
          </label>
        )}
      </div>

      <dl className="divide-y divide-card-border/60 border-t border-card-border pt-2 text-body-sm">
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Remaining timeline</dt>
          <dd className="font-mono font-semibold tabular-nums">
            {currentLeft}t -&gt; {quote.remainingTurnsAfter}t (total {quote.nextTotalTurns}t)
          </dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Extra financial services fee (100% advisory)</dt>
          <dd className={`font-mono font-semibold tabular-nums ${canAfford ? "" : "text-error"}`}>
            {formatAmount(quote.extraAdvisoryAnchor)}
          </dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Updated advisory spend</dt>
          <dd className="font-mono tabular-nums">
            {formatAmount(Math.round(quote.newPerTurnAnchor))}/t for {quote.remainingTurnsAfter}t
          </dd>
        </div>
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Margin penalty window</dt>
          <dd className="font-mono tabular-nums text-warning">
            {tr.marginPenaltyPts} pts on both ({quote.remainingTurnsAfter}t left)
          </dd>
        </div>
      </dl>

      {(blocked || localError) && (
        <p role="alert" className="text-body-sm text-error">
          {localError || blocked}
        </p>
      )}

      <div className="flex items-center justify-between pt-1">
        <span className="font-mono text-body-sm tabular-nums text-muted">
          Parent cash: {formatAmount(parentCash)}
        </span>
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className={BTN_SECONDARY}>
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || Boolean(blocked)}
            onClick={submit}
            className={BTN_PRIMARY}
          >
            {busy ? "Speeding up..." : `Pay ${formatAmount(quote.extraAdvisoryAnchor)}`}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}
