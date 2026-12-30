import type { AnyBulkWriteOperation, Db, ObjectId } from "mongodb";
import type { Campaign } from "@/lib/db/types/campaign";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";

export type CampaignArchiveReason = NonNullable<Campaign["archivedReason"]>;

/**
 * Minimal candidate identity needed to locate their campaign docs.
 * Player campaigns key `candidateId` by character; NPP campaigns may key by
 * the NPP id instead, so both are matched.
 */
export interface WithdrawnCandidateKeys {
  electionId: ObjectId;
  characterId: ObjectId;
  isNPP?: boolean;
  nppId?: ObjectId | null;
}

/**
 * Archive (never delete) campaigns of withdrawn candidates so they stop
 * appearing on active surfaces. Re-entry reactivates the campaign with funds
 * and levels intact via `ensureCampaignForCandidate` / `createInitialCampaign`.
 *
 * Returns the number of campaigns archived.
 */
export async function archiveCampaignsForCandidates({
  db,
  candidates,
  reason,
  now = new Date(),
}: {
  db: Db;
  candidates: WithdrawnCandidateKeys[];
  reason: CampaignArchiveReason;
  now?: Date;
}): Promise<number> {
  if (candidates.length === 0) return 0;

  // One update per election keeps the filter sargable and avoids cross-race
  // collisions when a batch spans elections (e.g. resign-all).
  const byElection = new Map<string, { electionId: ObjectId; candidateIds: ObjectId[] }>();
  for (const c of candidates) {
    const key = c.electionId.toString();
    let group = byElection.get(key);
    if (!group) {
      group = { electionId: c.electionId, candidateIds: [] };
      byElection.set(key, group);
    }
    group.candidateIds.push(c.characterId);
    if (c.nppId) group.candidateIds.push(c.nppId);
  }

  const electionIds = [...byElection.values()].map((entry) => entry.electionId);
  const allCandidateIds = [...byElection.values()].flatMap((entry) => entry.candidateIds);
  const stillStandingAll =
    electionIds.length > 0 && allCandidateIds.length > 0
      ? await electionCandidatesCollection(db)
          .find({
            electionId: { $in: electionIds },
            status: "active",
            $or: [{ characterId: { $in: allCandidateIds } }, { nppId: { $in: allCandidateIds } }],
          })
          .project<{ electionId: ObjectId; characterId: ObjectId | null; nppId: ObjectId | null }>({
            electionId: 1,
            characterId: 1,
            nppId: 1,
          })
          .toArray()
      : [];
  const standingByElection = new Map<string, Set<string>>();
  for (const row of stillStandingAll) {
    const key = row.electionId.toString();
    const set = standingByElection.get(key) ?? new Set<string>();
    if (row.characterId) set.add(row.characterId.toString());
    if (row.nppId) set.add(row.nppId.toString());
    standingByElection.set(key, set);
  }
  const archiveOps: AnyBulkWriteOperation<Campaign>[] = [];
  for (const { electionId, candidateIds } of byElection.values()) {
    // Never archive someone who is still standing in this race. A candidate can
    // hold a second, valid candidacy in the same election — the party-mismatch
    // sweep withdraws only the stale-party row when the character has already
    // re-entered under their new party. Archiving on the strength of the
    // withdrawn row alone would pull a live campaign out from under a candidate
    // who is still running (and lock them out of their own campaign actions).
    // Callers mark rows withdrawn before calling this, so the read is current.
    const standingIds = standingByElection.get(electionId.toString()) ?? new Set<string>();
    const archivableIds = candidateIds.filter((id) => !standingIds.has(id.toString()));
    if (archivableIds.length === 0) continue;

    archiveOps.push({
      updateMany: {
        filter: {
          electionId,
          candidateId: { $in: archivableIds },
          status: { $ne: "archived" },
        },
        update: {
          $set: {
            status: "archived",
            archivedAt: now,
            archivedReason: reason,
            updatedAt: now,
          },
        },
      },
    });
  }
  if (archiveOps.length === 0) return 0;
  const result = await campaignsCollection(db).bulkWrite(archiveOps, { ordered: false });
  return result.modifiedCount ?? 0;
}
