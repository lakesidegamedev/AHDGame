/* Slate precedence for the NPP election-entry pass. Default entry re-asserts
 * each NPP's natural race every turn, silently undoing a chair's withdrawals
 * or reassignments. These helpers let a chair's slate win, but only for
 * slate-compliant NPPs (loyalty >= 40 && stubbornness <= 70); others keep
 * autonomous behavior. Gated on a chair-managed slate existing, so worlds
 * without player chairs behave as before. */
import type { AnyBulkWriteOperation, ObjectId } from "mongodb";
import type { NPP, Election, ElectionCandidate } from "@/lib/db/types";
import type { RecruitmentSlate, SlateCandidate } from "@/lib/db/types";
import type { NPPContext } from "./context";
import { isNppSlateCompliant } from "@/lib/slateAssignments";
import { removeWithdrawnCandidateFromTally } from "@/lib/elections/engine/tallyCleaner";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import type { Document } from "mongodb";
import { slateCandidatesCollection } from "@/lib/db/repositories/slateCandidates";
import { recruitmentSlatesCollection } from "@/lib/db/repositories/recruitmentSlates";
import { logger } from "@/lib/observability/logger";

export interface SlateOverrideMaps {
  /** `${partyId}:${electionId}` for every race a chair is actively slating. */
  chairManagedByPartyElection: Set<string>;
  /** nppId → set of electionIds the NPP holds an accepted/filed slate row for. */
  slatedElectionIdsByNpp: Map<string, Set<string>>;
}

const EMPTY_MAPS: SlateOverrideMaps = {
  chairManagedByPartyElection: new Set(),
  slatedElectionIdsByNpp: new Map(),
};

const partyElectionKey = (partyId: string, electionId: string) => `${partyId}:${electionId}`;

/**
 * Build the (party,race) chair-managed set and per-NPP slated-race map from the
 * recruitmentSlates / slateCandidates collections. Short-circuits with zero
 * follow-up queries when no chair slate covers any open primary — the common
 * case (the slate system is entirely player-chair-driven).
 */
export async function buildSlateOverrideMaps(
  ctx: NPPContext,
  openPrimaries: Election[]
): Promise<SlateOverrideMaps> {
  const { db } = ctx;
  const openElectionIds = openPrimaries.map((p) => p._id);
  if (openElectionIds.length === 0) return EMPTY_MAPS;

  const slates = await recruitmentSlatesCollection(db)
    .find({ electionId: { $in: openElectionIds } }, { projection: { electionId: 1, partyId: 1 } })
    .toArray();
  if (slates.length === 0) return EMPTY_MAPS;

  const chairManagedByPartyElection = new Set<string>();
  const slateElectionIds: ObjectId[] = [];
  for (const s of slates) {
    chairManagedByPartyElection.add(partyElectionKey(s.partyId, s.electionId.toString()));
    slateElectionIds.push(s.electionId);
  }

  // An NPP "has the chair's blessing" for a race when they hold a slate row that
  // is accepted (will file this turn) or already filed. invited/considering/
  // declined/withdrawn rows do NOT count — the chair hasn't committed them.
  const rows = await slateCandidatesCollection(db)
    .find(
      {
        electionId: { $in: slateElectionIds },
        candidateType: "npp",
        status: { $in: ["accepted", "filed"] },
      },
      { projection: { electionId: 1, candidateId: 1 } }
    )
    .toArray();

  const slatedElectionIdsByNpp = new Map<string, Set<string>>();
  for (const r of rows) {
    const nppId = r.candidateId.toString();
    const set = slatedElectionIdsByNpp.get(nppId) ?? new Set<string>();
    set.add(r.electionId.toString());
    slatedElectionIdsByNpp.set(nppId, set);
  }

  return { chairManagedByPartyElection, slatedElectionIdsByNpp };
}

/**
 * Should incumbent defense be suppressed for this NPP + seat primary? True when
 * the NPP is slate-compliant, a chair manages that party and race, and the NPP
 * is not on that race's slate. A non-compliant incumbent still defends.
 */
export function slateSuppressesIncumbentDefense(
  npp: NPP,
  primary: Election,
  maps: SlateOverrideMaps
): boolean {
  if (maps.chairManagedByPartyElection.size === 0) return false;
  if (!isNppSlateCompliant(npp)) return false;
  const key = partyElectionKey(npp.party, primary._id.toString());
  if (!maps.chairManagedByPartyElection.has(key)) return false;
  const slated = maps.slatedElectionIdsByNpp.get(npp._id.toString());
  return !slated?.has(primary._id.toString());
}

