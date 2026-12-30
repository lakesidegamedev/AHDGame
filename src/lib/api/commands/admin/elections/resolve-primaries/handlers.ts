import { withAdminRoute } from "@/lib/api/withAdminAuth";
import { errorResponse } from "@/lib/api/errors";
/**
 * POST /api/admin/elections/resolve-primaries
 *
 * Scans every active/upcoming election whose primaryEndTime has already
 * passed and eliminates all but the top-scoring candidates per party, keeping
 * the cap returned by `getPrimaryWinnersForElection` (1 for presidential
 * systems and single-winner executive races, 3 for parliamentary legislatures,
 * 7 for one-party states).
 * Also initialises an ElectionVoteTally for elections that don't have one yet.
 *
 * Safe to call multiple times — elections that are already resolved (no party
 * exceeds maxAdvancing candidates) are skipped automatically.
 */

import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { fetchEnrichedCandidates } from "@/lib/elections/engine/candidateEnrichment";
import { initElectionVoteTally } from "@/lib/elections/engine/tallyInitialization";
import { initPresidentVoteTally } from "@/lib/elections/presidential/presidentialElectionEngine";
import {
  calcPrimaryScore,
  calcPresidentPrimaryScore,
  effectivePartyInfluenceForPresidentialPrimary,
  buildPartyChairMaps,
  resolvePartyChairPrimaryRole,
} from "@/lib/primaryScore";
import { getPrimaryWinnersForElection, type CountryId } from "@/lib/constants/countries";
import { resolvePrimariesIfNeeded } from "@/lib/turn/primaryResolution";
import {
  findUsPresidentialPairIds,
  hasUnfinishedUsNominations,
} from "@/lib/countries/us/usPresidentialNomination";
import { recoverUsNominationWindows } from "@/lib/countries/us/usNominationRecovery";
import type { Character } from "@/lib/db/types/character";
import type { ElectionCandidate } from "@/lib/db/types/election";
import { ObjectId } from "mongodb";
import { parseSeatId } from "@/lib/seats/seatId";
import { getGameTime } from "@/lib/time/gameTime";
import { primaryClosedFilter, electionOpenFilter } from "@/lib/elections/electionDeadlineFilters";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import type { Document } from "mongodb";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { logger } from "@/lib/observability/logger";

