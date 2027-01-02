"use client";

import { SupplyBillTerms } from "@/components/budget/SupplyBillTerms";
import { DistrictCompositionSummary } from "@/components/redistricting/DistrictCompositionSummary";

import { apiErrorText } from "@/lib/errors/catalog";
import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useToast } from "@/contexts/ToastContext";
import { captureProductEvent } from "@/lib/analytics/capture";
import { useAuthMe } from "@/contexts/AuthDataContext";
import { BillPageErrorBoundary } from "@/components/BillPageErrorBoundary";
import { BillTimeline } from "@/components/bills/BillTimeline";
import { BillDiscussionPanel } from "@/components/bills/BillDiscussionPanel";
import { VoteBar } from "@/app/congress/bills/[id]/components/VoteBar";
import { VoteTallyTable } from "@/app/congress/bills/[id]/components/VoteTallyTable";
import { type CountryId, canonicalRegionId } from "@/lib/constants/countriesCore";
import {
  getCountryClientConfig,
  getRegionalBillAssentTitleForState,
} from "@/lib/constants/countryClientConfig";
import { getStateBillStatusDisplayLabel } from "@/lib/legislature/stateBillUiLabels";
import { regionApiSubUrl, regionLegislatureUrl } from "@/lib/urls";
import { BillEffectsSection } from "../../components/BillEffectsSection";
import { BillProvisionsSection } from "@/components/legislature/BillProvisionsSection";
import type { StateBillDetail } from "@/lib/legislature/dto/stateBillDetail";
import { mapStateStatusToBillStatus } from "@/lib/legislature/mapStateBillToBillDisplay";
import { useGameClock } from "@/contexts/useGameClock";
import { isVotingDeadlinePassed } from "@/lib/legislature/billVotingWindow";
import { VetoMessageModal } from "@/app/country/[code]/region/[id]/office/tabs/legislation/VetoMessageModal";
import { VoteSeatingChart } from "@/components/legislature/dispatch/VoteSeatingChart";
import { CardSkeleton } from "@/components/ui/loading-skeletons";
import { Skeleton } from "@/components/ui/Skeleton";
import { GameMonthTime } from "@/components/time/GameMonthTime";
import { GovernorOutreachForm, GovernorOutreachResult } from "./GovernorOutreach";

