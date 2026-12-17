"use client";

import { SupplyBillTerms } from "@/components/budget/SupplyBillTerms";
import { SupplyExpirationBanner } from "@/components/budget/SupplyExpirationBanner";
import { OmnibusAmendmentPanel } from "@/components/budget/OmnibusAmendmentPanel";

import { useState, useEffect, useCallback, useRef } from "react";
import { trackAction } from "@/lib/observability/actionBreadcrumb";
import { captureProductEvent } from "@/lib/analytics/capture";
import Link from "next/link";
import { submitVote, type VoteRequest } from "./submitVote";
import { inboxReturn } from "@/lib/inbox/billReturn";
import { useParams, useSearchParams } from "next/navigation";
import { useToast } from "@/contexts/ToastContext";
import { BillPageErrorBoundary } from "@/components/BillPageErrorBoundary";
import { BillDetailSkeleton } from "./components/BillDetailSkeleton";
import { type CountryId } from "@/lib/constants/countriesCore";
import { getCountryClientConfig } from "@/lib/constants/countryClientConfig";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { useActivePreset } from "@/contexts/RegisteredCountriesContext";
import { BillProvisionsSection } from "@/components/legislature/BillProvisionsSection";
import type { BillDetail } from "../../../../lib/legislature/dto/billDetail";
import { chamberLabel } from "./billHelpers";
import { otherChamber } from "@/lib/billLifecycleHelpers";
import { BillHero } from "./components/BillHero";
import { VoteBar } from "./components/VoteBar";
import { VoteShiftPreview } from "@/components/bills/VoteShiftPreview";
import { VoteTallyTable } from "./components/VoteTallyTable";
import { VoteListTable } from "./components/VoteListTable";
import { TimelineStepper } from "./components/TimelineStepper";
import { OverrideChamberBar } from "./components/OverrideChamberBar";
import { DeadlineCountdown } from "./components/DeadlineCountdown";
import { WhippedBadge } from "@/components/bills/WhippedBadge";
import { BillWhipPanel } from "@/components/bills/BillWhipPanel";
import { BillPledgePanel } from "@/components/bills/BillPledgePanel";
import { BillDiscussionPanel } from "@/components/bills/BillDiscussionPanel";
import { VoteSeatingChart } from "@/components/legislature/dispatch/VoteSeatingChart";
import {
  VoteLegend,
  VoteBar as DispatchVoteBar,
} from "@/components/legislature/dispatch/primitives";
import { getLegislativeProcess } from "@/lib/legislature/process";
import { VetoMessageModal } from "@/app/country/[code]/region/[id]/office/tabs/legislation/VetoMessageModal";
import { apiErrorText } from "@/lib/errors/catalog";
import { ConfidenceBillControl } from "./components/ConfidenceBillControl";

// ── Main page ─────────────────────────────────────────────────────────────────

