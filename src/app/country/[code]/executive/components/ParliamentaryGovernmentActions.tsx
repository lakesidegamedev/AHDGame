"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useState } from "react";
import GovernmentVotePanel from "@/components/uk/GovernmentVotePanel";
import AppointPMModal from "@/components/uk/AppointPMModal";
import { Badge } from "@/components/ui/Badge";
import type {
  AppointmentVotePayload,
  NoConfidenceVotePayload,
} from "@/types/parliamentaryGovernment";

interface ParliamentaryGovernmentActionsProps {
  countryCode: string;
  governmentStatus: "pending" | "formed" | null;
  activeAppointmentVotes: AppointmentVotePayload[];
  activeNoConfidenceVote: NoConfidenceVotePayload | null;
  viewerMayAppoint: boolean;
  memberMayNominate?: boolean;
  viewerIsCommonsMp: boolean;
  viewerMayProposeNoConfidence: boolean;
  noConfidenceCooldownTurns: number | null;
  viewerVotes: Record<string, "aye" | "nay">;
  viewerWhippedFrom?: Record<string, string>;
  executiveTitle?: string;
  memberLabel?: string;
  /**
   * Legislature-appointed ceremonial head of state (RU Chairman of the
   * Presidium — headOfStateSelection "legislatureAppointment"). When set and
   * the office is vacant, eligible chairs see a nominate CTA posting to
   * /api/country/[code]/hos/appoint. Vote panels for hos votes arrive through
   * `activeAppointmentVotes` like PM votes (same collection + vote route).
   */
  hosNomination?: {
    title: string;
    viewerMayNominate: boolean;
    vacant: boolean;
  };
  /**
   * Whether the viewer holds a seat in EITHER chamber — head-of-state votes
   * are a joint sitting, so upper-chamber deputies may vote on them (but not
   * on PM votes). Defaults to viewerIsCommonsMp.
   */
  viewerIsJointDeputy?: boolean;
}

/**
 * Client wrapper for interactive parliamentary government formation actions.
 * Handles Appoint PM modal, multiple GovernmentVotePanels, and no-confidence proposal.
 * Used by all parliamentary executive hubs (UK, JP, DE).
 */