// POST /api/admin/elections/resolve-primaries — Eliminates primary losers and initializes vote tallies for elections whose primary phase has ended.
// Auth: requireAdmin
// Errors: 403
export const POST = withAdminRoute(async (_auth) => {
  const db = await getDb();
  const now = new Date();
  // Turn-first phase filter; `now` stays wall-clock for audit timestamps.
  const { currentTurn, effectiveNow } = await getGameTime();
  await recoverUsNominationWindows(db, effectiveNow, currentTurn);

  // All elections whose primary window has closed but which are still running
  const pastPrimary = await electionsCollection(db)
    .find({
      status: { $in: ["active", "upcoming"] },
      $and: [
        primaryClosedFilter(currentTurn, effectiveNow),
        electionOpenFilter(currentTurn, effectiveNow),
      ],
    })
    .toArray();

  if (pastPrimary.length === 0) {
    return NextResponse.json({
      success: true,
      message: "No elections are past their primary phase.",
      scanned: 0,
      eliminated: 0,
      talliesCreated: 0,
    });
  }
  const usPresidentialIds = await findUsPresidentialPairIds(db, pastPrimary);
  const delegated = new Set(usPresidentialIds.map((id) => id.toString()));
  if (usPresidentialIds.length) {
    await resolvePrimariesIfNeeded(effectiveNow, currentTurn, { electionIds: usPresidentialIds });
    const unfinished = await hasUnfinishedUsNominations(db, usPresidentialIds);
    if (unfinished)
      return errorResponse(
        409,
        "Presidential nomination is awaiting election certification. Retry after certification."
      );
  }

  // Use composite keys to avoid cross-country sequential ID collisions
  const parties = await politicalPartiesCollection(db)
    .find(
      {},
      {
        projection: {
          sequentialId: 1,
          countryId: 1,
          economicPosition: 1,
          socialPosition: 1,
          chairId: 1,
        },
      }
    )
    .toArray();
  const partyMap = new Map(parties.map((p) => [`${p.countryId ?? "US"}:${p.sequentialId}`, p]));

  // Pre-batch: all active candidates for all elections at once
  const allPastPrimaryIds = pastPrimary.map((e) => e._id as ObjectId);
  const allActiveCandidates = await electionCandidatesCollection(db)
    .find({ electionId: { $in: allPastPrimaryIds }, status: "active" })
    .toArray();
  const candidatesByElection = new Map<string, ElectionCandidate[]>();
  for (const c of allActiveCandidates) {
    const key = (c.electionId as ObjectId).toString();
    const arr = candidatesByElection.get(key) ?? [];
    arr.push(c);
    candidatesByElection.set(key, arr);
  }

  // Pre-batch: which elections already have a vote tally
  const existingTallyElectionIds = new Set(
    (
      await electionVoteTalliesCollection<Document>(db)
        .find({ electionId: { $in: allPastPrimaryIds } }, { projection: { electionId: 1 } })
        .toArray()
    ).map((t) => (t.electionId as ObjectId).toString())
  );

  let totalEliminated = 0;
  let talliesCreated = 0;
  let scanned = 0;

  for (const election of pastPrimary) {
    scanned++;
    if (delegated.has(election._id.toString())) continue;
    const electionId = election._id as ObjectId;

    const candidates = candidatesByElection.get(electionId.toString()) ?? [];

    if (candidates.length === 0) continue;

    // Check if any party has more than one active candidate
    const partyCounts = new Map<string, number>();
    for (const c of candidates) {
      partyCounts.set(c.party, (partyCounts.get(c.party) ?? 0) + 1);
    }
    // Primary-winners cap is driven by the country's `governmentType`
    // (presidential → 1, parliamentary → 3, onePartyState → 7), except
    // single-winner executive races (governor/president) which always cap at 1.
    // Keep the top `maxAdvancing` scored candidates per party, prune the rest.
    const maxAdvancing = getPrimaryWinnersForElection(
      (election.countryId ?? "US") as CountryId,
      election.electionType
    );
    const hasContestedParty = [...partyCounts.values()].some((v) => v > maxAdvancing);

    if (hasContestedParty) {
      const enriched = await fetchEnrichedCandidates(candidates);
      const loserIds: string[] = [];
      const isPresident = election.electionType === "president";

      // Resolve state lean for state-level alignment (skip president).
      let raceStateEconLean: number | null | undefined;
      let raceStateSocialLean: number | null | undefined;
      if (!isPresident && election.seatId) {
        const localRegionId = parseSeatId(election.seatId).localRegionId;
        if (localRegionId) {
          const stateDoc = await statesCollection(db).findOne({
            _id: localRegionId,
            countryId: election.countryId ?? "US",
          });
          if (
            stateDoc &&
            typeof stateDoc.cachedEconomicLean === "number" &&
            typeof stateDoc.cachedSocialLean === "number"
          ) {
            raceStateEconLean = stateDoc.cachedEconomicLean;
            raceStateSocialLean = stateDoc.cachedSocialLean;
          }
        }
      }

      const partyOrgByStateParty = new Map<string, number>();
      let charMap = new Map<string, Character>();
      let partyChairMaps = buildPartyChairMaps(parties, []);
      if (isPresident) {
        const characterIds = candidates.filter((c) => !c.isNPP).map((c) => c.characterId);
        const [chars, statePartyOrgs] = await Promise.all([
          characterIds.length > 0
            ? charactersCollection(db)
                .find({ _id: { $in: characterIds } })
                .toArray()
            : [],
          statePartyOrgCollection(db).find({}).toArray(),
        ]);
        charMap = new Map(chars.map((c) => [c._id.toString(), c]));
        partyChairMaps = buildPartyChairMaps(parties, statePartyOrgs);
        for (const po of statePartyOrgs) {
          partyOrgByStateParty.set(`${po.stateId}_${po.partyId}`, po.organization ?? 0);
        }
      }

      for (const [partyId, count] of partyCounts) {
        if (count <= maxAdvancing) continue;

        const party = partyMap.get(`${election.countryId ?? "US"}:${partyId}`);
        const partyEP = party?.economicPosition ?? 0;
        const partySP = party?.socialPosition ?? 0;

        const scored = candidates
          .filter((c) => c.party === partyId)
          .map((c) => {
            const ec = enriched.find((e) => e.candidateId === c._id.toString());
            if (!ec) return { candidateId: c._id.toString(), score: 0 };
            let score: number;
            if (isPresident) {
              // Party influence is the candidate's own party clout; NPPs have none. National chairs get +25% for primary calcs; state chairs get no national-snapshot boost (geographic only).
              const rawPartyInfluence = c.isNPP
                ? 0
                : (charMap.get(c.characterId.toString())?.partyInfluence ?? 0);
              const role = c.isNPP
                ? null
                : resolvePartyChairPrimaryRole(c.characterId.toString(), partyChairMaps);
              const partyInfluence = effectivePartyInfluenceForPresidentialPrimary(
                rawPartyInfluence,
                role
              );
              const nationalOrPol = c.isNPP
                ? ec.politicalInfluence
                : (charMap.get(c.characterId.toString())?.nationalInfluence ??
                  ec.politicalInfluence);
              score = calcPresidentPrimaryScore(
                ec.charEP,
                ec.charSP,
                partyEP,
                partySP,
                ec.favorability,
                nationalOrPol,
                partyInfluence,
                ec.infamy
              );
            } else {
              score = calcPrimaryScore(
                ec.charEP,
                ec.charSP,
                partyEP,
                partySP,
                ec.favorability,
                ec.politicalInfluence,
                ec.infamy,
                raceStateEconLean,
                raceStateSocialLean
              );
            }
            return { candidateId: c._id.toString(), score };
          })
          .sort((a, b) => b.score - a.score);

        for (const s of scored.slice(maxAdvancing)) loserIds.push(s.candidateId);
      }

      if (loserIds.length > 0) {
        await electionCandidatesCollection<Document>(db).updateMany(
          { _id: { $in: loserIds.map((id) => new ObjectId(id)) } },
          { $set: { status: "withdrawn", withdrawnAt: now } }
        );
        totalEliminated += loserIds.length;

        // Archive (not delete) campaign documents for eliminated primary
        // candidates so they survive until the election resolves. Mirrors the
        // turn-based primaryResolution path.
        const loserCharIds = candidates
          .filter((c) => loserIds.includes(c._id.toString()) && c.characterId && !c.isNPP)
          .map((c) => c.characterId!);
        if (loserCharIds.length > 0) {
          await campaignsCollection<Document>(db).updateMany(
            { electionId, candidateId: { $in: loserCharIds }, status: { $ne: "archived" } },
            {
              $set: {
                status: "archived",
                archivedAt: now,
                archivedReason: "primary_loss",
                updatedAt: now,
              },
            }
          );
        }
      }
    }

    // Ensure vote tally exists
    if (!existingTallyElectionIds.has(electionId.toString())) {
      const generalCandidates = await electionCandidatesCollection(db)
        .find({ electionId, status: "active" })
        .toArray();
      if (election.electionType === "president") {
        await initPresidentVoteTally(electionId, generalCandidates);
      } else {
        await initElectionVoteTally(electionId, generalCandidates, election.state as string);
      }
      talliesCreated++;
    }
  }

  const msg = [
    `Scanned ${scanned} election(s).`,
    totalEliminated > 0
      ? `${totalEliminated} primary loser(s) eliminated.`
      : "No losers to eliminate.",
    talliesCreated > 0 ? `${talliesCreated} vote tally document(s) created.` : "",
  ]
    .filter(Boolean)
    .join(" ");

  logger.info("Admin", `resolve-primaries: ${msg}`);

  return NextResponse.json({
    success: true,
    message: msg,
    scanned,
    eliminated: totalEliminated,
    talliesCreated,
  });
});
