"use client";

import { WikiHelpLink } from "@/components/wiki/WikiHelpLink";
import { useCallback, useEffect, useState } from "react";
import type { CountryId } from "@/lib/constants/countriesCore";
import { getCountryClientConfig } from "@/lib/constants/countryClientConfig";
import { WhippedBadge } from "@/components/bills/WhippedBadge";
import { apiErrorText } from "@/lib/errors/catalog";

type Stage = "house" | "senate" | "convicted" | "acquitted" | "dismissed" | "cancelled";

interface ImpeachmentDoc {
  _id: string;
  stage: Stage;
  targetName: string;
  filedByName: string;
  filedByNppId?: string;
  requestedByName?: string;
  houseVotesFor: number;
  houseVotesAgainst: number;
  houseVotesAbstain: number;
  houseVotingEndsOnTurn: number;
  senateVotesFor: number;
  senateVotesAgainst: number;
  senateVotesAbstain: number;
  senateVotingEndsOnTurn: number | null;
  /** All-seats bar for the open stage: chamber size + ayes needed to pass. */
  chamber?: { seats: number; needed: number } | null;
  /**
   * The viewer's own pre-whip ballot when a hard Player Whip force-set their
   * vote on this case ("for" | "against" | "abstain" | "unvoted"), else null.
   */
  myWhippedFromOriginal?: string | null;
}

type Office = "president" | "governor" | "vicePresident" | "cabinet";

export interface ImpeachmentPanelProps {
  countryId: CountryId;
  /** Office being impeached. Defaults to president for backward compatibility. */
  office?: Office;
  /** President: the sitting president's characterId (used to find the case). */
  targetCharacterId?: string | null;
  targetName?: string | null;
  targetCabinetMemberId?: string;
  targetNppId?: string;
  /** Governor: the state whose legislature tries the case. */
  state?: string;
  /** True when the viewer holds the office (hides the "File" affordance). */
  isViewerTarget: boolean;
  showFiling?: boolean;
}

const ACTIVE_STAGES: Stage[] = ["house", "senate"];

/**
 * Minimal impeachment surface on an executive page. Shows an in-progress case
 * (stage, live cached tally + vote buttons) or a "File Articles" affordance.
 * All eligibility is enforced server-side; the panel surfaces the resulting
 * error rather than pre-gating. Works for both the president (national two-
 * chamber) and a governor (single state-legislature vote).
 */
