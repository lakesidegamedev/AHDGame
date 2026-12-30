import type { Db, ObjectId } from "mongodb";
import type { ElectionCandidate, Election } from "@/lib/db/types/election";
import type { ElectionVoteTally } from "@/lib/db/types/voteTally";
import { initElectionVoteTally } from "@/lib/elections/engine/tallyInitialization";
import { initPresidentVoteTally } from "@/lib/elections/presidential/presidentialElectionEngine";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { logger } from "@/lib/observability/logger";

export async function getOrCreateVoteTally(
  db: Db,
  electionId: ObjectId,
  election: Election,
  candidates: ElectionCandidate[],
  displayCandidates: Array<{ id: string }>,
  inPrimary: boolean,
  isEnded: boolean
): Promise<ElectionVoteTally | null> {
  let voteTally = await electionVoteTalliesCollection(db).findOne({ electionId });

  // If the primary has ended but there's no vote tally yet, create one on-the-fly
  // so the vote engine has a document to write to on the next turn.
  if (!inPrimary && !voteTally && !isEnded && displayCandidates.length > 0) {
    try {
      // Pass the de-duped list so the tally is initialized correctly
      const tallyCandidates = candidates.filter((c) =>
        displayCandidates.some((dc) => dc.id === c._id.toString())
      );

      if (election.electionType === "president") {
        await initPresidentVoteTally(electionId, tallyCandidates);
      } else {
        await initElectionVoteTally(electionId, tallyCandidates, election.state as string);
      }

      voteTally = await electionVoteTalliesCollection(db).findOne({ electionId });
    } catch (err) {
      logger.warn("voteTallyService", "Failed to auto-init vote tally", { error: err });
    }
  }

  return voteTally;
}
