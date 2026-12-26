"use client";
import { isUkLeadershipDurationCountry } from "@/lib/countries/uk/rules/leadershipDuration";
import { useTranslations } from "next-intl";

import { formatMoney } from "@/lib/ui/numbers";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencyCodes";
import type { CountryId } from "@/lib/constants/countriesCore";
import { useState } from "react";
import { partyApiUrl } from "@/lib/urls";
import type { ProposalView } from "@/lib/parties/dto/partyView";
import { MergerNppWarning } from "./MergerNppWarning";
import { REQUIRED_YES_FRACTION } from "@/lib/parties/proposalConstants";
import { apiErrorText } from "@/lib/errors/catalog";
import { LocalTime } from "@/components/time/LocalTime";

function VoteBar({
  yes,
  no,
  notVoted,
  yesNeeded,
}: {
  yes: number;
  no: number;
  notVoted: number;
  yesNeeded: number;
}) {
  const total = yes + no + notVoted;
  if (total === 0) return <span className="text-body-sm text-muted">No votes yet</span>;
  const yPct = Math.round((yes / total) * 100);
  const nPct = Math.round((no / total) * 100);
  return (
    <div className="space-y-1">
      <div className="flex h-2 rounded-full overflow-hidden bg-card-border">
        <div className="bg-success" style={{ width: `${yPct}%` }} />
        <div className="bg-error" style={{ width: `${nPct}%` }} />
      </div>
      <div className="flex gap-3 text-body-sm text-muted">
        <span className="text-success">{yes} yes</span>
        <span className="text-error">{no} no</span>
        <span>{notVoted} not voted</span>
      </div>
      <div className="text-body-sm text-muted">
        {`${yesNeeded} yes ${yesNeeded === 1 ? "vote" : "votes"} needed to pass (${Math.round(REQUIRED_YES_FRACTION * 100)}% of ${total} seats).`}{" "}
        Only votes from current committee members and officers count. Seats that have not voted when
        the window closes count as no.
      </div>
    </div>
  );
}

// Includes the axes retired in ticket #1032 so proposals passed before the
// retirement still render their real subject in party history.
const POSITION_SHIFT_AXIS_LABEL: Record<string, string> = {
  economic: "Economic",
  social: "Social",
  foreignPolicy: "Foreign Policy (retired)",
  culture: "Culture (retired)",
};

const REMOVE_ROLE_LABEL: Record<
  "chair" | "viceChair" | "treasurer" | "committeeMember" | "campaigner",
  string
> = {
  chair: "Chair",
  viceChair: "Vice-Chair",
  treasurer: "Treasurer",
  committeeMember: "Committee Member",
  campaigner: "Campaigner",
};

