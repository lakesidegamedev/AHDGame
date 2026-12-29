// src/lib/turn/runningMateSurrogateActionReset.ts
import type { AnyBulkWriteOperation } from "mongodb";
import type { Db } from "@/lib/mongodb";
import type { Campaign, Election, ElectionCandidate } from "@/lib/db/types";
import { getCalendarDayInTimezone, shouldApplyDailyReset } from "@/lib/time/dailyReset";
import { presidentialRulesetFor } from "@/lib/elections/presidentialRuleset";
import { getElectionsCollection } from "@/lib/db/collections/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";

/**
 * Refill each active presidential ticket's shared running-mate surrogate action
 * pool to the ruleset cap once per Eastern-time calendar day.
 *
 * A per-turn sweep gated by the daily boundary, so a ticket gets
 * `vpSurrogateActionCap` surrogate actions each day rather than every turn.
 * Scoped to presidential campaigns with a resolved running mate; the pool has
 * no meaning otherwise. The cap comes from `presidentialRulesetFor(election)`
 * so a race frozen to an older ruleset keeps its own cap.
 */
export async function resetRunningMateSurrogateActions(
  db: Db
): Promise<{ surrogatePoolsReset: number }> {
  const todayEastern = getCalendarDayInTimezone(new Date());

  const presidentialElections = await (
    await getElectionsCollection(db)
  )
    .find({ electionType: "president", status: "active" })
    .project<Pick<Election, "_id" | "rulesetVersion">>({ _id: 1, rulesetVersion: 1 })
    .toArray();
  if (presidentialElections.length === 0) return { surrogatePoolsReset: 0 };

  const capByElection = new Map<string, number>();
  for (const election of presidentialElections) {
    capByElection.set(
      election._id.toString(),
      presidentialRulesetFor(election).vpSurrogateActionCap
    );
  }
  const electionIds = presidentialElections.map((election) => election._id);

  const ticketsWithMate = await electionCandidatesCollection(db)
    .find({
      electionId: { $in: electionIds },
      status: "active",
      // Only tickets that actually named a running mate. `runningMateId` is an
      // ObjectId when set and simply absent otherwise (never stored as null).
      runningMateId: { $exists: true },
    })
    .project<Pick<ElectionCandidate, "electionId" | "characterId">>({
      electionId: 1,
      characterId: 1,
    })
    .toArray();
  if (ticketsWithMate.length === 0) return { surrogatePoolsReset: 0 };

  const campaigns = await campaignsCollection(db)
    .find({
      status: { $ne: "archived" },
      $or: ticketsWithMate.map((ticket) => ({
        electionId: ticket.electionId,
        candidateId: ticket.characterId,
      })),
    })
    .project<Pick<Campaign, "_id" | "electionId" | "runningMateSurrogateActionsResetDay">>({
      _id: 1,
      electionId: 1,
      runningMateSurrogateActionsResetDay: 1,
    })
    .toArray();

  const bulkOps: AnyBulkWriteOperation<Campaign>[] = [];
  for (const campaign of campaigns) {
    if (!shouldApplyDailyReset(campaign.runningMateSurrogateActionsResetDay)) continue;
    const cap =
      capByElection.get(campaign.electionId.toString()) ??
      presidentialRulesetFor(undefined).vpSurrogateActionCap;
    bulkOps.push({
      updateOne: {
        filter: { _id: campaign._id },
        update: {
          $set: {
            runningMateSurrogateActionsRemaining: cap,
            runningMateSurrogateActionsResetDay: todayEastern,
          },
        },
      },
    });
  }

  if (bulkOps.length > 0) {
    await campaignsCollection(db).bulkWrite(bulkOps, { ordered: false });
  }

  return { surrogatePoolsReset: bulkOps.length };
}
