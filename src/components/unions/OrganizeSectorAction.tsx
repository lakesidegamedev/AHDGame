"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { apiErrorText } from "@/lib/errors/catalog";
import { buildOrganizePreview } from "@/lib/labour/rules/peoplePreview";

interface MyUnion {
  id: string;
  countryId: string;
  sectorType: string;
  name: string;
  /** Action points a targeted sector drive costs, quoted by the union route. */
  organizeActionCost: number;
  /** Union approval (0-100) driving gain scaling and head-to-head raid contests. */
  approval: number;
}

interface OrganizeSectorActionProps {
  countryId: string;
  sectorType: string;
  sectorId: string;
  /** Current workforce; used to quote a size-scaled treasury cost. */
  workers?: number;
  /** Current unionization 0-100; used when reinforcing an already-held shop. */
  unionization?: number;
  /** Union currently holding this sector's representation, or null if none. */
  representingUnionId?: string | null;
  representingUnionName?: string | null;
  /** Incumbent union approval (0-100) for deterministic raid-outcome preview. */
  representingUnionApproval?: number | null;
  /** Renders as an inner deck when nested inside UnionBustingPanel. */
  embedded?: boolean;
  /** Called after a successful organize/raid, so the caller can refetch the sector. */
  onOrganized?: () => void;
}

/**
 * Self-gating Union Leader action deck for organizing, reinforcing, or raiding
 * one sector directly from the sector People tab. Shows exact approval-scaled
 * unionization gain, deterministic raid head-to-head comparison, and up-front
 * AP + treasury cost before spending.
 */