function StateBillDetailContent() {
  const params = useParams<{ code: string; id: string; billId: string }>();
  const code = typeof params?.code === "string" ? params.code : "";
  const rawRegionParam = typeof params?.id === "string" ? params.id : "";
  const stateId = canonicalRegionId(code.toUpperCase(), rawRegionParam);
  const billId = typeof params?.billId === "string" ? params.billId : "";
  const { showToast } = useToast();
  const { user } = useAuthMe();
  const [bill, setBill] = useState<StateBillDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [voting, setVoting] = useState(false);
  const [vetoModalOpen, setVetoModalOpen] = useState(false);
  const clock = useGameClock();

  const apiBase = regionApiSubUrl(code, stateId, "legislature/bills");
  const backHref = regionLegislatureUrl(code, stateId);

  const fetchBill = useCallback(async () => {
    if (!billId || !code || !stateId) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`${apiBase}/${billId}`, { cache: "no-store" });
      if (!res.ok) {
        setError("Bill not found.");
        return;
      }
      setBill(await res.json());
    } catch {
      setError("Failed to load bill.");
    } finally {
      setLoading(false);
    }
  }, [apiBase, billId, code, stateId]);

  useEffect(() => {
    void fetchBill();
  }, [fetchBill]);

  async function postJson(url: string, body: Record<string, unknown>, okMessage: string) {
    setError("");
    setMessage("");
    setVoting(true);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const d = (await res.json()) as { error?: string; message?: string };
      if (!res.ok) {
        setError(apiErrorText(d, "Action failed"));
        return;
      }
      const msg = d.message ?? okMessage;
      setMessage(msg);
      showToast(msg);
      if (typeof body.vote === "string") {
        void captureProductEvent("bill_voted", { bill_id: billId, vote: body.vote });
      }
      void fetchBill();
    } finally {
      setVoting(false);
    }
  }

  async function handleChamberVote(vote: "for" | "against" | "abstain") {
    await postJson(`${apiBase}/${billId}/vote`, { vote }, "Vote recorded");
  }

  async function handleOverrideVote(vote: "for" | "against") {
    await postJson(`${apiBase}/${billId}/override-vote`, { vote }, "Override vote recorded");
  }

  async function handleGovernorAction(action: "signed" | "vetoed") {
    // Vetoes go through the modal to collect the required public message.
    if (action === "vetoed") {
      setVetoModalOpen(true);
      return;
    }
    await postJson(`${apiBase}/${billId}/governor-action`, { action }, "Bill signed into law");
  }

  // Mirrors the loaded layout: back link, header card (badges + title +
  // summary + sponsor meta), then body cards. Covers params-resolving and
  // data-fetch states alike.
  if (!billId || loading) {
    return (
      <div className="min-h-screen bg-background">
        <div className="mx-auto max-w-4xl px-6 py-8 space-y-6">
          <Skeleton className="h-4 w-40" />
          <CardSkeleton className="space-y-4 shadow-panel p-6">
            <div className="flex items-center gap-2">
              <Skeleton className="h-5 w-20 rounded-full" />
              <Skeleton className="h-3 w-24" />
            </div>
            <Skeleton className="h-9 w-3/4" />
            <div className="space-y-2">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-5/6" />
            </div>
            <div className="pt-1 border-t border-card-border/40">
              <Skeleton className="h-3 w-56 mt-2" />
            </div>
          </CardSkeleton>
          <CardSkeleton className="space-y-3 p-6">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </CardSkeleton>
        </div>
      </div>
    );
  }

  if (error && !bill) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-4 px-6">
        <p className="text-error text-body">{error}</p>
        <Link href={backHref} className="text-body text-primary hover:underline">
          ← Back to legislature
        </Link>
      </div>
    );
  }

  if (!bill) return null;

  const isOriginStage = bill.status === "active";
  const isOverrideStage = bill.status === "veto_override";
  // DB status only transitions on the hourly turn; between the deadline passing and the next
  // turn running, we treat voting as closed to keep the UI consistent with the server-side
  // deadline rejection in /vote.
  const originVotingClosed =
    isOriginStage &&
    isVotingDeadlinePassed(
      bill.votingEndsAt,
      clock.realNow,
      bill.votingEndsOnTurn,
      clock.currentTurn
    );
  const overrideVotingClosed =
    isOverrideStage &&
    isVotingDeadlinePassed(
      bill.overrideVotingEndsAt,
      clock.realNow,
      bill.overrideVotingEndsOnTurn,
      clock.currentTurn
    );
  const canCastOriginVote = isOriginStage && !originVotingClosed;
  const canCastOverrideVote = isOverrideStage && !overrideVotingClosed;
  const votingClosedPendingResolution = originVotingClosed || overrideVotingClosed;
  const hasChamberTally =
    bill.votesFor + bill.votesAgainst + bill.votesAbstain > 0 || isOriginStage || isOverrideStage;
  const timelineStatus = mapStateStatusToBillStatus(bill.status);
  const statusLabel = votingClosedPendingResolution
    ? "Voting Closed"
    : getStateBillStatusDisplayLabel(bill.status, bill.countryId as CountryId, bill.stateId);

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-4xl px-6 py-8 space-y-6">
        <Link
          href={backHref}
          className="text-body text-muted hover:text-foreground transition-colors"
        >
          ← Back to legislature
        </Link>

        <div className="rounded-xl border border-card-border bg-card shadow-panel p-6 space-y-4">
          <div className="flex flex-wrap items-start gap-3">
            <div className="flex-1 min-w-0 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-card-border px-2 py-0.5 text-body-sm font-medium text-muted">
                  {statusLabel}
                </span>
                {bill.adminProposed && (
                  <span className="rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-body-sm font-medium text-warning">
                    Admin proposed
                  </span>
                )}
                {bill.legislationTypeName && (
                  <span className="text-body-sm text-info">{bill.legislationTypeName}</span>
                )}
              </div>
              <h1 className="text-display font-semibold leading-tight tracking-tight">
                {bill.title}
              </h1>
            </div>
          </div>

          <p className="whitespace-pre-wrap break-words text-body text-muted leading-relaxed">
            {bill.summary}
          </p>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-body-sm text-muted pt-1 border-t border-card-border/40">
            <span>
              Sponsored by{" "}
              {bill.sponsorId ? (
                <Link
                  href={`/character/${bill.sponsorSequentialId ?? bill.sponsorId}`}
                  className="font-medium hover:text-primary transition-colors"
                  style={{ color: bill.sponsorPartyColor }}
                >
                  {bill.sponsorName}
                </Link>
              ) : (
                <span className="font-medium" style={{ color: bill.sponsorPartyColor }}>
                  {bill.sponsorName}
                </span>
              )}
              {bill.sponsorParty && (
                <span className="ml-1" style={{ color: bill.sponsorPartyColor }}>
                  ({bill.sponsorParty})
                </span>
              )}
            </span>
            <span>
              Introduced <GameMonthTime value={bill.proposedAt} />
            </span>
          </div>

          {bill.supplyPlan && (
            <SupplyBillTerms
              plan={bill.supplyPlan}
              outcome={bill.supplyOutcome}
              statement={bill.supplyStatement}
            />
          )}
          {bill.redistricting && (
            <section className="space-y-2">
              <DistrictCompositionSummary
                districts={bill.redistricting.proposed}
                before={bill.redistricting.before}
                caps={bill.redistricting.caps}
                title="Congressional district map"
              />
              <details className="rounded-lg border border-card-border bg-card px-4 py-3 text-body-sm">
                <summary className="cursor-pointer font-medium">District changes</summary>
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full text-left">
                    <thead>
                      <tr>
                        <th>District</th>
                        <th>Before</th>
                        <th>Proposed</th>
                      </tr>
                    </thead>
                    <tbody>
                      {bill.redistricting.proposed.map(({ left, right, grey }, i) => {
                        const before = bill.redistricting!.before[i];
                        return (
                          <tr key={i} className="border-t border-card-border">
                            <td>{i + 1}</td>
                            <td>
                              {before.left} left, {before.grey} swing, {before.right} right
                            </td>
                            <td>
                              {left} left, {grey} swing, {right} right
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </details>
              {bill.redistricting.outcome === "map_changed" && (
                <p className="text-body-sm text-muted">
                  The map or census changed while voting was open.
                </p>
              )}
              {bill.redistricting.outcome === "map_illegal" && (
                <p className="text-body-sm text-muted">
                  The proposed map no longer meets the state’s redistricting rules.
                </p>
              )}
            </section>
          )}
          <BillProvisionsSection provisions={bill.provisions} billCountry={bill.countryId}>
            <BillEffectsSection provisions={bill.provisions} countryId={bill.countryId} />
          </BillProvisionsSection>

          {bill.canGovernorAction && (
            <div className="flex flex-wrap gap-2 pt-2 border-t border-card-border/40">
              <button
                type="button"
                disabled={voting}
                onClick={() => handleGovernorAction("signed")}
                className="rounded-lg border border-success/30 bg-success/10 px-3 py-1.5 text-body-sm font-medium text-success hover:bg-success/20"
              >
                Sign into law
              </button>
              <button
                type="button"
                disabled={voting}
                onClick={() => handleGovernorAction("vetoed")}
                className="rounded-lg border border-error/30 bg-error/10 px-3 py-1.5 text-body-sm font-medium text-error hover:bg-error/20"
              >
                Veto…
              </button>
            </div>
          )}

          {bill.vetoMessage && (
            <div className="mt-2 rounded-xl border border-error/40 bg-error/5 p-4">
              <h2 className="text-body-lg text-foreground font-semibold">Veto message</h2>
              <p className="mt-1 text-body italic">&ldquo;{bill.vetoMessage}&rdquo;</p>
              <p className="mt-2 text-body-sm text-muted">
                — {getRegionalBillAssentTitleForState(bill.countryId as CountryId, bill.stateId)}
                &apos;s office
              </p>
            </div>
          )}
        </div>

        {bill.governorOutreach && <GovernorOutreachResult outreach={bill.governorOutreach} />}
        {bill.governorOutreachOptions && !originVotingClosed && (
          <GovernorOutreachForm
            options={bill.governorOutreachOptions}
            busy={voting}
            onSubmit={(nppId, direction) => {
              void postJson(`${apiBase}/${billId}`, { nppId, direction }, "Outreach recorded");
            }}
          />
        )}

        <VetoMessageModal
          open={vetoModalOpen}
          billTitle={bill.title}
          endpointUrl={`${apiBase}/${billId}/governor-action`}
          onClose={() => setVetoModalOpen(false)}
          onSuccess={() => {
            setVetoModalOpen(false);
            void fetchBill();
            showToast("Bill vetoed");
          }}
        />

        {message && (
          <div className="rounded-lg bg-success/10 border border-success/30 px-4 py-3 text-body text-success">
            {message}
          </div>
        )}
        {error && (
          <div className="rounded-lg bg-error/10 border border-error/30 px-4 py-3 text-body text-error">
            {error}
          </div>
        )}

        <div className="grid min-w-0 gap-6 lg:grid-cols-[1fr_340px]">
          <aside className="min-w-0 self-start rounded-xl border border-card-border bg-card p-5 space-y-4 lg:order-2">
            <h2 className="text-body-lg font-semibold text-muted">Progress</h2>
            <BillTimeline
              status={timelineStatus}
              originChamber="state"
              proposedAt={bill.proposedAt}
              votingEndsAt={
                isOriginStage
                  ? (bill.votingEndsAt ?? null)
                  : isOverrideStage
                    ? (bill.overrideVotingEndsAt ?? null)
                    : null
              }
              votingEndsOnTurn={
                isOriginStage
                  ? (bill.votingEndsOnTurn ?? null)
                  : isOverrideStage
                    ? (bill.overrideVotingEndsOnTurn ?? null)
                    : null
              }
              variant="state"
              stateStatus={bill.status}
              stateExecutiveLabel={getRegionalBillAssentTitleForState(
                bill.countryId as CountryId,
                bill.stateId
              )}
            />
          </aside>

          <div className="min-w-0 space-y-6 lg:order-1">
            {hasChamberTally && bill.eligibleSeats > 0 && (
              <div className="rounded-xl border border-card-border bg-card p-5">
                <h2 className="mb-3 text-body-lg font-semibold text-muted">Chamber · floor vote</h2>
                <VoteSeatingChart
                  style="hemicycle"
                  votes={{
                    for: bill.votesFor,
                    abstain: bill.votesAbstain,
                    against: bill.votesAgainst,
                  }}
                  eligible={bill.eligibleSeats}
                  width={460}
                  passRule="majority"
                />
              </div>
            )}

            {hasChamberTally && (
              <VoteBar
                label={isOverrideStage ? "Chamber vote (closed)" : "Chamber vote"}
                votesFor={bill.votesFor}
                votesAgainst={bill.votesAgainst}
                votesAbstain={bill.votesAbstain}
                deadline={isOriginStage && !isOverrideStage ? (bill.votingEndsAt ?? null) : null}
                deadlineTurn={
                  isOriginStage && !isOverrideStage ? (bill.votingEndsOnTurn ?? null) : null
                }
                myVote={bill.myVote}
                canVote={bill.canVote && !voting && canCastOriginVote}
                onVote={canCastOriginVote ? (v) => void handleChamberVote(v) : undefined}
                shiftPreview={bill.voteShiftPreview}
              />
            )}

            {isOverrideStage && (
              <div className="rounded-xl border border-card-border bg-card p-5 space-y-4">
                <h2 className="text-body-lg font-semibold">Veto override</h2>
                <VoteBar
                  label="Override vote (2/3 required)"
                  votesFor={bill.overrideVotesFor}
                  votesAgainst={bill.overrideVotesAgainst}
                  votesAbstain={0}
                  requiredLabel={
                    bill.eligibleSeats > 0
                      ? `${bill.overrideVotesFor} / ${Math.ceil((bill.eligibleSeats * 2) / 3)} needed (2/3)`
                      : undefined
                  }
                  deadline={bill.overrideVotingEndsAt ?? null}
                  deadlineTurn={bill.overrideVotingEndsOnTurn ?? null}
                  myVote={
                    bill.myOverrideVote === "for"
                      ? "for"
                      : bill.myOverrideVote === "against"
                        ? "against"
                        : null
                  }
                  canVote={bill.canVote && !voting && canCastOverrideVote}
                  omitAbstain
                  onVote={
                    canCastOverrideVote
                      ? (v) => {
                          if (v === "for" || v === "against") void handleOverrideVote(v);
                        }
                      : undefined
                  }
                />
              </div>
            )}

            {bill.voteByParty.length > 0 && (
              <div className="rounded-xl border border-card-border bg-card p-5">
                <h2 className="text-body-lg font-semibold mb-3">Vote tally by party</h2>
                <VoteTallyTable voteByParty={bill.voteByParty} chamberLabel="Chamber" />
              </div>
            )}

            {bill.voteByPartyOverride.length > 0 && (
              <div className="rounded-xl border border-card-border bg-card p-5">
                <h2 className="text-body-lg font-semibold mb-3">Override vote tally by party</h2>
                <VoteTallyTable voteByParty={bill.voteByPartyOverride} chamberLabel="Override" />
              </div>
            )}
          </div>
        </div>

        {/* Discussions */}
        <BillDiscussionPanel
          apiBase={`${apiBase}/${billId}`}
          chamberLabel={
            getCountryClientConfig(bill.countryId as CountryId).subNationalChamber?.name ??
            "legislature"
          }
        />
      </div>
    </div>
  );
}

export default function StateBillDetailPage() {
  return (
    <BillPageErrorBoundary>
      <StateBillDetailContent />
    </BillPageErrorBoundary>
  );
}