export function ParliamentaryGovernmentActions({
  countryCode,
  governmentStatus,
  activeAppointmentVotes,
  activeNoConfidenceVote,
  viewerMayAppoint,
  memberMayNominate = false,
  viewerIsCommonsMp,
  viewerMayProposeNoConfidence,
  noConfidenceCooldownTurns,
  viewerVotes,
  viewerWhippedFrom,
  executiveTitle = "Prime Minister",
  memberLabel = "MP",
  hosNomination,
  viewerIsJointDeputy,
}: ParliamentaryGovernmentActionsProps) {
  const [appointModalOpen, setAppointModalOpen] = useState(false);
  const [hosModalOpen, setHosModalOpen] = useState(false);
  const [noConfirmOpen, setNoConfirmOpen] = useState(false);
  const [proposing, setProposing] = useState(false);
  const [proposeError, setProposeError] = useState<string | null>(null);

  const handleSuccess = () => {
    setAppointModalOpen(false);
    window.location.reload();
  };

  async function handleProposeNoConfidence() {
    setProposing(true);
    setNoConfirmOpen(false);
    setProposeError(null);
    try {
      const res = await fetch(`/api/country/${countryCode}/pm/no-confidence`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setProposeError(apiErrorText(data, "Failed to propose no-confidence motion."));
      } else {
        window.location.reload();
      }
    } catch {
      setProposeError("Network error. Please try again.");
    } finally {
      setProposing(false);
    }
  }

  return (
    <>
      {/* Appoint PM button when government is pending and viewer is eligible,
          or in parallel with an active no-confidence vote on a formed
          government (the server accepts those nominations, so the CTA must
          be visible there too). */}
      {(governmentStatus === "pending" ||
        (governmentStatus === "formed" && activeNoConfidenceVote != null)) &&
        viewerMayAppoint && (
          <div className="flex items-center justify-between rounded-xl border border-primary/20 bg-primary/5 px-4 py-3">
            <div>
              <p className="text-body font-medium text-foreground">
                {governmentStatus === "pending"
                  ? "Government pending formation"
                  : "Confidence vote in progress"}
              </p>
              <p className="text-body-sm text-muted">
                {governmentStatus === "pending" ? (
                  <>
                    {memberMayNominate ? "As a lower-house member" : "As party or coalition chair"},
                    you may nominate a {executiveTitle}.
                  </>
                ) : (
                  <>
                    {memberMayNominate ? "As a lower-house member" : "As party or coalition chair"},
                    you may nominate an alternative {executiveTitle} while the no-confidence vote
                    runs.
                  </>
                )}
              </p>
            </div>
            <button
              onClick={() => setAppointModalOpen(true)}
              className="shrink-0 rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground hover:bg-primary/90 transition-colors"
            >
              Appoint {executiveTitle}
            </button>
          </div>
        )}

      {/* Head-of-state nomination when the ceremonial office is vacant (RU
          Chairman of the Presidium — legislatureAppointment countries). */}
      {hosNomination?.vacant && hosNomination.viewerMayNominate && (
        <div className="flex items-center justify-between rounded-xl border border-primary/20 bg-primary/5 px-4 py-3">
          <div>
            <p className="text-body font-medium text-foreground">
              The office of {hosNomination.title} is vacant
            </p>
            <p className="text-body-sm text-muted">
              As party or coalition chair, you may nominate a {hosNomination.title} for election by
              the legislature.
            </p>
          </div>
          <button
            onClick={() => setHosModalOpen(true)}
            className="shrink-0 rounded-lg bg-primary px-4 py-2 text-body font-semibold text-primary-foreground hover:bg-primary/90 transition-colors"
          >
            Nominate {hosNomination.title}
          </button>
        </div>
      )}

      {/* No-confidence control when government is formed and viewer is an MP.
          Rendered as a quiet single-line row with a gravity badge rather than a
          full warning banner above Executive leadership. */}
      {governmentStatus === "formed" && viewerIsCommonsMp && !activeNoConfidenceVote && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-card-border bg-card px-4 py-2.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-body-sm font-semibold text-foreground">No-confidence motion</p>
              {noConfidenceCooldownTurns && noConfidenceCooldownTurns > 0 ? (
                <Badge color="default" variant="subtle" className="text-body-sm">
                  Cooldown
                </Badge>
              ) : (
                <Badge color="warning" variant="subtle" className="text-body-sm">
                  Major
                </Badge>
              )}
            </div>
            <p className="text-body-sm text-muted">
              {noConfidenceCooldownTurns && noConfidenceCooldownTurns > 0
                ? `${noConfidenceCooldownTurns} turn${noConfidenceCooldownTurns === 1 ? "" : "s"} remaining before another motion may be filed.`
                : `As an elected ${memberLabel} you may challenge the sitting ${executiveTitle}.`}
            </p>
            {proposeError && <p className="mt-1 text-body-sm text-error">{proposeError}</p>}
          </div>
          {noConfidenceCooldownTurns && noConfidenceCooldownTurns > 0 ? (
            <button
              disabled
              title={`No-confidence cooldown: ${noConfidenceCooldownTurns} turn${noConfidenceCooldownTurns === 1 ? "" : "s"} remaining`}
              className="shrink-0 cursor-not-allowed rounded-md border border-card-border bg-card-elevated/40 px-3 py-1.5 text-body-sm font-medium text-muted opacity-70"
            >
              Propose no-confidence
            </button>
          ) : noConfirmOpen ? (
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-body-sm text-warning">Are you sure?</span>
              <button
                onClick={handleProposeNoConfidence}
                disabled={proposing || !viewerMayProposeNoConfidence}
                className="rounded-md border border-warning/50 bg-warning/15 px-3 py-1.5 text-body-sm font-semibold text-warning transition-colors hover:bg-warning/25 disabled:opacity-50"
              >
                {proposing ? "Proposing…" : "Confirm"}
              </button>
              <button
                onClick={() => setNoConfirmOpen(false)}
                className="rounded-md border border-card-border px-3 py-1.5 text-body-sm text-muted transition-colors hover:text-foreground"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              onClick={() => setNoConfirmOpen(true)}
              disabled={!viewerMayProposeNoConfidence}
              className="shrink-0 rounded-md border border-warning/40 bg-warning/10 px-3 py-1.5 text-body-sm font-semibold text-warning transition-colors hover:bg-warning/20 disabled:opacity-50"
            >
              Propose no-confidence
            </button>
          )}
        </div>
      )}

      {/* Active appointment vote panels (multiple). Head-of-state votes are a
          joint sitting — either chamber's deputies may vote. */}
      {activeAppointmentVotes.map((vote) => (
        <GovernmentVotePanel
          headingLevel="h2"
          key={vote._id}
          vote={vote}
          countryCode={countryCode}
          canVote={
            vote.office === "headOfState"
              ? (viewerIsJointDeputy ?? viewerIsCommonsMp)
              : viewerIsCommonsMp
          }
          viewerVote={viewerVotes[vote._id] ?? null}
          myWhippedFrom={viewerWhippedFrom?.[vote._id] ?? null}
          onVoteCast={() => window.location.reload()}
        />
      ))}

      {/* Active no-confidence vote panel (single) */}
      {activeNoConfidenceVote && (
        <GovernmentVotePanel
          headingLevel="h2"
          vote={activeNoConfidenceVote}
          countryCode={countryCode}
          canVote={viewerIsCommonsMp}
          viewerVote={viewerVotes[activeNoConfidenceVote._id] ?? null}
          myWhippedFrom={viewerWhippedFrom?.[activeNoConfidenceVote._id] ?? null}
          onVoteCast={() => window.location.reload()}
        />
      )}

      <AppointPMModal
        countryCode={countryCode}
        open={appointModalOpen}
        onClose={() => setAppointModalOpen(false)}
        onSuccess={handleSuccess}
      />

      {hosNomination && (
        <AppointPMModal
          countryCode={countryCode}
          open={hosModalOpen}
          onClose={() => setHosModalOpen(false)}
          onSuccess={() => {
            setHosModalOpen(false);
            window.location.reload();
          }}
          executiveTitle={hosNomination.title}
          endpointPath="hos/appoint"
        />
      )}
    </>
  );
}