function ProposalTitle({
  proposal,
  countryCode,
  currencyCode,
}: {
  proposal: ProposalView;
  countryCode?: string;
  currencyCode?: string;
}) {
  const tExpel = useTranslations("parties.expulsion");
  const t = useTranslations("parties.leadershipDuration");
  const currency =
    currencyCode ??
    (countryCode ? COUNTRY_CURRENCY_MAP[countryCode.toUpperCase() as CountryId] : "");
  if (proposal.type === "rename" && proposal.rename) {
    return (
      <span>
        Rename to <strong>{proposal.rename.newName}</strong> ({proposal.rename.newAbbreviation})
      </span>
    );
  }
  if (proposal.type === "positionShift" && proposal.positionShift) {
    const { axis, direction } = proposal.positionShift;
    const dir = direction === 1 ? "right" : "left";
    return (
      <span>
        Shift <strong>{POSITION_SHIFT_AXIS_LABEL[axis]}</strong> position {dir}
      </span>
    );
  }
  if (proposal.type === "merge" && proposal.merge) {
    return (
      <span>
        Merge into <strong>{proposal.merge.targetPartyName}</strong>
      </span>
    );
  }
  if (proposal.type === "electionMethod" && proposal.electionMethod) {
    const label =
      proposal.electionMethod.method === "committee"
        ? "Committee-only"
        : proposal.electionMethod.method === "influence"
          ? "Party influence weighted"
          : "All-member";
    return (
      <span>
        Change election method to <strong>{label}</strong>
      </span>
    );
  }
  if (proposal.type === "electionDuration" && proposal.electionDuration) {
    if (
      isUkLeadershipDurationCountry(countryCode) &&
      proposal.electionDuration.leadershipOnly === true
    ) {
      return <span>{t("shortTitle", { turns: proposal.electionDuration.durationTurns })}</span>;
    }
    const weeks = (proposal.electionDuration.durationTurns / 168).toFixed(1).replace(/\.0$/, "");
    return (
      <span>
        Set election duration to{" "}
        <strong>
          {weeks} week{weeks === "1" ? "" : "s"}
        </strong>{" "}
        ({proposal.electionDuration.durationTurns} turns)
      </span>
    );
  }
  if (proposal.type === "removeOfficeHolder" && proposal.removeOfficeHolder) {
    const { role, targetCharacterName } = proposal.removeOfficeHolder;
    return (
      <span>
        Remove <strong>{REMOVE_ROLE_LABEL[role]}</strong> {targetCharacterName}
      </span>
    );
  }
  if (proposal.type === "interimChairAppointment" && proposal.interimChairAppointment) {
    return (
      <span>
        Appoint <strong>{proposal.interimChairAppointment.targetCharacterName}</strong> as interim
        chair
      </span>
    );
  }
  if (proposal.type === "campaignerAppointment" && proposal.campaignerAppointment) {
    return (
      <span>
        Confirm <strong>{proposal.campaignerAppointment.targetCharacterName}</strong> as Campaigner
      </span>
    );
  }
  if (proposal.type === "fundsApprovalPolicy" && proposal.fundsApprovalPolicy) {
    const { scope, policy } = proposal.fundsApprovalPolicy;
    const methods = {
      committee_vote: "formal committee vote",
      leadership: "another leadership member",
      leadership_or_committee: "another leader or committee member",
      leadership_or_vote: "another leader or formal committee vote",
    };
    return (
      <span>
        {policy
          ? `Set ${scope} limit to ${formatMoney(policy.threshold, { symbol: `${currency} ` })} and require ${methods[policy.method]} above it`
          : `Remove ${scope} limit`}
      </span>
    );
  }
  if (proposal.type === "fundsTransactionVote" && proposal.fundsTransactionVote)
    return (
      <span>
        Approve {formatMoney(proposal.fundsTransactionVote.amount, { symbol: `${currency} ` })} for{" "}
        {proposal.fundsTransactionVote.recipientName}
      </span>
    );
  if (proposal.type === "transactionApprovalMode" && proposal.transactionApprovalMode) {
    const label =
      proposal.transactionApprovalMode.mode === "double"
        ? "two-person approval"
        : "single-person approval";
    return (
      <span>
        Switch treasury approval mode to <strong>{label}</strong>
      </span>
    );
  }
  if (proposal.type === "expelMember" && proposal.expelMember) {
    return (
      <span>
        {tExpel("proposalTitleExpel")} <strong>{proposal.expelMember.targetCharacterName}</strong>
      </span>
    );
  }
  if (proposal.type === "unbanMember" && proposal.unbanMember) {
    return (
      <span>
        {tExpel("proposalTitleUnban")} <strong>{proposal.unbanMember.targetCharacterName}</strong>
      </span>
    );
  }
  return <span>Proposal</span>;
}

function MinimumOpenNote({
  earliestPassAt,
  canPassNow,
}: {
  earliestPassAt: string;
  canPassNow: boolean;
}) {
  if (canPassNow) {
    return (
      <div className="text-body-sm text-muted">
        The 24 hour minimum is over. This vote passes as soon as enough members vote yes.
      </div>
    );
  }
  return (
    <div className="text-body-sm text-muted">
      Committee proposals stay open at least 24 hours. This one cannot pass before{" "}
      <LocalTime value={earliestPassAt} options={{ dateStyle: "medium", timeStyle: "short" }} />,
      even if enough members vote yes sooner.
    </div>
  );
}

const STATUS_STYLES: Record<ProposalView["status"], string> = {
  open: "bg-info/15 text-info",
  passed: "bg-success/15 text-success",
  rejected: "bg-error/15 text-error",
  expired: "bg-card text-muted",
};

