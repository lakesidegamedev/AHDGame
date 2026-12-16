import type { Db, Filter } from "mongodb";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { MS_PER_TURN } from "@/lib/constants/turnTime";
import { loadUsPoliticalStateIds } from "@/lib/countries/us/politicalHome";
import { billsCollection } from "@/lib/db/repositories/bills";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import type { Bill } from "@/lib/db/types/legislation";
import type { StateBill } from "@/lib/db/types/stateBill";
import { notifySponsor } from "@/lib/turn/billLifecycle/lifecycleHelpers";
import {
  assessPresidentialRatification,
  type StateRatificationVote,
} from "@/lib/countries/us/elections/presidentialAmendment";

const STATE_RATIFICATION_TURNS = 24;

/** Called inside the same transaction that certifies the congressional votes. */
export async function openPresidentialRatification(
  db: Db,
  bill: Bill,
  filter: Filter<Bill>,
  voteFields: Record<string, unknown>,
  turn: number,
  now: Date
): Promise<boolean> {
  const { politicalIds } = await loadUsPoliticalStateIds(db);
  if (politicalIds.size === 0) throw new Error("Cannot ratify without eligible states");

  const stateIds = [...politicalIds].sort();
  const votingEndsOnTurn = turn + STATE_RATIFICATION_TURNS;
  const result = await billsCollection(db).updateOne(filter, {
    $set: {
      ...voteFields,
      status: "ratifying",
      passedOtherChamberAt: now,
      updatedAt: now,
      "usPresidentialAmendment.ratification": { stateIds, votingEndsOnTurn, votes: {} },
    },
  });
  if (result.modifiedCount === 0) return false;

  await stateBillsCollection<Omit<StateBill, "_id">>(db).insertMany(
    stateIds.map((stateId) => ({
      countryId: COUNTRY_CONFIGS.US.id,
      stateId,
      usPresidentialAmendmentId: bill._id,
      title: `Ratification: ${bill.title}`,
      summary: bill.summary,
      sponsorId: null,
      sponsorName: "Congress",
      status: "active",
      votesFor: 0,
      votesAgainst: 0,
      votesAbstain: 0,
      votes: {},
      proposedAt: now,
      votingStartedAt: now,
      votingEndsAt: new Date(now.getTime() + STATE_RATIFICATION_TURNS * MS_PER_TURN),
      votingEndsOnTurn,
      createdAt: now,
      updatedAt: now,
    }))
  );
  return true;
}

/** Called inside the state bill's resolution transaction. */
export async function recordPresidentialRatificationVote(
  db: Db,
  stateBill: StateBill,
  vote: StateRatificationVote,
  turn: number,
  now: Date
): Promise<void> {
  const votePath = `usPresidentialAmendment.ratification.votes.${stateBill.stateId}`;
  if (!stateBill.usPresidentialAmendmentId) return;
  const proposal = await billsCollection(db).findOneAndUpdate(
    {
      _id: stateBill.usPresidentialAmendmentId,
      countryId: COUNTRY_CONFIGS.US.id,
      status: { $in: ["ratifying", "ratified", "failed"] },
      "usPresidentialAmendment.ratification.stateIds": stateBill.stateId,
      [votePath]: { $exists: false },
    },
    { $set: { [votePath]: vote, updatedAt: now } },
    { returnDocument: "after" }
  );
  const amendment = proposal?.usPresidentialAmendment;
  const ratification = amendment?.ratification;
  if (proposal?.status !== "ratifying" || !amendment || !ratification) return;

  const decision = assessPresidentialRatification(
    new Set(ratification.stateIds),
    ratification.votes
  );
  if (decision.status === "pending") return;
  await billsCollection(db).updateOne(
    { _id: proposal._id, status: "ratifying" },
    {
      $set: {
        status: decision.status,
        "usPresidentialAmendment.ratification.decidedTurn": turn,
        updatedAt: now,
      },
    }
  );
  if (decision.status === "ratified") {
    const proposalId = proposal._id.toString();
    await gameStateCollection(db).updateOne(
      {
        _id: "current",
        $or: [
          { usPresidentialAmendment: { $exists: false } },
          { "usPresidentialAmendment.ratifiedTurn": { $lt: turn } },
          {
            "usPresidentialAmendment.ratifiedTurn": turn,
            "usPresidentialAmendment.proposalId": { $lt: proposalId },
          },
        ],
      },
      {
        $set: {
          usPresidentialAmendment: {
            proposalId,
            method: amendment.method,
            ratifiedTurn: turn,
          },
        },
      }
    );
  }
  await notifySponsor(db, proposal, decision.status);
}
