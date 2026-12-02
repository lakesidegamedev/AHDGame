import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import { ObjectId, type Db, type Document } from "mongodb";
import type { ElectionCandidate } from "@/lib/db/types";
import { withSessionDb } from "@/lib/db/sessionDb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import {
  canShareUsSenateAndPresidentialPrimary,
  findBlockingActiveCandidacy,
  prepareCompatibleLegacyCandidacy,
} from "@/lib/elections/activeCandidacy";
import { isPrimaryClosed } from "@/lib/elections/electionDeadlineFilters";
import { usCandidacyKind } from "@/lib/countries/us/rules/dualCandidacy";

export class UsCandidacyAdmissionError extends Error {}

/** Serialize US filing with turn acquisition and recheck the effective election window. */
export async function fileUsDualCandidacy(
  db: Db,
  candidate: Omit<ElectionCandidate, "_id">,
  observedTurn: number,
  testHook?: { afterElectionRead: () => Promise<void> }
): Promise<{ insertedId: ObjectId }> {
  return withSessionDb(db, async (tx) => {
    const states = gameStateCollection<Document & { _id: string }>(tx);
    const state = await states.findOne({ _id: "current" });
    if (!state || typeof state.currentTurn !== "number") throw new UsCandidacyAdmissionError();
    const enabled = state.usDualCandidacyEnabled === true;
    const fence = enabled
      ? await states.updateOne(
          {
            _id: "current",
            currentTurn: state.currentTurn,
            isProcessing: { $ne: true },
            processingTargetTurn: null,
            processingHoldReason: null,
            resetAdmissionId: null,
          },
          { $inc: { candidacyAdmissionRevision: 1 } }
        )
      : null;
    if (fence && fence.matchedCount !== 1) throw new UsCandidacyAdmissionError();
    const election = await electionsCollection(tx).findOne({ _id: candidate.electionId });
    if (
      !election ||
      (election.countryId ?? COUNTRY_CONFIGS.US.id) !== COUNTRY_CONFIGS.US.id ||
      !["senate", "president"].includes(election.electionType) ||
      !["active", "upcoming"].includes(election.status)
    )
      throw new UsCandidacyAdmissionError();
    if (testHook) await testHook.afterElectionRead();
    const expectedKind = usCandidacyKind(
      election.countryId ?? COUNTRY_CONFIGS.US.id,
      election.electionType
    );
    if (!expectedKind) throw new UsCandidacyAdmissionError();
    const electionFence = await electionsCollection(tx).updateOne(
      { _id: election._id, status: election.status },
      { $inc: { candidacyRevision: 1 } }
    );
    if (electionFence.matchedCount !== 1) throw new UsCandidacyAdmissionError();
    let otherElectionIds: ObjectId[] = [];
    if (enabled) {
      const others = await electionCandidatesCollection(tx)
        .find(
          {
            characterId: candidate.characterId,
            status: "active",
            electionId: { $ne: election._id },
          },
          { projection: { electionId: 1 } }
        )
        .toArray();
      if (others.length) {
        const ids = [...new Set(others.map((row) => row.electionId.toString()))].map(
          (id) => new ObjectId(id)
        );
        otherElectionIds = ids;
        await electionsCollection(tx).updateMany(
          { _id: { $in: ids } },
          { $inc: { candidacyRevision: 1 } }
        );
      }
    }
    const now = state.pausedAt ? new Date(state.pausedAt) : new Date();
    const currentTurn = Math.max(state.currentTurn, observedTurn);
    const ended =
      typeof election.endTurn === "number"
        ? currentTurn >= election.endTurn
        : !!election.endTime && now >= new Date(election.endTime);
    if (ended || isPrimaryClosed(election, currentTurn, now)) throw new UsCandidacyAdmissionError();
    if (enabled && election.electionType === "president") {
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
    if (
      await findBlockingActiveCandidacy(
        tx,
        candidate.characterId,
        election._id,
        enabled ? entry : undefined
      )
    )
      throw new UsCandidacyAdmissionError();
    if (enabled && !(await prepareCompatibleLegacyCandidacy(tx, candidate.characterId, entry)))
      throw new UsCandidacyAdmissionError();
    if (enabled && otherElectionIds.length) {
      const others = await electionsCollection(tx)
        .find({ _id: { $in: otherElectionIds } })
        .toArray();
      const partner = others.find((other) =>
        canShareUsSenateAndPresidentialPrimary(other, election, entry)
      );
      if (partner) {
        const presidentId = expectedKind === "us_presidential_primary" ? election._id : partner._id;
        await electionsCollection(tx).updateOne(
          { _id: presidentId },
          { $set: { usDualNominationPending: true } }
        );
      }
    }
    const { candidacyException: _ignored, ...plainCandidate } = candidate;
    const result = await electionCandidatesCollection<Document>(tx).insertOne({
      ...plainCandidate,
      ...(enabled ? { candidacyException: expectedKind } : {}),
    });
    return { insertedId: result.insertedId };
  });
}