function BillDetailContent({ initialBill }: { initialBill: BillDetail | null }) {
  const returnToInbox = inboxReturn(useSearchParams());
  const params = useParams<{ id: string }>();
  const id = typeof params?.id === "string" ? params.id : undefined;
  const { showToast } = useToast();
  const preset = useActivePreset();
  const [bill, setBill] = useState<BillDetail | null>(initialBill);
  const [loading, setLoading] = useState(initialBill === null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [voting, setVoting] = useState(false);
  const submitting = useRef(false);
  const [uncertain, setUncertain] = useState(false);
  const [voteTableChamber, setVoteTableChamber] = useState<"origin" | "other">("origin");
  const [vetoModalOpen, setVetoModalOpen] = useState(false);

  const fetchBill = useCallback(async () => {
    if (!id) return false;
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/congress/bills/${id}`, { cache: "no-store" });
      if (!res.ok) {
        setError(res.status === 404 ? "Bill not found." : "Failed to load bill.");
        return false;
      }
      setBill(await res.json());
      setUncertain(false);
      return true;
    } catch {
      setError("Failed to load bill.");
      return false;
    } finally {
      setLoading(false);
    }
  }, [id]);

  // The server already supplied the first load; only fetch when it did not.
  const seeded = useRef(initialBill !== null);
  useEffect(() => {
    if (seeded.current) {
      seeded.current = false;
      return;
    }
    fetchBill();
  }, [fetchBill]);

  if (!id) {
    // Params not resolved yet — show the same skeleton as the data fetch.
    return <BillDetailSkeleton />;
  }

  async function sendVote(request: VoteRequest) {
    if (!id || submitting.current || uncertain) return;
    submitting.current = true;
    setError("");
    setMessage("");
    setVoting(true);
    try {
      trackAction(`legislation.${request.action}`, { billId: id });
      const outcome = await submitVote(id, request, fetchBill);
      if (outcome.kind === "rejected") {
        setError(outcome.message);
        return;
      }
      if (outcome.kind === "unavailable") setUncertain(true);
      if (outcome.message) {
        setMessage(outcome.message);
        showToast(outcome.message);
      }
      if (outcome.kind === "confirmed" && request.action === "vote")
        void captureProductEvent("bill_voted", { bill_id: id, vote: request.vote });
    } finally {
      submitting.current = false;
      setVoting(false);
    }
  }

  function handleVote(isOtherChamber: boolean, vote: "for" | "against" | "abstain") {
    return sendVote({ action: "vote", vote, isOtherChamber });
  }

  async function handleAction(action: string, extra?: Record<string, unknown>) {
    setError("");
    setMessage("");
    trackAction(`legislation.${action}`, { billId: id, ...extra });
    const res = await fetch(`/api/congress/bills/${id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...extra }),
    });
    const d = await res.json();
    if (!res.ok) {
      setError(apiErrorText(d, "Request failed. Try again."));
      return;
    }
    setMessage(d.message);
    showToast(d.message);
    fetchBill();
  }

  if (loading) return <BillDetailSkeleton />;

  if (uncertain)
    return (
      <main className="mx-auto max-w-lg space-y-4 p-6">
        <h1 className="text-heading font-semibold">Check your vote</h1>
        <p role="alert">
          {message || "We could not confirm the response."} Check the latest voting record before
          voting again. This will only read the result.
        </p>
        {error && (
          <p role="alert" className="text-error">
            {error}
          </p>
        )}
        <button
          type="button"
          className="min-h-12 rounded-lg bg-primary px-4 font-semibold text-primary-foreground"
          onClick={() => void fetchBill()}
        >
          Check vote status
        </button>
        {returnToInbox && (
          <Link className="block p-3 text-primary" href={returnToInbox}>
            Back to Inbox
          </Link>
        )}
      </main>
    );

  if (error && !bill)
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-4 px-6">
        <p className="text-error text-body">{error}</p>
        <Link
          href={returnToInbox ?? "/congress?chamber=senate&tab=bills"}
          className="text-body text-primary hover:underline"
        >
          {returnToInbox ? "← Back to Inbox" : "← Back to bills"}
        </Link>
      </div>
    );

  if (!bill) return null;

  const isActive = bill.status === "active";
  const isActiveOther = bill.status === "active_other";
  // Both chambers voting at once: the origin module and the second-chamber
  // module are BOTH live, so every gate below that means "this chamber is on
  // the floor" has to admit it. Without this the vote widgets render only once
  // a vote exists, which on a bill nobody has voted on yet is never.
  const isConcurrent = bill.status === "active_both";
  const isCabinetReview = bill.status === "cabinet_review";
  // JP Shūgiin override reuses the main votes/votingEndsAt fields, so reuse the
  // origin VoteBar — same shape as `active`, just with a 2/3 supermajority rule.
  const isJpOverride = bill.status === "override_shugiin";
  // Legacy bills may omit countryId; fall back to UK for state-scoped UK bills, otherwise US.
  const resolvedCountryId: CountryId =
    bill.countryId ?? (bill.stateId?.startsWith("uk_") ? "UK" : "US");
  const legislature = getCountryClientConfig(resolvedCountryId, preset).legislature;
  // Skip bicameral tally tabs and second-chamber/executive-override sections
  // when the country's legislature only runs the lower chamber for the player
  // loop (UK Commons, DE Bundestag, IE Dáil, CN NPC). Driven by the
  // legislature.bicameral config flag — see countries.ts.
  // Era-aware: TR 1953 is unicameral (no Senato).
  const isUnicameral = !legislature.bicameral;
  const backHref = returnToInbox ?? legislature.path;
  const backLabel = returnToInbox ? "← Back to Inbox" : `← Back to ${legislature.name}`;

  // Derive the "other" chamber label for bicameral display.
  // otherChamber() maps house↔senate (US) and shugiin↔sangiin (JP); unicameral
  // legislatures (UK Commons, DE Bundestag) return the same chamber, rendered
  // inert by the isUnicameral gates below.
  const otherChamberName =
    bill.originChamber === "cabinet" ? "sangiin" : otherChamber(bill.originChamber);

  const filibustered = (bill.filibusterInvocations?.length ?? 0) > 0;
  const senateIsOrigin = bill.originChamber === "senate";
  const otherRequiredPct = filibustered && !senateIsOrigin ? 60 : undefined;

  // Nationalize/privatize bills need a two-thirds supermajority in free
  // legislatures (spec 2026-06-05) — surfaced in words, not a raw percentage.
  const supermajority = bill.passRule?.rule === "twoThirds";
  const supermajorityPct = supermajority ? 67 : undefined;
  const supermajorityLabel = supermajority ? "Two-thirds supermajority to pass" : undefined;

  // Pass threshold for the chamber currently on the floor (the seating-chart
  // hero). Two-thirds (nat/priv) and the JP Shūgiin override both clear 67%;
  // an invoked filibuster lifts the Senate to 60% (3/5 cloture). Everything
  // else is a simple majority (handled by the chart's default).
  const heroRequiredPct = supermajority
    ? 67
    : isJpOverride
      ? 67
      : filibustered && bill.currentChamber === "senate"
        ? 60
        : undefined;
  // Cloture is quorum-based (3/5 of votes cast, abstains included) — the other
  // thresholds stay seat-based for display.
  const heroRequiredPctOfCast =
    !supermajority && !isJpOverride && filibustered && bill.currentChamber === "senate";
  const heroPassRule =
    !heroRequiredPctOfCast && (countryHasFeature("usUi", resolvedCountryId) || isJpOverride)
      ? supermajority || isJpOverride
        ? "twoThirds"
        : "majority"
      : undefined;

  // Dispatch seating-chart hero: live vote-colored chamber diagram for the
  // chamber currently voting, in the country's seating style (hemicycle /
  // Westminster benches / Dáil horseshoe).
  const legProcess = getLegislativeProcess(resolvedCountryId, preset);
  const chamberSeatCount = (key: string): number =>
    legislature.lowerChamber.key === key
      ? legislature.lowerChamber.seats
      : legislature.upperChamber && legislature.upperChamber.key === key
        ? legislature.upperChamber.seats
        : 0;
  const heroVotes =
    bill.currentChamber === bill.originChamber
      ? { for: bill.votesFor, abstain: bill.votesAbstain, against: bill.votesAgainst }
      : {
          for: bill.otherChamberVotesFor,
          abstain: bill.otherChamberVotesAbstain,
          against: bill.otherChamberVotesAgainst,
        };
  const heroEligible = chamberSeatCount(bill.currentChamber);
  const heroDeadline =
    bill.status === "veto_override"
      ? bill.overrideVotingEndsAt
      : bill.currentChamber === bill.originChamber
        ? isActive || isConcurrent || isJpOverride || isCabinetReview
          ? bill.votingEndsAt
          : null
        : isActiveOther || isConcurrent
          ? bill.otherChamberVotingEndsAt
          : null;
  const heroDeadlineTurn =
    bill.status === "veto_override"
      ? bill.overrideVotingEndsOnTurn
      : bill.currentChamber === bill.originChamber
        ? isActive || isConcurrent || isJpOverride || isCabinetReview
          ? bill.votingEndsOnTurn
          : null
        : isActiveOther || isConcurrent
          ? bill.otherChamberVotingEndsOnTurn
          : null;
  const heroCast = heroVotes.for + heroVotes.abstain + heroVotes.against;
  const showSeatingHero =
    heroEligible > 0 && (isActive || isActiveOther || isConcurrent || isJpOverride || heroCast > 0);

  return (
    <div className="min-h-screen bg-background">
      <main className="mx-auto max-w-7xl min-w-0 px-4 py-6 sm:px-6 sm:py-8 space-y-6">
        {/* Back nav */}
        <Link
          href={backHref}
          replace={Boolean(returnToInbox)}
          className="inline-flex min-h-12 items-center text-body text-muted hover:text-foreground transition-colors"
        >
          {backLabel}
        </Link>

        <BillHero
          bill={bill}
          votes={heroVotes}
          eligible={heroEligible}
          liveDeadline={heroDeadline}
          liveDeadlineTurn={heroDeadlineTurn}
          filibustered={filibustered}
          supermajority={supermajority}
          myVote={
            bill.currentChamber === bill.originChamber ? bill.myVote : bill.myOtherChamberVote
          }
          onAction={(a) => void handleAction(a)}
        />

        <ConfidenceBillControl
          designated={bill.confidenceMatter}
          active={bill.confidenceMatterActive}
          canDesignate={bill.canDesignateConfidence}
          onDesignate={() => void handleAction("designate_confidence")}
        />

        {bill.supplyExpiration && (
          <SupplyExpirationBanner expiration={bill.supplyExpiration} currentBillId={bill.id} />
        )}

        {/* Messages */}
        {message && (
          <div
            role="status"
            className="rounded-lg bg-success/10 border border-success/30 px-4 py-3 text-body text-success"
          >
            {message}
            {returnToInbox && (
              <Link
                replace
                className="flex min-h-12 items-center font-semibold underline"
                href={returnToInbox}
              >
                Back to Inbox
              </Link>
            )}
          </div>
        )}
        {error && (
          <div className="rounded-lg bg-error/10 border border-error/30 px-4 py-3 text-body text-error">
            {error}
          </div>
        )}

        <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_340px] xl:grid-cols-[minmax(0,1fr)_380px]">
          <div className="min-w-0 space-y-6">
            {/* A veto opens a fresh simultaneous ballot in both chambers. Keep
                this in the primary vote position so the completed passage
                tallies never masquerade as the live override vote. */}
            {!isUnicameral && bill.status === "veto_override" && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-5 space-y-4">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div>
                    <h3 className="text-body-lg font-semibold text-amber-300">
                      Congressional veto override
                    </h3>
                    <p className="text-body-sm text-muted mt-1">
                      This is a new vote. A two-thirds supermajority of all seats in{" "}
                      <strong className="text-foreground">both chambers</strong> is required to
                      override the presidential veto.
                    </p>
                  </div>
                  {bill.overrideVotingEndsAt && (
                    <DeadlineCountdown
                      deadline={bill.overrideVotingEndsAt}
                      deadlineTurn={bill.overrideVotingEndsOnTurn}
                    />
                  )}
                </div>

                <div className="space-y-3">
                  <OverrideChamberBar
                    label="House"
                    votesFor={bill.overrideHouseFor ?? 0}
                    total={bill.overrideHouseSeats ?? 0}
                  />
                  <OverrideChamberBar
                    label="Senate"
                    votesFor={bill.overrideSenateFor ?? 0}
                    total={bill.overrideSenateSeats ?? 0}
                  />
                </div>

                {bill.canVetoOverride && (
                  <div className="space-y-2">
                    {bill.myOverrideVote && (
                      <p className="text-body-sm text-muted">
                        Your vote:{" "}
                        <span className="font-medium text-foreground capitalize">
                          {bill.myOverrideVote === "for" ? "Override" : "Sustain veto"}
                        </span>
                        . You may change it.
                      </p>
                    )}
                    {bill.myOverrideWhippedFrom && (
                      <WhippedBadge
                        originalVote={bill.myOverrideWhippedFrom}
                        onRevert={async (v) => {
                          if (v === "unvoted") return;
                          await sendVote({ action: "veto_override_vote", vote: v });
                        }}
                      />
                    )}
                    <div className="flex gap-2">
                      <button
                        aria-pressed={bill.myOverrideVote === "for"}
                        onClick={() => sendVote({ action: "veto_override_vote", vote: "for" })}
                        disabled={voting}
                        className={`min-h-12 flex-1 rounded-lg border py-2 text-body font-medium transition-colors disabled:opacity-50 ${
                          bill.myOverrideVote === "for"
                            ? "border-amber-500/60 bg-amber-500/25 text-amber-300"
                            : "border-amber-500/30 bg-amber-500/10 text-amber-400 hover:bg-amber-500/20"
                        }`}
                      >
                        ↑ Vote to override
                      </button>
                      <button
                        aria-pressed={bill.myOverrideVote === "against"}
                        onClick={() => sendVote({ action: "veto_override_vote", vote: "against" })}
                        disabled={voting}
                        className={`min-h-12 flex-1 rounded-lg border py-2 text-body font-medium transition-colors disabled:opacity-50 ${
                          bill.myOverrideVote === "against"
                            ? "border-card-border/60 bg-card text-foreground"
                            : "border-card-border bg-card/50 text-muted hover:text-foreground hover:bg-card"
                        }`}
                      >
                        ↓ Sustain veto
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Vote module — seating-chart hero + tally bar + cast vote, unified */}
            {bill.status !== "veto_override" &&
              (isCabinetReview ||
                isActive ||
                isConcurrent ||
                isJpOverride ||
                bill.votesFor + bill.votesAgainst + bill.votesAbstain > 0) && (
                <div className="space-y-4 rounded-xl border border-card-border bg-card p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-body-lg font-semibold text-muted">
                      {chamberLabel(bill.currentChamber)} · floor vote
                    </h3>
                    {(isActive || isConcurrent || isJpOverride || isCabinetReview) &&
                      bill.votingEndsAt && (
                        <span className="inline-flex items-center gap-1.5 text-body-sm text-warning">
                          <span className="h-1.5 w-1.5 rounded-full bg-warning" />
                          LIVE ·{" "}
                          <DeadlineCountdown
                            deadline={bill.votingEndsAt}
                            deadlineTurn={bill.votingEndsOnTurn}
                          />
                        </span>
                      )}
                  </div>
                  {filibustered &&
                    bill.filibusterInvocations &&
                    bill.filibusterInvocations.length > 0 && (
                      <div className="rounded-lg border border-error/40 bg-error/10 px-4 py-3">
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="text-body-lg font-bold uppercase tracking-wide text-error">
                            ⚑ Filibustered
                          </span>
                          <span className="text-body-sm text-error/80">
                            {bill.filibusterInvocations.length}× · +
                            {bill.filibusterInvocations.length * 12}h
                          </span>
                        </div>
                        <div className="mt-1 text-body-sm text-muted">
                          by{" "}
                          {bill.filibusterInvocations.map((inv, i) => (
                            <span key={inv.characterId}>
                              {i > 0 && <span className="text-muted">, </span>}
                              <Link
                                href={`/character/${inv.sequentialId ?? inv.characterId}`}
                                className="text-error hover:underline"
                              >
                                {inv.characterName}
                              </Link>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  <div
                    className={`grid min-w-0 grid-cols-1 gap-4 ${showSeatingHero ? "xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] xl:items-center" : ""}`}
                  >
                    {showSeatingHero && (
                      <VoteSeatingChart
                        style={legProcess.seatingStyle}
                        votes={heroVotes}
                        eligible={heroEligible}
                        width={460}
                        requiredPct={heroRequiredPct}
                        requiredPctOfCast={heroRequiredPctOfCast}
                        passRule={heroPassRule}
                      />
                    )}
                    <div className="min-w-0 space-y-4">
                      <DispatchVoteBar votes={heroVotes} eligible={heroEligible} height={10} />
                      <div className="flex justify-center">
                        <VoteLegend votes={heroVotes} eligible={heroEligible} />
                      </div>
                      {bill.myWhippedFrom && (
                        <WhippedBadge
                          originalVote={bill.myWhippedFrom}
                          onRevert={async (v) => {
                            if (v === "unvoted") return;
                            await handleVote(false, v as "for" | "against" | "abstain");
                          }}
                        />
                      )}
                      {bill.canVoteOrigin && (
                        <div className="space-y-2 border-t border-card-border/60 pt-3">
                          <div className="text-center text-body-sm font-medium text-muted">
                            Cast your vote
                          </div>
                          <VoteShiftPreview
                            preview={bill.voteShiftPreview}
                            currentVote={bill.myVote}
                          />
                          <div className="flex gap-2">
                            {(isCabinetReview
                              ? (["for", "against"] as const)
                              : (["for", "against", "abstain"] as const)
                            ).map((v) => (
                              <button
                                key={v}
                                type="button"
                                disabled={voting}
                                onClick={() => handleVote(false, v)}
                                aria-pressed={bill.myVote === v}
                                className={`min-h-12 flex-1 rounded-lg border py-2.5 text-body font-medium capitalize transition-colors disabled:opacity-50 ${
                                  bill.myVote === v
                                    ? v === "for"
                                      ? "border-success/50 bg-success/15 text-success"
                                      : v === "against"
                                        ? "border-error/50 bg-error/15 text-error"
                                        : "border-card-border bg-card-elevated text-foreground"
                                    : "border-card-border bg-card text-muted hover:border-foreground/20 hover:text-foreground"
                                }`}
                              >
                                {v === "for" ? "Aye" : v === "against" ? "No" : "Abstain"}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

            {/* Second chamber vote */}
            {bill.status !== "veto_override" &&
              (isActiveOther ||
                isConcurrent ||
                bill.otherChamberVotesFor +
                  bill.otherChamberVotesAgainst +
                  bill.otherChamberVotesAbstain >
                  0) && (
                <div className="space-y-2">
                  {bill.myOtherChamberWhippedFrom && (
                    <WhippedBadge
                      originalVote={bill.myOtherChamberWhippedFrom}
                      onRevert={async (v) => {
                        if (v === "unvoted") return;
                        await handleVote(true, v as "for" | "against" | "abstain");
                      }}
                    />
                  )}
                  <VoteBar
                    label={`${chamberLabel(otherChamberName)} Vote`}
                    votesFor={bill.otherChamberVotesFor}
                    votesAgainst={bill.otherChamberVotesAgainst}
                    votesAbstain={bill.otherChamberVotesAbstain}
                    deadline={isActiveOther || isConcurrent ? bill.otherChamberVotingEndsAt : null}
                    deadlineTurn={
                      isActiveOther || isConcurrent ? bill.otherChamberVotingEndsOnTurn : null
                    }
                    myVote={bill.myOtherChamberVote}
                    canVote={bill.canVoteOther && !voting}
                    onVote={(v) => handleVote(true, v)}
                    requiredPct={supermajorityPct ?? otherRequiredPct}
                    requiredLabel={supermajorityLabel}
                    shiftPreview={bill.voteShiftPreview}
                  />
                </div>
              )}

            {bill.supplyPlan?.kind === "omnibus" && (
              <OmnibusAmendmentPanel
                billId={bill.id}
                currentChamber={bill.currentChamber}
                status={bill.status}
                plan={bill.supplyPlan}
                statement={bill.supplyStatement}
                budgetProfile={bill.budgetProfile}
                amendmentRevision={bill.amendmentRevision ?? 0}
                chamberApprovedRevision={bill.chamberApprovedRevision}
                pingPongRound={bill.pingPongRound ?? 0}
                amendments={bill.supplyAmendments ?? []}
                canAmend={bill.canAmendOmnibus === true}
                blockedReason={bill.amendOmnibusBlockedReason}
                onAmended={async () => {
                  await fetchBill();
                }}
              />
            )}

            {bill.supplyPlan && (
              <SupplyBillTerms
                plan={bill.supplyPlan}
                outcome={bill.supplyOutcome}
                statement={bill.supplyStatement}
                budgetProfile={bill.budgetProfile}
              />
            )}
            {/* Provisions: what the bill would change, proposed vs current */}
            {(bill.provisions?.length ?? 0) > 0 && (
              <div className="min-w-0 rounded-xl border border-card-border bg-card p-5">
                <BillProvisionsSection
                  provisions={bill.provisions}
                  billCountry={resolvedCountryId}
                />
              </div>
            )}

            {/* Discussions */}
            {id && (
              <BillDiscussionPanel
                apiBase={`/api/congress/bills/${id}`}
                chamberLabel={legislature.name}
              />
            )}

            {/* Vote by Party */}
            {bill.status !== "veto_override" &&
              ((bill.voteByPartyOrigin?.length ?? 0) > 0 ||
                (bill.voteByPartyOther?.length ?? 0) > 0) && (
                <div className="min-w-0 rounded-xl border border-card-border bg-card p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-body-lg font-semibold">Vote by party</h3>
                    {/* Chamber sub-tabs — bicameral only */}
                    {!isUnicameral && (
                      <div className="flex rounded-lg border border-card-border overflow-hidden text-body">
                        <button
                          type="button"
                          onClick={() => setVoteTableChamber("origin")}
                          className={`px-3 py-1.5 font-medium transition-colors ${
                            voteTableChamber === "origin"
                              ? "bg-card-border text-foreground"
                              : "bg-card text-muted hover:text-foreground"
                          }`}
                        >
                          {chamberLabel(bill.originChamber)}
                        </button>
                        <button
                          type="button"
                          onClick={() => setVoteTableChamber("other")}
                          className={`px-3 py-1.5 font-medium transition-colors ${
                            voteTableChamber === "other"
                              ? "bg-card-border text-foreground"
                              : "bg-card text-muted hover:text-foreground"
                          }`}
                        >
                          {chamberLabel(otherChamberName)}
                        </button>
                      </div>
                    )}
                  </div>
                  {voteTableChamber === "origin" && bill.voteByPartyOrigin?.length ? (
                    <VoteTallyTable
                      voteByParty={bill.voteByPartyOrigin}
                      chamberLabel={chamberLabel(bill.originChamber)}
                    />
                  ) : voteTableChamber === "other" && bill.voteByPartyOther?.length ? (
                    <VoteTallyTable
                      voteByParty={bill.voteByPartyOther}
                      chamberLabel={chamberLabel(otherChamberName)}
                    />
                  ) : (
                    <p className="text-body-sm text-muted py-2">
                      No votes recorded for this chamber yet.
                    </p>
                  )}
                </div>
              )}

            {/* Member Vote History — searchable, filterable by party / Aye-No-Abstain */}
            {id &&
              bill.status !== "veto_override" &&
              ((bill.voteByPartyOrigin?.length ?? 0) > 0 ||
                (bill.voteByPartyOther?.length ?? 0) > 0) && (
                <div className="rounded-xl border border-card-border bg-card p-5 space-y-3">
                  <h3 className="text-body-lg font-semibold">Member vote history</h3>
                  <VoteListTable
                    billId={id}
                    chamber={voteTableChamber}
                    showSeats={bill.originChamber !== "senate" || isUnicameral}
                  />
                </div>
              )}

            {/* Presidential action — US only */}
            {!isUnicameral && bill.status === "enrolled" && (
              <div className="rounded-xl border border-purple-500/30 bg-purple-500/5 p-5 space-y-4">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div>
                    <h3 className="text-body-lg font-semibold text-purple-300">
                      Awaiting presidential action
                    </h3>
                    <p className="text-body-sm text-muted mt-1">
                      The President has until the deadline to sign or veto. If no action is taken,
                      the bill becomes law (pocket signature).
                    </p>
                  </div>
                  {(bill.presidentActionDeadlineOnTurn != null || bill.presidentActionDeadline) && (
                    <DeadlineCountdown
                      deadline={bill.presidentActionDeadline}
                      deadlineTurn={bill.presidentActionDeadlineOnTurn}
                      kind="presidentialAction"
                    />
                  )}
                </div>
                {bill.canPresidentialAction && (
                  <div className="flex gap-2">
                    <button
                      onClick={() => handleAction("presidential_action", { decision: "sign" })}
                      className="flex-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 py-2 text-body font-medium text-emerald-400 hover:bg-emerald-500/20 transition-colors"
                    >
                      ✓ Sign into law
                    </button>
                    <button
                      onClick={() => setVetoModalOpen(true)}
                      className="flex-1 rounded-lg border border-red-500/30 bg-red-500/10 py-2 text-body font-medium text-red-400 hover:bg-red-500/20 transition-colors"
                    >
                      ✗ Veto…
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Full text */}
            {bill.fullText && (
              <details className="group rounded-xl border border-card-border bg-card p-5">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2">
                  <h3 className="text-body-lg font-semibold">Full text</h3>
                  <span className="text-body-sm text-muted group-open:hidden">Show</span>
                  <span className="hidden text-body-sm text-muted group-open:inline">Hide</span>
                </summary>
                <pre className="mt-3 whitespace-pre-wrap font-sans text-body leading-relaxed text-muted">
                  {bill.fullText}
                </pre>
              </details>
            )}

            {/* Override failed panel — US only */}
            {!isUnicameral && bill.status === "override_failed" && (
              <div className="rounded-xl border border-error/30 bg-error/5 p-5 space-y-3">
                <h3 className="text-body-lg font-semibold text-foreground">Veto sustained</h3>
                <p className="text-body-sm text-muted">
                  The override attempt failed to reach a 2/3 supermajority of the seats in both
                  chambers. The presidential veto stands.
                </p>
                {bill.overrideHouseSeats != null && (
                  <div className="space-y-3">
                    <OverrideChamberBar
                      label="House"
                      votesFor={bill.overrideHouseFor ?? 0}
                      total={bill.overrideHouseSeats}
                    />
                    <OverrideChamberBar
                      label="Senate"
                      votesFor={bill.overrideSenateFor ?? 0}
                      total={bill.overrideSenateSeats ?? 0}
                    />
                  </div>
                )}
              </div>
            )}

            {/* Veto overridden panel — US only */}
            {!isUnicameral && bill.status === "signed" && bill.presidentAction === "override" && (
              <div className="rounded-xl border border-success/30 bg-success/5 p-5 space-y-3">
                <h3 className="text-body-lg font-semibold text-success">Veto overridden</h3>
                <p className="text-body-sm text-muted">
                  Congress overrode the presidential veto with a 2/3 supermajority of the seats in
                  both chambers. The bill is now law.
                </p>
                {bill.overrideHouseSeats != null && (
                  <div className="space-y-3">
                    <OverrideChamberBar
                      label="House"
                      votesFor={bill.overrideHouseFor ?? 0}
                      total={bill.overrideHouseSeats}
                    />
                    <OverrideChamberBar
                      label="Senate"
                      votesFor={bill.overrideSenateFor ?? 0}
                      total={bill.overrideSenateSeats ?? 0}
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Sidebar: follows the page on wide screens, so the timeline, how it
              becomes law and the whip count stay in view beside a long vote list. */}
          <div className="min-w-0 space-y-4 lg:sticky lg:top-20 lg:max-h-[calc(100svh-6rem)] lg:self-start lg:overflow-y-auto">
            {/* Progress timeline */}
            <TimelineStepper bill={bill} />

            {(bill.coSponsors?.length ?? 0) > 0 && (
              <div className="rounded-xl border border-card-border bg-card p-5 space-y-3">
                <h3 className="text-body-lg font-semibold">
                  Co-sponsors{" "}
                  <span className="text-body font-normal text-muted">
                    {bill.coSponsors?.length}
                  </span>
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  {(bill.coSponsors ?? []).map((cs) => (
                    <Link
                      key={cs.characterId}
                      href={`/character/${cs.sequentialId ?? cs.characterId}`}
                      className="rounded-full border border-card-border bg-background px-2.5 py-1 text-body-sm text-foreground/90 hover:border-primary/50 hover:text-primary transition-colors"
                    >
                      {cs.characterName}
                    </Link>
                  ))}
                </div>
              </div>
            )}

            {/* How it becomes law — country-specific procedure */}
            {legProcess.quirks.length > 0 && (
              <div className="rounded-xl border border-card-border bg-card p-5 space-y-3">
                <h3 className="text-body-lg font-semibold">How it becomes law</h3>
                <div className="space-y-3">
                  {legProcess.quirks.map((q, i) => (
                    <div key={i} className="flex gap-3">
                      <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" />
                      <div>
                        <div className="text-body font-medium text-foreground">{q.title}</div>
                        <div className="text-body-sm leading-relaxed text-muted">{q.body}</div>
                      </div>
                    </div>
                  ))}
                  {legProcess.dissolution && (
                    <div className="flex gap-2 border-t border-card-border/40 pt-3 text-body-sm leading-relaxed text-foreground/80">
                      <span className="font-semibold text-warning">
                        {legProcess.dissolution.actor}:
                      </span>
                      <span>{legProcess.dissolution.body}</span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Whip Count — every seated party, free vote when unwhipped */}
            {bill.whipCounts && bill.whipCounts.length > 0 && (
              <div className="rounded-xl border border-card-border bg-card p-5 space-y-3">
                <h3 className="text-body-lg font-semibold">Whip count</h3>
                <div className="space-y-2">
                  {bill.whipCounts.map((w) => (
                    <div key={w.partyId} className="flex items-center gap-2 text-body">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ background: w.partyColor }}
                      />
                      <span className="flex-1 truncate font-medium text-foreground">
                        {w.partyName}
                      </span>
                      <span
                        className={`text-body-sm font-medium ${w.direction === "for" ? "text-success" : w.direction === "against" ? "text-error" : "text-muted"}`}
                      >
                        {w.direction === "for"
                          ? "Whipping Aye"
                          : w.direction === "against"
                            ? "Whipping No"
                            : "Free vote"}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Public information only: a pledge never binds the vote. */}
            <BillPledgePanel billId={bill.id} />

            {/* Issue party whip — party leadership only */}
            <BillWhipPanel
              billId={bill.id}
              countryId={resolvedCountryId}
              status={bill.status}
              whipPanel={bill.whipPanel}
              onWhipIssued={async () => {
                await fetchBill();
              }}
            />
          </div>
        </div>
      </main>

      <VetoMessageModal
        open={vetoModalOpen}
        billTitle={bill.title}
        endpointUrl={`/api/congress/bills/${id}`}
        basePayload={{ action: "presidential_action", decision: "veto" }}
        onClose={() => setVetoModalOpen(false)}
        onSuccess={() => {
          setVetoModalOpen(false);
          void fetchBill();
        }}
      />
    </div>
  );
}

export default function BillDetailClient({ initialBill }: { initialBill: BillDetail | null }) {
  return (
    <BillPageErrorBoundary>
      <BillDetailContent initialBill={initialBill} />
    </BillPageErrorBoundary>
  );
}