export function ProposalCard({
  proposal,
  country,
  countryCode,
  currencyCode,
  partyId,
  canVote,
  votingSide,
  onVoted,
}: {
  proposal: ProposalView;
  country: string;
  countryCode?: string;
  currencyCode?: string;
  partyId: string;
  canVote: boolean;
  votingSide: "proposing" | "target" | null;
  onVoted: () => void;
}) {
  const tExpel = useTranslations("parties.expulsion");
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState("");

  const myVote =
    votingSide === "proposing" ? proposal.myProposingVote : (proposal.myTargetVote ?? undefined);

  const handleVote = async (vote: "yes" | "no" | "withdraw") => {
    if (!votingSide) return;
    setLoading(true);
    setMsg("");
    try {
      const url = `${partyApiUrl(country, partyId)}/committee/proposals/${proposal.id}/vote`;
      const res =
        vote === "withdraw"
          ? await fetch(url, { method: "DELETE" })
          : await fetch(url, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ vote }),
            });
      const data = await res.json();
      if (!res.ok) {
        setMsg(
          apiErrorText(data, vote === "withdraw" ? "Failed to withdraw vote" : "Failed to vote")
        );
      } else {
        setMsg("");
        onVoted();
      }
    } catch {
      setMsg("Network error");
    } finally {
      setLoading(false);
    }
  };

  const isOpen = proposal.status === "open";

  return (
    <div className="rounded-lg border border-card-border bg-background p-4 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="text-body font-medium">
          <ProposalTitle
            proposal={proposal}
            countryCode={countryCode}
            currencyCode={currencyCode}
          />
        </div>
        <span
          className={`text-body-sm px-2 py-0.5 rounded-full shrink-0 ${STATUS_STYLES[proposal.status]}`}
        >
          {proposal.status}
        </span>
      </div>

      <div className="text-body-sm text-muted">
        Proposed by {proposal.proposedByName} · Turn {proposal.createdAtTurn}
        {isOpen && ` · expires turn ${proposal.expiresAtTurn}`}
        {!isOpen && proposal.resolvedAtTurn && ` · resolved turn ${proposal.resolvedAtTurn}`}
      </div>

      {proposal.type === "expelMember" && proposal.expelMember?.reason && (
        <div className="text-body-sm text-muted">
          {tExpel("reasonPrefix", { reason: proposal.expelMember.reason })}
        </div>
      )}

      {isOpen && proposal.earliestPassAt && (
        <MinimumOpenNote
          earliestPassAt={proposal.earliestPassAt}
          canPassNow={proposal.canPassNow === true}
        />
      )}

      {isOpen && proposal.type === "merge" && <MergerNppWarning />}

      {/* Vote summaries */}
      <div className="space-y-2">
        <div className="text-body-sm text-muted">
          {proposal.type === "merge" ? "Proposing committee" : "Committee vote"}
        </div>
        <VoteBar {...proposal.proposingVoteSummary} />

        {proposal.type === "merge" && proposal.targetVoteSummary && (
          <div className="pt-1">
            <div className="text-body-sm text-muted mb-1">Target committee</div>
            <VoteBar {...proposal.targetVoteSummary} />
          </div>
        )}
      </div>

      {/* Cast vote */}
      {isOpen && canVote && votingSide && (
        <div className="flex items-center gap-2 pt-1">
          <button
            onClick={() => handleVote("yes")}
            disabled={loading}
            className={`px-3 py-1 rounded text-body-sm font-medium transition-colors ${
              myVote === "yes"
                ? "border border-success/50 bg-success/15 text-success"
                : "bg-card border border-card-border text-muted hover:text-foreground hover:border-success"
            }`}
          >
            Yes
          </button>
          <button
            onClick={() => handleVote("no")}
            disabled={loading}
            className={`px-3 py-1 rounded text-body-sm font-medium transition-colors ${
              myVote === "no"
                ? "border border-error/50 bg-error/15 text-error"
                : "bg-card border border-card-border text-muted hover:text-foreground hover:border-error"
            }`}
          >
            No
          </button>
          {myVote && (
            <>
              <span className="text-body-sm text-muted">Your vote: {myVote}</span>
              <button
                onClick={() => handleVote("withdraw")}
                disabled={loading}
                className="px-3 py-1 rounded text-body-sm font-medium bg-card border border-card-border text-muted hover:text-foreground"
              >
                Withdraw vote
              </button>
            </>
          )}
          {msg && <span className="text-body-sm text-error">{msg}</span>}
        </div>
      )}
    </div>
  );
}
