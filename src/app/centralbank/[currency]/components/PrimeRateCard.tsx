"use client";

import { InlineError } from "@/components/ui/InlineError";
import { useEffect, useState } from "react";
import { fetchJson } from "@/lib/observability/fetchJson";
import {
  MAX_RATE_CHANGE_DELTA,
  AGGRESSIVE_CUT_SCRUTINY,
  PRIME_RATE_STEP,
  snapToPrimeRateGrid,
} from "@/lib/db/types/centralBank";
import { computeRateLimits, widenedCapSentence } from "@/lib/centralBank/rateLimits";
import { CentralBankSection } from "./CentralBankSection";

export interface RateGovernance {
  allowedActions: Array<{ action: string; allowed: boolean; reason?: string }>;
  nextDeadline: { turn: number; kind: string } | null;
}

export function PrimeRateCard({
  primeRate,
  isChair,
  chairControlsLocked,
  governmentControlled = false,
  viewerSetsRate = false,
  committeeSeated = false,
  committeeDead = false,
  onOpenCommittee,
  lastRateChangeTurn,
  currentTurn,
  bankApiBasePath,
  onChanged,
  governance,
  governanceEndpoint,
  inflationRate,
  expectedInflation,
  targetInflation,
  neutralPrimeRate,
  rateNeutralPrimeRate,
}: {
  primeRate: number;
  isChair: boolean;
  chairControlsLocked: boolean;
  /** The government, not the bank, sets the rate (pre-1997 Bank of England). */
  governmentControlled?: boolean;
  /** Viewer is the head of government or finance minister under government control. */
  viewerSetsRate?: boolean;
  /** A committee is seated, so the rate moves by vote and this card cannot set it. */
  committeeSeated?: boolean;
  /** A committee exists but has no seated governors, so the chair sets the rate directly. */
  committeeDead?: boolean;
  /** Jump to the committee tab; rendered as the call to action when seated. */
  onOpenCommittee?: () => void;
  lastRateChangeTurn: number | null;
  currentTurn: number;
  bankApiBasePath: string;
  onChanged: () => void;
  /** Server-driven eligibility; when present it owns the control's disabled state. */
  governance?: RateGovernance | null;
  /** FOMC panel endpoint to load governance from when no prop is passed. */
  governanceEndpoint?: string;
  /** Stored inflation, target, and neutral rate the rate API measures widened caps against. */
  inflationRate?: number | null;
  expectedInflation?: number | null;
  targetInflation?: number | null;
  neutralPrimeRate?: number | null;
  rateNeutralPrimeRate?: number | null;
}) {
  const [pendingRate, setPendingRate] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [rateError, setRateError] = useState<string | null>(null);
  const [fetchedGovernance, setFetchedGovernance] = useState<RateGovernance | null>(null);

  useEffect(() => {
    if (governance !== undefined || !governanceEndpoint) return;
    let cancelled = false;
    fetchJson<{ governance?: RateGovernance }>(governanceEndpoint, {
      feature: "prime-rate-governance",
    })
      .then((body) => {
        if (!cancelled && body?.governance) setFetchedGovernance(body.governance);
      })
      .catch((_error: unknown) => {
        // fetchJson already reports genuine faults; a rejection explicitly
        // keeps the prop fallback below.
        if (!cancelled) setFetchedGovernance(null);
      });
    return () => {
      cancelled = true;
    };
  }, [governance, governanceEndpoint]);

  // Server-driven eligibility owns the control when available; the prop
  // derivation below is only the fallback for banks without a committee.
  const effectiveGovernance = governance ?? fetchedGovernance;
  const setRateAction = effectiveGovernance?.allowedActions.find((a) => a.action === "set_rate");
  const governedRefusal = setRateAction && !setRateAction.allowed ? setRateAction.reason : null;

  const currentRate = pendingRate ?? primeRate;

  const handleSubmit = async () => {
    if (pendingRate === null) return;
    setSubmitting(true);
    setRateError(null);
    try {
      const res = await fetch(`${bankApiBasePath}/rate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rate: pendingRate,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        }),
      });
      if (!res.ok) {
        const json = await res.json();
        throw new Error((json as { error?: string }).error || "Failed to update rate");
      }
      setPendingRate(null);
      setReason("");
      setRateError(null);
      onChanged();
    } catch (err) {
      setRateError(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setSubmitting(false);
    }
  };

  const gridBase = snapToPrimeRateGrid(primeRate);
  const limits = computeRateLimits({
    primeRate,
    inflation: inflationRate,
    expectedInflation,
    target: targetInflation,
    neutralRate: rateNeutralPrimeRate ?? neutralPrimeRate,
  });
  const turnsSinceLast = lastRateChangeTurn !== null ? currentTurn - lastRateChangeTurn : Infinity;
  const cooldownRemaining = Math.max(0, limits.cooldownTurns - turnsSinceLast);
  const onCooldown = cooldownRemaining > 0;
  const rateFloor = limits.floor;
  const rateCeiling = limits.ceiling;
  const widenedSentence = widenedCapSentence(limits);
  const aggressiveCutThreshold = gridBase - MAX_RATE_CHANGE_DELTA;
  const cutScrutinyExempt = limits.cutWidened;
  const isAggressiveCut =
    !cutScrutinyExempt && pendingRate !== null && pendingRate < aggressiveCutThreshold - 1e-9;

  return (
    <CentralBankSection title="Prime rate" level="aside">
      <p className="text-heading font-semibold tabular-nums text-foreground">
        {(primeRate ?? 0).toFixed(2)}%
      </p>

      {(targetInflation != null || neutralPrimeRate != null) && (
        <div className="mt-4">
          <p className="text-body-sm text-muted">Policy benchmarks</p>
          <dl className="mt-1 text-body">
            {targetInflation != null && (
              <div className="flex min-w-0 justify-between gap-3 border-b border-card-border/60 py-1.5">
                <dt className="min-w-0 text-muted">Inflation target</dt>
                <dd className="shrink-0 font-medium tabular-nums text-foreground">
                  {targetInflation.toFixed(2)}%
                </dd>
              </div>
            )}
            {neutralPrimeRate != null && (
              <div className="flex min-w-0 justify-between gap-3 py-1.5">
                <dt className="min-w-0 text-muted">Neutral prime rate</dt>
                <dd className="shrink-0 font-medium tabular-nums text-foreground">
                  {neutralPrimeRate.toFixed(2)}%
                </dd>
              </div>
            )}
          </dl>
        </div>
      )}

      {governmentControlled && (
        <p className="mt-4 text-body-sm text-muted">
          This bank has no operational independence: the rate is set by the head of government or
          the finance minister, not by the bank. Independence would take an act of the legislature.
        </p>
      )}

      {!governmentControlled && isChair && chairControlsLocked && (
        <p className="mt-4 text-body-sm font-medium text-warning">
          Chair rate controls are locked by an administrator.
        </p>
      )}

      {committeeSeated && !governmentControlled && (
        <p className="mt-4 text-body-sm text-muted">
          A committee is seated: the rate moves by committee vote, not by chair decree.
          {onOpenCommittee && (
            <>
              {" "}
              <button
                type="button"
                onClick={onOpenCommittee}
                className="font-semibold text-foreground underline underline-offset-2"
              >
                Open the committee room
              </button>
              .
            </>
          )}
        </p>
      )}

      {committeeDead && !governmentControlled && (
        <p className="mt-4 text-body-sm text-warning">
          No governors are seated, so the chair is setting the rate directly until at least one
          governor is confirmed.
          {onOpenCommittee && (
            <>
              {" "}
              <button
                type="button"
                onClick={onOpenCommittee}
                className="font-semibold text-foreground underline underline-offset-2"
              >
                Nominate governors
              </button>{" "}
              to restore the committee&apos;s vote.
            </>
          )}
        </p>
      )}

      {(setRateAction
        ? true
        : !committeeSeated &&
          (governmentControlled ? viewerSetsRate : isChair && !chairControlsLocked)) && (
        <div className="mt-5 space-y-3 border-t border-card-border pt-4">
          <div className="flex flex-col gap-1">
            <label className="shrink-0 text-body font-semibold text-foreground">Adjust rate</label>
            <span className="text-body-sm leading-snug text-muted">
              Hike max +{limits.maxHike.toFixed(2)}% · Cut max -{limits.maxCut.toFixed(2)}% · one
              change per {limits.cooldownTurns} turns
            </span>
            {widenedSentence && (
              <span className="text-body-sm leading-snug text-warning">{widenedSentence}</span>
            )}
          </div>
          {limits.hikeSteps.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-body-sm text-muted">Hike by</span>
              {limits.hikeSteps.map((step) => (
                <button
                  key={step}
                  type="button"
                  onClick={() => setPendingRate(gridBase + step)}
                  disabled={submitting || onCooldown || governedRefusal !== null}
                  className="rounded-md border border-card-border px-2 py-1 text-body-sm tabular-nums text-foreground transition-colors hover:bg-card-elevated disabled:opacity-40"
                >
                  +{step.toFixed(2)}
                </button>
              ))}
            </div>
          )}
          {limits.cutSteps.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-body-sm text-muted">Cut by</span>
              {limits.cutSteps.map((step) => (
                <button
                  key={step}
                  type="button"
                  onClick={() => setPendingRate(Math.max(0, gridBase - step))}
                  disabled={submitting || onCooldown || governedRefusal !== null}
                  className="rounded-md border border-card-border px-2 py-1 text-body-sm tabular-nums text-foreground transition-colors hover:bg-card-elevated disabled:opacity-40"
                >
                  -{step.toFixed(2)}
                </button>
              ))}
            </div>
          )}
          {onCooldown && (
            <p className="text-body-sm text-warning">
              On cooldown: {cooldownRemaining} more turn
              {cooldownRemaining === 1 ? "" : "s"} before the next rate change.
            </p>
          )}
          {governedRefusal && <p className="text-body-sm text-warning">{governedRefusal}</p>}
          {effectiveGovernance?.nextDeadline && (
            <p className="text-body-sm text-muted">
              Next deadline: turn {effectiveGovernance.nextDeadline.turn} (
              {effectiveGovernance.nextDeadline.kind === "meeting_deadline"
                ? "the vote closes"
                : "next session opens"}
              ).
            </p>
          )}
          {isAggressiveCut && (
            <p className="text-body-sm text-warning">
              Aggressive cut. This move exceeds the normal ±{MAX_RATE_CHANGE_DELTA.toFixed(2)}%
              threshold and will add{" "}
              <span className="font-semibold">+{AGGRESSIVE_CUT_SCRUTINY} scrutiny</span> to the
              chair immediately.
            </p>
          )}
          <div className="flex items-center gap-2">
            <button
              onClick={() =>
                setPendingRate(Math.max(rateFloor, (pendingRate ?? gridBase) - PRIME_RATE_STEP))
              }
              className="flex h-9 w-9 items-center justify-center rounded-md border border-card-border text-foreground transition-colors hover:bg-card-elevated disabled:opacity-40"
              disabled={
                submitting ||
                onCooldown ||
                governedRefusal !== null ||
                (pendingRate ?? gridBase) - PRIME_RATE_STEP < rateFloor - 1e-9
              }
            >
              -
            </button>
            <span className="min-w-[4rem] text-center text-body-lg font-semibold tabular-nums text-foreground">
              {currentRate.toFixed(2)}%
            </span>
            <button
              onClick={() =>
                setPendingRate(Math.min(rateCeiling, (pendingRate ?? gridBase) + PRIME_RATE_STEP))
              }
              className="flex h-9 w-9 items-center justify-center rounded-md border border-card-border text-foreground transition-colors hover:bg-card-elevated disabled:opacity-40"
              disabled={
                submitting ||
                onCooldown ||
                governedRefusal !== null ||
                (pendingRate ?? gridBase) + PRIME_RATE_STEP > rateCeiling + 1e-9
              }
            >
              +
            </button>
          </div>
          <p className="text-body-sm text-muted">
            Allowed range this change: {rateFloor.toFixed(2)}% to {rateCeiling.toFixed(2)}%
            {!cutScrutinyExempt && aggressiveCutThreshold > rateFloor && (
              <>
                {" "}
                · cuts below {aggressiveCutThreshold.toFixed(2)}% add {AGGRESSIVE_CUT_SCRUTINY}{" "}
                scrutiny
              </>
            )}
          </p>
          <input
            type="text"
            placeholder="Reason (optional)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={200}
            disabled={onCooldown || governedRefusal !== null}
            className="w-full rounded-md border border-card-border bg-background px-3 py-2 text-body text-foreground placeholder:text-muted focus:border-primary/50 focus:outline-none disabled:opacity-60"
          />
          <button
            onClick={handleSubmit}
            disabled={
              submitting ||
              onCooldown ||
              governedRefusal !== null ||
              pendingRate === null ||
              pendingRate === primeRate
            }
            className="w-full rounded-md bg-primary px-4 py-2 text-body font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:bg-card-border disabled:text-muted"
          >
            {submitting ? "Updating..." : "Confirm rate change"}
          </button>
          <InlineError error={rateError} className="text-body-sm text-error" />
        </div>
      )}
    </CentralBankSection>
  );
}
