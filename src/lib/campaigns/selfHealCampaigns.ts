import type { Db } from "mongodb";
import type { Campaign } from "@/lib/db/types/campaign";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import { isCampaignEligibleElection } from "@/lib/campaigns/isCampaignEligible";
import { ensureCampaignForCandidate } from "@/lib/campaigns/createInitialCampaign";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";

/**
 * Standing backstop: guarantee every active player candidate in a
 * Campaign-eligible election has a live (non-archived) campaign.
 *
 * Campaigns are normally created at entry (enter route / admin placement), but
 * a candidate can end up active-without-a-campaign through legacy entry paths,
 * seeded rosters, a re-entry after archival, or an out-of-band data wipe. This
 * sweep — run once per turn from `processCampaignTurn` — repairs all of those
 * within a single turn so the Campaign Manager UI never dead-ends on
 * "Campaign not found".
 *
 * Idempotent via `ensureCampaignForCandidate`: existing active campaigns are a
 * no-op, archived ones for a re-active candidate are reactivated. Scoped to
 * non-NPP (player) candidates, mirroring the enter route's creation rule.
 *
 * Returns the number of candidates created or reactivated.
 */
export async function selfHealMissingCampaigns(db: Db, now: Date = new Date()): Promise<number> {
  const activeCandidates = await electionCandidatesCollection(db)
    .find({ status: "active" })
    .toArray();
  if (activeCandidates.length === 0) return 0;

  const electionIds = [...new Set(activeCandidates.map((c) => c.electionId.toString()))].map(
    (id) => activeCandidates.find((c) => c.electionId.toString() === id)!.electionId
  );
  const elections = await electionsCollection(db)
    .find(
      { _id: { $in: electionIds } },
      { projection: { _id: 1, countryId: 1, electionType: 1, russianPresidentialRound: 1 } }
    )
    .toArray();
  const eligibleElectionIds = new Set(
    elections.filter((e) => isCampaignEligibleElection(e)).map((e) => e._id.toString())
  );

  const eligibleCandidates = activeCandidates.filter(
    (candidate) =>
      !candidate.isNPP &&
      candidate.characterId &&
      eligibleElectionIds.has(candidate.electionId.toString())
  );
  if (eligibleCandidates.length === 0) return 0;
  const existing = await campaignsCollection(db)
    .find(
      {
        $or: eligibleCandidates.map((candidate) => ({
          electionId: candidate.electionId,
          candidateId: candidate.characterId!,
        })),
      },
      { projection: { _id: 1, electionId: 1, candidateId: 1, status: 1 } }
    )
    .toArray();
  const campaignByCandidate = new Map(
    existing.map((campaign) => [`${campaign.electionId}:${campaign.candidateId}`, campaign])
  );

  let healed = 0;
  for (const candidate of eligibleCandidates) {
    const before = campaignByCandidate.get(`${candidate.electionId}:${candidate.characterId}`);
    if (before && before.status !== "archived") continue;

    await ensureCampaignForCandidate({
      db,
      electionId: candidate.electionId,
      candidateId: candidate.characterId!,
      candidateIsNPP: false,
      party: candidate.party,
      now,
    });

    healed++;
  }

  return healed;
}
