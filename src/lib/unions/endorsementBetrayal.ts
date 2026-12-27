import type { Db, ObjectId } from "mongodb";
import type { UnionCandidateEndorsement, UnionEndorsement } from "@/lib/db/types/union";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { unionEndorsementsCollection } from "@/lib/db/repositories/unionEndorsements";
import { unionsCollection } from "@/lib/db/repositories/unions";
import { afterCommit } from "@/lib/db/sessionDb";
import { applyBucketImpactsToVoters } from "@/lib/legislation/enactTaxRate";
import { createSystemNewsPost } from "@/lib/news";
import { logger } from "@/lib/observability/logger";
import {
  betrayalBucketImpacts,
  buildFinalBillVoteMap,
  evaluateEndorsementBetrayal,
  type BetrayalReason,
  type BillVoteMaps,
  type UnionBillStance,
} from "@/lib/unions/rules/endorsementBetrayal";

interface BetrayedEndorsement {
  endorsement: UnionCandidateEndorsement;
  stance: UnionBillStance;
  legislatorId: string;
  reason: BetrayalReason;
  legislatorApprovalPenalty: number;
  unionApprovalPenalty: number;
}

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
        isBackfire: { $ne: true },
      })
      .toArray();
    if (activeEndorsements.length === 0) {
      return { withdrawnCount: 0, penalizedLegislatorCount: 0 };
    }

    const candidateIds = [
      ...new Map(activeEndorsements.map((e) => [e.candidateId.toString(), e.candidateId])).values(),
    ];
    const candidateDocs = await electionCandidatesCollection(db)
      .find({ _id: { $in: candidateIds } }, { projection: { _id: 1, characterId: 1, nppId: 1 } })
      .toArray();
    const legislatorIdByCandidateId = new Map<string, string>();
    for (const cand of candidateDocs) {
      const legislatorId = (cand.characterId ?? cand.nppId)?.toString();
      if (legislatorId) {
        legislatorIdByCandidateId.set(cand._id.toString(), legislatorId);
      }
    }

    const betrayed: BetrayedEndorsement[] = [];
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
      if (!evaluation.isBetrayal || !evaluation.reason) continue;

      betrayed.push({
        endorsement,
        stance,
        legislatorId,
        reason: evaluation.reason,
        legislatorApprovalPenalty: evaluation.legislatorApprovalPenalty,
        unionApprovalPenalty: evaluation.unionApprovalPenalty,
      });
    }

    if (betrayed.length === 0) {
      return { withdrawnCount: 0, penalizedLegislatorCount: 0 };
    }

    const now = new Date();
    const betrayedIds = betrayed.map((item) => item.endorsement._id);

    // Batch-withdraw in a single updateMany so turn processing avoids per-row Mongo writes.
    // The `status: { $ne: "withdrawn" }` filter prevents re-withdrawing docs already marked
    // withdrawn. If a concurrent run withdrew all rows between the initial find and this
    // update (`modifiedCount === 0`), skip penalties and news; if only a subset raced in
    // between (`0 < modifiedCount < betrayed.length`), `updateMany` still avoids rewriting
    // already-withdrawn docs, though penalties/news follow the snapshotted `betrayed` list.
    const updateResult = await unionEndorsementsCollection<UnionCandidateEndorsement>(
      db
    ).updateMany(
      { _id: { $in: betrayedIds }, kind: "candidate", status: { $ne: "withdrawn" } },
      {
        $set: {
          status: "withdrawn",
          betrayedAtTurn: currentTurn,
          betrayedBillId: bill._id.toString(),
          betrayedBillTitle: bill.title,
          updatedAt: now,
        },
      }
    );

    if (updateResult.modifiedCount === 0) {
      return { withdrawnCount: 0, penalizedLegislatorCount: 0 };
    }

    const withdrawnCount = updateResult.modifiedCount;
    let penalizedLegislatorCount = 0;

    const unionPenaltyOps = betrayed
      .filter((item) => item.unionApprovalPenalty > 0)
      .map((item) => ({
        updateOne: {
          filter: { _id: item.endorsement.unionId },
          update: {
            $inc: { approval: -item.unionApprovalPenalty },
            $set: { updatedAt: now },
          },
        },
      }));
    if (unionPenaltyOps.length > 0) {
      await unionsCollection(db).bulkWrite(unionPenaltyOps, { ordered: false });
    }

    for (const item of betrayed) {
      const impacts = betrayalBucketImpacts(item.legislatorApprovalPenalty, countryId);
      if (Object.keys(impacts).length > 0) {
        await applyBucketImpactsToVoters(db, [item.legislatorId], impacts);
        penalizedLegislatorCount++;
      }

      const verb = item.reason === "voted_against_endorsed_bill" ? "voted against" : "voted for";
      const stancePhrase = item.stance === "endorse" ? "backed" : "opposed";
      const headline = `${item.endorsement.unionName} withdrew its endorsement of ${item.endorsement.candidateName} after they ${verb} "${bill.title}", which the union ${stancePhrase}.`;
      await afterCommit(db, () => createSystemNewsPost(headline, "election")).catch(() => {});
    }

    return { withdrawnCount, penalizedLegislatorCount };
  } catch (err) {
    logger.error("unionBetrayal", "Failed to process union endorsement betrayals", err);
    return { withdrawnCount: 0, penalizedLegislatorCount: 0 };
  }
}
