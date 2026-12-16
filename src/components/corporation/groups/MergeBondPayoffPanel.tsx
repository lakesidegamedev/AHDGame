"use client";
import { useState } from "react";
import {
  defaultBondPayoffFundingSource,
  planParentBondPayoff,
  type BondPayoffFundingSource,
} from "@/lib/corporations/subsidiaries/rules/bondPayoff";
import { useCurrency } from "@/contexts/CurrencyContext";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { BTN_PRIMARY, BTN_SECONDARY } from "./RestructureModalShell";

export type PayoffBondsFn = (
  targetCorpId: string,
  parentCorpId: string,
  fundingSource?: BondPayoffFundingSource
) => Promise<{ ok: true; payload: unknown } | { ok: false; error: string }>;

export function MergeBondPayoffPanel({
  corpId,
  corpName,
  rootId,
  bondCount,
  bondPayoffAnchor,
  subsidiaryCashAnchor,
  parentCashAnchor,
  imfBailoutActive,
  busy,
  onPayoffBonds,
  onCleared,
}: {
  corpId: string;
  corpName: string;
  rootId: string;
  bondCount: number;
  bondPayoffAnchor: number;
  subsidiaryCashAnchor: number;
  parentCashAnchor: number;
  imfBailoutActive: boolean;
  busy: boolean;
  onPayoffBonds?: PayoffBondsFn;
  onCleared: (clearedCorpId: string) => void;
}) {
  const { formatAmount } = useCurrency();
  const [fundingChoice, setFundingChoice] = useState<{
    fromId: string;
    source: BondPayoffFundingSource;
  } | null>(null);
  const [confirmPayoffForId, setConfirmPayoffForId] = useState<string | null>(null);
  const [payoffBusy, setPayoffBusy] = useState(false);
  const [payoffError, setPayoffError] = useState("");

  const defaultSource = defaultBondPayoffFundingSource({
    externalFaceAnchor: bondPayoffAnchor,
    parentCashAnchor,
    subsidiaryCashAnchor,
  });
  const fundingSource = fundingChoice?.fromId === corpId ? fundingChoice.source : defaultSource;
  const confirmPayoff = confirmPayoffForId === corpId;
  const payoffPlan = planParentBondPayoff({
    externalFaceAnchor: bondPayoffAnchor,
    parentCashAnchor,
    subsidiaryCashAnchor,
    fundingSource,
  });

  async function handleBondPayoff() {
    if (!onPayoffBonds || imfBailoutActive || !payoffPlan.canAfford) return;
    setPayoffBusy(true);
    setPayoffError("");
    try {
      const res = await onPayoffBonds(corpId, rootId, fundingSource);
      if (res.ok) {
        setConfirmPayoffForId(null);
        onCleared(corpId);
      } else {
        setPayoffError(res.error);
      }
    } finally {
      setPayoffBusy(false);
    }
  }

  return (
    <div
      data-testid="merge-bond-payoff-panel"
      className="space-y-2.5 rounded-[var(--corp-rad,6px)] border border-warning/45 bg-card p-3 text-body-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-semibold text-foreground">Outstanding bonds on {corpName}</span>
        <span className="font-mono font-semibold tabular-nums text-warning">
          {bondCount} {bondCount === 1 ? "bond" : "bonds"} ·{" "}
          {formatAmount(payoffPlan.totalPayoffAnchor)}
        </span>
      </div>
      {imfBailoutActive ? (
        <p className="text-muted">
          This subsidiary is under IMF restructuring, so its bonds are managed by the IMF facility
          and cannot be paid off here.
        </p>
      ) : (
        <>
          <p className="text-muted">
            Merging requires settling the absorbed company&apos;s bonds first. Paying them off
            retires all outstanding bonds at face value and unlocks this merger.
          </p>
          {subsidiaryCashAnchor > 0 && payoffPlan.totalPayoffAnchor > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted">Pay off using</span>
              <div className={PILL_TRACK} role="group" aria-label="Bond payoff funding source">
                {(
                  [
                    { id: "parent", label: "Parent cash" },
                    { id: "subsidiary_first", label: "Subsidiary cash first" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={fundingSource === opt.id}
                    disabled={busy || payoffBusy}
                    onClick={() => {
                      setFundingChoice({ fromId: corpId, source: opt.id });
                      setConfirmPayoffForId(null);
                      setPayoffError("");
                    }}
                    className={`px-2.5 py-0.5 text-body-sm ${pillClass(fundingSource === opt.id)}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <dl className="divide-y divide-card-border/60 border-t border-card-border/60 pt-1.5 text-body-sm">
            {payoffPlan.subsidiaryContributionAnchor > 0 && (
              <div className="flex justify-between py-1">
                <dt className="text-muted">From {corpName} cash</dt>
                <dd className="font-mono tabular-nums">
                  {formatAmount(payoffPlan.subsidiaryContributionAnchor)}
                </dd>
              </div>
            )}
            <div className="flex justify-between py-1">
              <dt className="text-muted">From parent cash</dt>
              <dd className="font-mono tabular-nums">
                {formatAmount(payoffPlan.parentContributionAnchor)}
              </dd>
            </div>
            <div className="flex justify-between py-1 font-semibold">
              <dt className="text-foreground">Bond payoff total</dt>
              <dd className="font-mono tabular-nums">
                {formatAmount(payoffPlan.totalPayoffAnchor)}
              </dd>
            </div>
          </dl>
          {!payoffPlan.canAfford && (
            <p className="text-error">
              Short by {formatAmount(payoffPlan.shortfallAnchor)} with this funding option.
              {fundingSource === "parent" && subsidiaryCashAnchor > 0
                ? " Try Subsidiary cash first."
                : ""}
            </p>
          )}
          {payoffError && (
            <p role="alert" className="text-error">
              {payoffError}
            </p>
          )}
          {onPayoffBonds && (
            <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
              {confirmPayoff ? (
                <>
                  <span className="text-muted">
                    Retire {bondCount} {bondCount === 1 ? "bond" : "bonds"} now?
                  </span>
                  <button
                    type="button"
                    disabled={busy || payoffBusy}
                    onClick={() => setConfirmPayoffForId(null)}
                    className={BTN_SECONDARY}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={busy || payoffBusy || !payoffPlan.canAfford}
                    onClick={handleBondPayoff}
                    className={BTN_PRIMARY}
                  >
                    {payoffBusy
                      ? "Paying off..."
                      : `Confirm payoff (${formatAmount(payoffPlan.totalPayoffAnchor)})`}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={busy || payoffBusy || !payoffPlan.canAfford}
                  onClick={() => {
                    setPayoffError("");
                    setConfirmPayoffForId(corpId);
                  }}
                  className={BTN_PRIMARY}
                >
                  Pay off bonds ({formatAmount(payoffPlan.totalPayoffAnchor)})
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