export function OrganizeSectorAction({
  countryId,
  sectorType,
  sectorId,
  workers,
  unionization,
  representingUnionId,
  representingUnionName,
  representingUnionApproval,
  embedded = false,
  onOrganized,
}: OrganizeSectorActionProps) {
  const [myUnion, setMyUnion] = useState<MyUnion | null>(null);
  const [checked, setChecked] = useState(false);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function loadMyUnion() {
      try {
        const meRes = await fetch("/api/character/me");
        if (!meRes.ok) return;
        const meData = await meRes.json();
        const unionId: string | null = meData.character?.unionLeaderOf ?? null;
        if (!unionId) return;
        const unionRes = await fetch(`/api/unions/${unionId}`);
        if (!unionRes.ok) return;
        const unionData = await unionRes.json();
        if (cancelled || !unionData.union) return;
        setMyUnion({
          id: unionData.union.id,
          countryId: unionData.union.countryId,
          sectorType: unionData.union.sectorType,
          name: unionData.union.name,
          organizeActionCost:
            unionData.union.organizeSectorActionCost ?? unionData.union.organizeActionCost ?? 0,
          approval:
            typeof unionData.union.approval === "number" &&
            Number.isFinite(unionData.union.approval)
              ? unionData.union.approval
              : 50,
        });
      } catch {
        // Silent: self-gating affordance stays hidden if eligibility cannot be determined.
      } finally {
        if (!cancelled) setChecked(true);
      }
    }
    loadMyUnion();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!checked) return null;
  const eligible = myUnion && myUnion.countryId === countryId && myUnion.sectorType === sectorType;
  if (!eligible || !myUnion) return null;

  const currentU = unionization ?? 0;
  const preview = buildOrganizePreview({
    workers,
    unionization: currentU,
    representingUnionId,
    representingUnionApproval,
    myUnionId: myUnion.id,
    myUnionApproval: myUnion.approval,
  });

  const alreadyOurs = preview.mode === "reinforce";
  const isRaid = preview.mode === "raid";
  const treasuryFormatted = `$${preview.treasuryCost.toLocaleString("en-US")}`;

  async function handleOrganize() {
    if (!myUnion) return;
    setPending(true);
    setResult(null);
    try {
      const res = await fetch(`/api/unions/${myUnion.id}/organize-sector`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sectorId }),
      });
      const data = await res.json();
      setResult({
        ok: res.ok,
        text: res.ok
          ? (data.message ?? (isRaid ? "Raid succeeded." : "Sector organized."))
          : apiErrorText(data, isRaid ? "The raid failed." : "Failed to organize this sector."),
      });
      if (res.ok) onOrganized?.();
    } catch {
      setResult({ ok: false, text: "Network error. Nothing was spent." });
    } finally {
      setPending(false);
    }
  }

  return (
    <div
      className={
        embedded
          ? "space-y-3.5 rounded-lg border border-card-border bg-background/50 p-4"
          : "space-y-3.5 rounded-xl border border-card-border bg-card p-5"
      }
      data-testid="organize-sector-deck"
    >
      {/* Deck header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-body-lg font-bold text-foreground">Union organizing</h3>
          <Link
            href={`/unions/${myUnion.id}`}
            className="rounded border border-primary/40 bg-primary/10 px-2 py-0.5 text-body-sm font-semibold text-primary hover:underline"
          >
            {myUnion.name}
          </Link>
        </div>
        <span className="rounded border border-card-border bg-card px-2 py-0.5 text-body-sm font-semibold tabular-nums text-foreground">
          Your union approval: {Math.round(myUnion.approval)}%
        </span>
      </div>

      {/* Mode context line */}
      <p className="text-body-sm text-muted">
        {alreadyOurs ? (
          "Your union already organizes this sector. Another drive raises unionization further."
        ) : isRaid ? (
          <>
            Currently represented by{" "}
            {representingUnionId && representingUnionName ? (
              <Link
                href={`/unions/${representingUnionId}`}
                className="font-medium text-primary-ink hover:underline"
              >
                {representingUnionName}
              </Link>
            ) : (
              <span className="font-medium text-foreground">
                {representingUnionName ?? "a rival union"}
              </span>
            )}
            . Organizing here is a raid: your union tries to take representation away from theirs. A
            failed raid still costs the same.
          </>
        ) : (
          "This sector is currently unrepresented."
        )}
      </p>

      {/* Deterministic Head-to-Head Raid Approval Contest */}
      {isRaid && representingUnionApproval != null && preview.approvalEdge != null && (
        <div
          className="space-y-2.5 rounded-lg border border-card-border bg-card p-3.5 text-body-sm"
          data-testid="raid-contest-meter"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-foreground">
              Raid contest (need +{preview.raidRequiredEdge}pp approval lead)
            </span>
            <span
              className={`rounded border px-2 py-0.5 font-bold tabular-nums ${
                preview.raidWillSucceed
                  ? "border-success/40 bg-success/10 text-success"
                  : "border-error/40 bg-error/10 text-error"
              }`}
            >
              {preview.raidWillSucceed
                ? `Projected win (+${preview.approvalEdge.toFixed(1)}pp lead)`
                : `Will fail (${preview.approvalEdge >= 0 ? "+" : ""}${preview.approvalEdge.toFixed(1)}pp, need +${preview.raidRequiredEdge}pp)`}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 tabular-nums">
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <Link
                  href={`/unions/${myUnion.id}`}
                  className="truncate font-medium text-primary hover:underline"
                >
                  {myUnion.name}
                </Link>
                <span className="font-bold text-foreground">{Math.round(myUnion.approval)}%</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-track">
                <div
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${Math.max(2, Math.min(100, myUnion.approval))}%` }}
                />
              </div>
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                {representingUnionId && representingUnionName ? (
                  <Link
                    href={`/unions/${representingUnionId}`}
                    className="truncate font-medium text-muted hover:text-primary hover:underline"
                  >
                    {representingUnionName}
                  </Link>
                ) : (
                  <span className="truncate font-medium text-muted">
                    {representingUnionName ?? "Incumbent union"}
                  </span>
                )}
                <span className="font-bold text-foreground">
                  {Math.round(representingUnionApproval)}%
                </span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-track">
                <div
                  className="h-full rounded-full bg-warning"
                  style={{ width: `${Math.max(2, Math.min(100, representingUnionApproval))}%` }}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3-tile Organizing Outcome & Cost Summary */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3 text-body-sm">
        <div className="space-y-0.5 rounded-lg border border-card-border bg-card p-3">
          <span className="block text-muted">Projected unionization</span>
          <p className="text-body font-bold tabular-nums text-success">
            {currentU.toFixed(1)}% → {preview.projectedUnionization.toFixed(1)}% (+
            {preview.unionizationGain.toFixed(1)}pp)
          </p>
          <p className="text-muted">5.0pp × {Math.round(myUnion.approval)}% approval</p>
        </div>

        <div className="space-y-0.5 rounded-lg border border-card-border bg-card p-3">
          <span className="block text-muted">Representation &amp; drift</span>
          <p className="text-body font-bold text-primary">
            {alreadyOurs
              ? "Reinforces held shop"
              : isRaid
                ? "Transfers representation on win"
                : "Claims shop immediately"}
          </p>
          <p className="text-muted">Drift target tracks {Math.round(myUnion.approval)}% approval</p>
        </div>

        <div className="space-y-0.5 rounded-lg border border-card-border bg-card p-3">
          <span className="block text-muted">Drive cost</span>
          <p className="text-body-sm font-bold tabular-nums text-foreground">
            {myUnion.organizeActionCost} AP · {treasuryFormatted}
          </p>
          <p className="text-muted">
            Costs {myUnion.organizeActionCost} action points and{" "}
            {preview.treasuryCost.toLocaleString("en-US")} from the treasury
            {isRaid ? ", win or lose" : ""}
          </p>
        </div>
      </div>

      {/* Action footer */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-card-border pt-3">
        <span className="text-body-sm text-muted">
          {workers != null && workers > 0
            ? `${workers.toLocaleString("en-US")} workers in this sector`
            : "Targeted sector drive"}
        </span>
        <button
          type="button"
          disabled={pending}
          onClick={handleOrganize}
          className={`rounded-lg px-4 py-2 text-body-sm font-semibold text-white transition-colors disabled:opacity-50 ${
            isRaid
              ? "bg-error hover:bg-error/90"
              : "bg-primary text-primary-foreground hover:bg-primary/90"
          }`}
        >
          {pending ? "Working..." : isRaid ? "Raid this sector" : "Organize this sector"}
        </button>
      </div>

      {result && (
        <p
          role={result.ok ? "status" : "alert"}
          className={`text-body-sm font-medium ${result.ok ? "text-success" : "text-error"}`}
        >
          {result.text}
        </p>
      )}
    </div>
  );
}