/**
 * Should this NPP be held out of Phase-2 generic auto-pick? True when a
 * compliant NPP has an accepted chair-slate assignment. They must only enter
 * where the chair slated them.
 */
export function slateSuppressesAutoPick(npp: NPP, maps: SlateOverrideMaps): boolean {
  if (maps.slatedElectionIdsByNpp.size === 0) return false;
  if (!maps.slatedElectionIdsByNpp.has(npp._id.toString())) return false;
  return isNppSlateCompliant(npp);
}

/**
 * Should consolidation leave this NPP's candidacy alone? True when a party
 * chair slated the NPP to this race, or is managing the race for its party.
 * A chair's slate outranks the engine's own withdraw-the-trailer rule.
 */
export function slateProtectsCandidacy(
  nppId: string,
  partyId: string,
  electionId: string,
  maps: SlateOverrideMaps
): boolean {
  if (maps.slatedElectionIdsByNpp.get(nppId)?.has(electionId)) return true;
  return maps.chairManagedByPartyElection.has(partyElectionKey(partyId, electionId));
}

/**
 * Free a compliant NPP's live candidacy in a race the chair moved them away
 * from, so their new slate assignment can file. The chair's move only rewrites
 * slate rows, not standing candidacies, so without this the NPP stays blocked
 * by the one-active-candidacy rule. Only fires for a compliant NPP that holds
 * an accepted/filed slate row and has an active candidacy in a different
 * chair-managed (party,race) they are not slated to. Mirrors the
 * slate-withdraw cleanup.
 *
 * Returns the number of candidacies withdrawn.
 */
export async function reconcileSlateMoves(
  ctx: NPPContext,
  maps: SlateOverrideMaps,
  nppById: Map<string, NPP>
): Promise<number> {
  const { db, now } = ctx;
  if (maps.slatedElectionIdsByNpp.size === 0) return 0;

  // Only compliant NPPs who actually hold a slate row can have a conflict.
  const compliantNppIds: ObjectId[] = [];
  for (const nppId of maps.slatedElectionIdsByNpp.keys()) {
    const npp = nppById.get(nppId);
    if (npp && isNppSlateCompliant(npp)) compliantNppIds.push(npp._id);
  }
  if (compliantNppIds.length === 0) return 0;

  const activeCandidacies = await electionCandidatesCollection(db)
    .find({ nppId: { $in: compliantNppIds }, status: "active" })
    .toArray();

  const toWithdraw: { cand: ElectionCandidate; npp: NPP }[] = [];
  for (const cand of activeCandidacies) {
    const npp = cand.nppId ? nppById.get(cand.nppId.toString()) : undefined;
    if (!npp) continue;
    const electionId = cand.electionId.toString();
    const slated = maps.slatedElectionIdsByNpp.get(npp._id.toString());
    // Keep the candidacy if this IS a race the chair slated them to.
    if (slated?.has(electionId)) continue;
    // Only touch races the chair is actively managing for this NPP's party —
    // never a race the chair never engaged with (preserves NPP autonomy there).
    if (!maps.chairManagedByPartyElection.has(partyElectionKey(npp.party, electionId))) continue;
    toWithdraw.push({ cand, npp });
  }

  if (toWithdraw.length === 0) return 0;

  await electionCandidatesCollection(db).bulkWrite(
    toWithdraw.map(({ cand }) => ({
      updateOne: {
        filter: { _id: cand._id },
        update: { $set: { status: "withdrawn" as const, withdrawnAt: now } },
      },
    }))
  );

  for (const { cand } of toWithdraw) {
    await removeWithdrawnCandidateFromTally(db, cand.electionId, cand._id.toString());
  }

  const campaignOps: AnyBulkWriteOperation<Document>[] = toWithdraw.map(({ cand }) => ({
    updateOne: {
      filter: {
        electionId: cand.electionId,
        candidateId: cand.characterId,
        status: { $ne: "archived" },
      },
      update: {
        $set: {
          status: "archived",
          archivedAt: now,
          archivedReason: "withdrawn",
          updatedAt: now,
        },
      },
    },
  }));
  await campaignsCollection<Document>(db).bulkWrite(campaignOps);

  for (const { cand, npp } of toWithdraw) {
    ctx.nppCandidacies.delete(npp._id.toString());
    logger.info(
      "Turn",
      `Slate move: withdrew ${npp.name} from ${cand.electionId.toString()} (chair moved to a slated race)`
    );
  }

  return toWithdraw.length;
}
