import type { Db, ObjectId } from "mongodb";
import type { UnionCandidateEndorsement, UnionEndorsement } from "@/lib/db/types/union";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { unionEndorsementsCollection } from "@/lib/db/repositories/unionEndorsements";
import { afterCommit } from "@/lib/db/sessionDb";
import { applyBucketImpactsToVoters } from "@/lib/legislation/enactTaxRate";
import { createSystemNewsPost } from "@/lib/news";
import { logger } from "@/lib/observability/logger";
import {
  betrayalBucketImpacts,
  buildFinalBillVoteMap,
  evaluateEndorsementBetrayal,
  type BillVoteMaps,
} from "@/lib/unions/rules/endorsementBetrayal";

export interface EndorsementBetrayalBill extends BillVoteMaps {
  _id: ObjectId;
  title: string;
}

export interface ProcessUnionBetrayalsResult {
  withdrawnCount: number;
  penalizedLegislatorCount: number;
}

/**
 * Check an enacted bill for union-endorsed legislators who voted against the
 * endorsing union's recorded bill stance. Best-effort and non-throwing so
 * bill enactment can never fail because of betrayal processing.
 */
export async function processUnionEndorsementBetrayals(
  db: Db,
  bill: EndorsementBetrayalBill,
  countryId: string | undefined,
  currentTurn: number
): Promise<ProcessUnionBetrayalsResult> {
  try {
    // Bill stances omit `kind` on write (`endorseBill`), so match anything
    // that is not a candidate endorsement.
    const billStances = await unionEndorsementsCollection<UnionEndorsement>(db)
      .find(
        { billId: bill._id, kind: { $ne: "candidate" } },
        { projection: { unionId: 1, stance: 1 } }
      )
      .toArray();
    if (billStances.length === 0) {
      return { withdrawnCount: 0, penalizedLegislatorCount: 0 };
    }

    const stanceByUnionId = new Map<string, "endorse" | "oppose">();
    const unionIds: ObjectId[] = [];
    for (const row of billStances) {
      if (row.stance !== "endorse" && row.stance !== "oppose") continue;
      const key = row.unionId.toString();
      if (!stanceByUnionId.has(key)) {
        stanceByUnionId.set(key, row.stance);
        unionIds.push(row.unionId);
      }
    }
    if (unionIds.length === 0) {
      return { withdrawnCount: 0, penalizedLegislatorCount: 0 };
    }

    const finalVoteById = buildFinalBillVoteMap(bill);
    if (finalVoteById.size === 0) {
      return { withdrawnCount: 0, penalizedLegislatorCount: 0 };
    }

    const activeEndorsements = await unionEndorsementsCollection<UnionCandidateEndorsement>(db)
      .find({
        kind: "candidate",
        unionId: { $in: unionIds },
        status: { $ne: "withdrawn" },
      })
      .toArray();
    if (activeEndorsements.length === 0) {
      return { withdrawnCount: 0, penalizedLegislatorCount: 0 };
    }

    const candidateIds = [
      ...new Map(activeEndorsements.map((e) => [e.candidateId.toString(), e.candidateId])).values(),
    ];
    const candidateDocs = await electionCandidatesCollection(db)
      .find(
        { _id: { $in: candidateIds } },
        { projection: { _id: 1, characterId: 1, nppId: 1 } }
      )
      .toArray();
    const legislatorIdByCandidateId = new Map<string, string>();
    for (const cand of candidateDocs) {
      const legislatorId = (cand.characterId ?? cand.nppId)?.toString();
      if (legislatorId) {
        legislatorIdByCandidateId.set(cand._id.toString(), legislatorId);
      }
    }

    const now = new Date();
    let withdrawnCount = 0;
    let penalizedLegislatorCount = 0;

    for (const endorsement of activeEndorsements) {
      const stance = stanceByUnionId.get(endorsement.unionId.toString());
      if (!stance) continue;

      const legislatorId = legislatorIdByCandidateId.get(endorsement.candidateId.toString());
      if (!legislatorId) continue;

      const vote = finalVoteById.get(legislatorId);
      const evaluation = evaluateEndorsementBetrayal({
        stance,
        vote,
        membershipStrength: endorsement.membershipStrength,
        endorsementStatus: endorsement.status,
      });
      if (!evaluation.isBetrayal) continue;

      // Guard against concurrent/repeated enactment runs double-withdrawing or double-penalizing.
      const updated = await unionEndorsementsCollection<UnionCandidateEndorsement>(
        db
      ).findOneAndUpdate(
        { _id: endorsement._id, kind: "candidate", status: { $ne: "withdrawn" } },
        {
          $set: {
            status: "withdrawn",
            betrayedAtTurn: currentTurn,
            betrayedBillId: bill._id.toString(),
            betrayedBillTitle: bill.title,
            updatedAt: now,
          },
        },
        { returnDocument: "after" }
      );
      if (!updated) continue;
      withdrawnCount++;

      const impacts = betrayalBucketImpacts(evaluation.legislatorApprovalPenalty, countryId);
      if (Object.keys(impacts).length > 0) {
        await applyBucketImpactsToVoters(db, [legislatorId], impacts);
        penalizedLegislatorCount++;
      }

      const verb =
        evaluation.reason === "voted_against_endorsed_bill" ? "voted against" : "voted for";
      const stancePhrase = stance === "endorse" ? "backed" : "opposed";
      const headline = `${endorsement.unionName} withdrew its endorsement of ${endorsement.candidateName} after they ${verb} "${bill.title}", which the union ${stancePhrase}.`;
      await afterCommit(db, () => createSystemNewsPost(headline, "election")).catch(() => {});
    }

    return { withdrawnCount, penalizedLegislatorCount };
  } catch (err) {
    logger.error("unionBetrayal", "Failed to process union endorsement betrayals", err);
    return { withdrawnCount: 0, penalizedLegislatorCount: 0 };
  }
}
