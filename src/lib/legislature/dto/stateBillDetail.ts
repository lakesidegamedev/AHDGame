import type { VoteByParty } from "@/lib/congress/billVoting";
import type { BillProvisionDisplay } from "@/lib/legislature/dto/stateLegislature";
import type { StateBill } from "@/lib/db/types";
import type { VoteShiftPreview } from "@/lib/legislature/voteShiftPreview";

export interface GovernorOutreachView {
  cost: number;
  availableActions: number;
  candidates: Array<{
    id: string;
    name: string;
    chance: number;
    vote: "for" | "against" | "abstain" | null;
  }>;
}

export interface StateBillDetail {
  id: string;
  stateId: string;
  countryId: string;
  title: string;
  summary: string;
  supplyPlan?: StateBill["supplyPlan"];
  supplyStatement?: StateBill["supplyStatement"];
  supplyOutcome?: StateBill["supplyOutcome"];
  redistricting?: Omit<NonNullable<StateBill["redistricting"]>, "firstDistrictId">;
  adminProposed?: boolean;
  sponsorId?: string | null;
  sponsorSequentialId?: number;
  sponsorName: string;
  sponsorParty?: string;
  sponsorPartyColor?: string;
  status: string;
  votesFor: number;
  votesAgainst: number;
  votesAbstain: number;
  /** Total seats in the state chamber (for the vote-seating hero). 0 if unknown. */
  eligibleSeats: number;
  legislationTypeName: string | null;
  proposedAt: string;
  passedAt?: string;
  enactedAt?: string;
  failedAt?: string;
  votingEndsAt?: string;
  votingEndsOnTurn?: number;
  governorActionDeadline?: string;
  governorActionDeadlineOnTurn?: number;
  overrideVotingEndsAt?: string;
  overrideVotingEndsOnTurn?: number;
  myVote: "for" | "against" | "abstain" | null;
  myOverrideVote: "for" | "against" | null;
  provisions: BillProvisionDisplay[];
  voteByParty: VoteByParty[];
  voteByPartyOverride: VoteByParty[];
  overrideVotesFor: number;
  overrideVotesAgainst: number;
  canVote: boolean;
  /** What the viewer's Aye and Nay would each do to their positions; null for spectators. */
  voteShiftPreview?: VoteShiftPreview | null;
  canGovernorAction: boolean;
  governorOutreachOptions?: GovernorOutreachView;
  governorOutreach?: Pick<
    NonNullable<StateBill["governorOutreach"]>,
    "governorName" | "nppName" | "direction" | "persuaded"
  >;
  /** Public message attached to a veto; only set when status indicates vetoed. */
  vetoMessage?: string;
}
