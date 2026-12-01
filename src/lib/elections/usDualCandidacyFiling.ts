import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { ObjectId, type Db, type Document } from "mongodb";
import type { ElectionCandidate } from "@/lib/db/types";
import { withSessionDb } from "@/lib/db/sessionDb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { findBlockingActiveCandidacy, prepareCompatibleLegacyCandidacy } from "./activeCandidacy";
import { isPrimaryClosed } from "./electionDeadlineFilters";

export class UsCandidacyAdmissionError extends Error {}

/** Serialize US filing with turn acquisition and recheck the effective election window. */
export async function fileUsDualCandidacy(
  db: Db,
  candidate: Omit<ElectionCandidate, "_id">,
  observedTurn: number
): Promise<{ insertedId: ObjectId }> {
  return withSessionDb(db, async (tx) => {
    const states = gameStateCollection<Document & { _id: string }>(tx);
    const state = await states.findOne({ _id: "current" });
    if (!state || typeof state.currentTurn !== "number") throw new UsCandidacyAdmissionError();
    const fence = await states.updateOne(
      {
        _id: "current",
        currentTurn: state.currentTurn,
        isProcessing: { $ne: true },
        processingTargetTurn: null,
        processingHoldReason: null,
        resetAdmissionId: null,
      },
      { $inc: { candidacyAdmissionRevision: 1 } }
    );
    if (fence.matchedCount !== 1) throw new UsCandidacyAdmissionError();
    const election = await electionsCollection(tx).findOne({ _id: candidate.electionId });
    if (
      !election ||
      (election.countryId ?? COUNTRY_CONFIGS.US.id) !== COUNTRY_CONFIGS.US.id ||
      !["senate", "president"].includes(election.electionType) ||
      !["active", "upcoming"].includes(election.status)
    )
      throw new UsCandidacyAdmissionError();
    const expectedKind =
      election.electionType === "senate" ? "us_senate" : "us_presidential_primary";
    if (candidate.candidacyException !== expectedKind) throw new UsCandidacyAdmissionError();
    const now = state.pausedAt ? new Date(state.pausedAt) : new Date();
    const currentTurn = Math.max(state.currentTurn, observedTurn);
    const ended =
      typeof election.endTurn === "number"
        ? currentTurn >= election.endTurn
        : !!election.endTime && now >= new Date(election.endTime);
    if (ended || isPrimaryClosed(election, currentTurn, now)) throw new UsCandidacyAdmissionError();
    if (election.electionType === "president") {
      const primaryOpen =
        typeof election.primaryEndTurn === "number"
          ? currentTurn < election.primaryEndTurn
          : election.primaryEndTime != null && now < new Date(election.primaryEndTime);
      if (!primaryOpen) throw new UsCandidacyAdmissionError();
      const boundary =
        typeof election.primaryEndTurn === "number"
          ? `turn:${election.primaryEndTurn}`
          : `time:${new Date(election.primaryEndTime ?? 0).toISOString()}`;
      if (election.usPrimaryNomination?.boundary === boundary)
        throw new UsCandidacyAdmissionError();
      const tally = await electionVoteTalliesCollection(tx).findOne(
        { electionId: election._id },
        { projection: { primaryResults: 1 } }
      );
      if (tally?.primaryResults) throw new UsCandidacyAdmissionError();
    }
    const entry = { election, currentTurn, now };
    if (await findBlockingActiveCandidacy(tx, candidate.characterId, election._id, entry))
      throw new UsCandidacyAdmissionError();
    if (!(await prepareCompatibleLegacyCandidacy(tx, candidate.characterId, entry)))
      throw new UsCandidacyAdmissionError();
    const result = await electionCandidatesCollection<Document>(tx).insertOne(candidate);
    return { insertedId: result.insertedId };
  });
}