export default function ImpeachmentPanel({
  countryId,
  office = "president",
  targetCharacterId,
  targetName,
  targetCabinetMemberId,
  targetNppId,
  state,
  isViewerTarget,
  showFiling = true,
}: ImpeachmentPanelProps) {
  const isGovernor = office === "governor";
  const [active, setActive] = useState<ImpeachmentDoc | null>(null);
  const [filingWindow, setFilingWindow] = useState<{
    eligibleOnTurn: number | null;
    remainingTurns: number;
  } | null>(null);
  const [canFileViaPartyNpp, setCanFileViaPartyNpp] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // President cases are keyed by the target's characterId; governor cases by
  // state + office (the client need not know the sitting governor's id).
  const hasImpeachableTarget =
    getCountryClientConfig(countryId).governmentType === "presidential" &&
    (isGovernor ? Boolean(state && targetName) : Boolean(targetCharacterId || targetNppId));

  const load = useCallback(async () => {
    if (!hasImpeachableTarget) return;
    try {
      const params = isGovernor
        ? `countryId=${countryId}&office=governor&state=${encodeURIComponent(state ?? "")}`
        : `countryId=${countryId}&office=${office}${targetCharacterId ? `&targetCharacterId=${targetCharacterId}` : ""}${targetNppId ? `&targetNppId=${targetNppId}` : ""}${targetCabinetMemberId ? `&targetCabinetMemberId=${targetCabinetMemberId}` : ""}`;
      const res = await fetch(`/api/impeachments?${params}`);
      if (res.ok) {
        const data = (await res.json()) as {
          impeachments: ImpeachmentDoc[];
          canFileViaPartyNpp?: boolean;
          filingWindow?: { eligibleOnTurn: number | null; remainingTurns: number };
        };
        setFilingWindow(data.filingWindow ?? null);
        setCanFileViaPartyNpp(data.canFileViaPartyNpp === true);
        setActive(data.impeachments.find((i) => ACTIVE_STAGES.includes(i.stage)) ?? null);
      }
    } catch {
      /* ignore — panel stays quiet on network error */
    } finally {
      setLoading(false);
    }
  }, [
    countryId,
    isGovernor,
    office,
    state,
    targetCharacterId,
    targetCabinetMemberId,
    targetNppId,
    hasImpeachableTarget,
  ]);

  useEffect(() => {
    void load();
  }, [load]);

  const file = async (proposeViaPartyNpp = false) => {
    setBusy(true);
    setMessage(null);
    try {
      const body = isGovernor
        ? { countryId, office: "governor", state }
        : { countryId, office, targetCharacterId, targetCabinetMemberId, targetNppId };
      const res = await fetch("/api/impeachments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...body, proposeViaPartyNpp }),
      });
      const data = await res.json();
      setMessage(res.ok ? "Articles of impeachment filed." : apiErrorText(data, "Failed to file."));
      if (res.ok) await load();
    } catch {
      setMessage("Network error.");
    } finally {
      setBusy(false);
    }
  };

  const vote = async (value: "aye" | "nay" | "abstain") => {
    if (!active) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/impeachments/${active._id}/vote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ vote: value }),
      });
      const data = await res.json();
      setMessage(res.ok ? "Vote recorded." : apiErrorText(data, "Failed to vote."));
      if (res.ok) await load();
    } catch {
      setMessage("Network error.");
    } finally {
      setBusy(false);
    }
  };

  if (!hasImpeachableTarget || (!active && !showFiling)) return null;

  // Hold the quiet strip's line while the case loads, so the page below does
  // not drop when it appears.
  if (loading) {
    return (
      <section
        aria-busy="true"
        className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-card-border/70 px-4 py-2.5 text-body-sm"
      >
        <p className="text-muted">
          <span className="font-semibold text-foreground">Impeachment</span>
          <span className="mx-2 text-card-border">|</span>
          Checking for an open case.
        </p>
      </section>
    );
  }

  const officeLabel = isGovernor
    ? "Governor"
    : office === "vicePresident"
      ? "vice president"
      : office === "cabinet"
        ? "cabinet member"
        : "president";
  // Governor cases run as a single conviction vote at the "senate" stage.
  const stageChip = active
    ? active.stage === "house"
      ? "House vote — impeach"
      : isGovernor
        ? "State legislature — convict"
        : "Senate trial — convict"
    : null;

  const votes =
    active && active.stage === "house"
      ? {
          for: active.houseVotesFor,
          against: active.houseVotesAgainst,
          abstain: active.houseVotesAbstain,
        }
      : active
        ? {
            for: active.senateVotesFor,
            against: active.senateVotesAgainst,
            abstain: active.senateVotesAbstain,
          }
        : null;

  // No case open: one quiet line, not a panel. The full panel is for a live vote.
  if (!active) {
    return (
      <section className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-card-border/70 px-4 py-2.5 text-body-sm">
        <p className="text-muted">
          <span className="font-semibold text-foreground">Impeachment</span>
          <span className="mx-2 text-card-border">|</span>
          No case open against {targetName ?? `the ${officeLabel}`}.
        </p>
        {!isViewerTarget && (
          <button
            type="button"
            onClick={() => void file()}
            disabled={busy || (filingWindow?.remainingTurns ?? 0) > 0}
            className="font-semibold text-error/80 transition-colors hover:text-error disabled:opacity-50"
          >
            File articles of impeachment
          </button>
        )}
        {!isViewerTarget && canFileViaPartyNpp && (
          <button
            type="button"
            onClick={() => void file(true)}
            disabled={busy || (filingWindow?.remainingTurns ?? 0) > 0}
            className="font-semibold text-error/80 hover:text-error disabled:opacity-50"
          >
            File articles through party legislator
          </button>
        )}
        {filingWindow && filingWindow.remainingTurns > 0 && (
          <p className="w-full text-warning">
            Post-election protection: filing opens on turn {filingWindow.eligibleOnTurn}, in{" "}
            {filingWindow.remainingTurns} turns.
          </p>
        )}
        {message && <p className="w-full text-error">{message}</p>}
      </section>
    );
  }

  return (
    <section className="rounded-xl border border-card-border bg-card p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <h2 className="text-body font-bold text-foreground">
            Impeachment of {targetName ?? active.targetName}
          </h2>
          <WikiHelpLink screen="impeachment" />
        </div>
        {stageChip && (
          <span className="text-body-sm rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-warning font-semibold uppercase tracking-wide">
            {stageChip}
          </span>
        )}
      </div>

      <div className="mt-3 space-y-3">
        <p className="text-body-sm text-muted">
          Filed by <span className="font-semibold text-foreground">{active.filedByName}</span>
          {active.filedByNppId ? " (NPP legislator)" : ""}
          {active.requestedByName ? ` at the request of ${active.requestedByName}.` : "."}
        </p>
        <p className="text-body-sm text-muted">
          {active.stage === "house"
            ? "The lower chamber is voting on articles of impeachment. Passage needs a majority of ALL seats, not just votes cast."
            : isGovernor
              ? "The state legislature is voting on conviction. Removal needs two-thirds of ALL seats, not just votes cast."
              : "The upper chamber is voting on conviction. Removal needs two-thirds of ALL seats, not just votes cast."}{" "}
          Abstentions and seats that never vote count against passage.
        </p>
        {votes && (
          <div className="flex gap-4 text-body">
            <Tally label="For" value={votes.for} tone="success" />
            <Tally label="Against" value={votes.against} tone="error" />
            <Tally label="Abstain" value={votes.abstain} tone="muted" />
          </div>
        )}
        {active.chamber && (
          <div className="text-body-sm text-muted">
            <span className="font-semibold text-foreground">
              {active.chamber.needed} of {active.chamber.seats} seats
            </span>{" "}
            needed to {active.stage === "house" ? "impeach" : "convict"}. Currently{" "}
            {votes?.for ?? 0} aye.
          </div>
        )}
        {active.myWhippedFromOriginal && (
          <div>
            <WhippedBadge
              originalVote={active.myWhippedFromOriginal}
              originalLabel={
                active.myWhippedFromOriginal === "for"
                  ? "AYE"
                  : active.myWhippedFromOriginal === "against"
                    ? "NAY"
                    : active.myWhippedFromOriginal === "abstain"
                      ? "ABSTAIN"
                      : "no prior vote"
              }
              onRevert={async (v) => {
                if (v === "for") await vote("aye");
                else if (v === "against") await vote("nay");
                else if (v === "abstain") await vote("abstain");
              }}
            />
          </div>
        )}
        <div className="flex gap-2">
          {(["aye", "nay", "abstain"] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => vote(v)}
              disabled={busy}
              className="rounded-lg border border-card-border bg-card-elevated/40 px-3 py-1.5 text-body-sm font-medium text-foreground hover:border-primary/40 hover:bg-primary/5 disabled:opacity-50 transition-colors"
            >
              {v === "aye" ? "Aye" : v === "nay" ? "Nay" : "Abstain"}
            </button>
          ))}
        </div>
      </div>

      {message && <p className="mt-3 text-body-sm text-muted">{message}</p>}
    </section>
  );
}

function Tally({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: "success" | "error" | "muted";
}) {
  const color =
    tone === "success" ? "text-success" : tone === "error" ? "text-error" : "text-muted";
  return (
    <div className="text-center">
      <div className={`text-body-lg font-bold ${color}`}>{value}</div>
      <div className="text-body-sm font-medium text-muted">{label}</div>
    </div>
  );
}
