import { withSessionDb, afterCommit, unboundDb } from "@/lib/db/sessionDb";
import { captureBillStatusChanged } from "@/lib/analytics/billStatusAnalytics";
import { noConfidenceTargetStillInOffice } from "@/lib/government/rules/noConfidenceTarget";
/**
 * Prime ministers, government formation and no-confidence votes in parliamentary
 * countries (UK, Japan, Germany and others). Seats are tallied by party
 * (tallySeatsByParty), the PM is seated by appointPrimeMinister after an
 * appointment vote (resolveParliamentaryAppointmentVote), and a no-confidence
 * motion carries only when votes For reach the chamber's majority threshold
 * (noConfidenceMotionCarries), which vacates the PM (unformGovernmentAndVacatePM).
 */
/**
 * Shared Parliamentary Government Logic
 *
 * Country-parameterized functions for seat tallying, government formation,
 * vote processing, NPP auto-aye, and PM appointment. Used by every
 * parliamentary country (UK, JP, DE, …).
 *
 * All config values (chamber key, majority threshold, total seats) are derived
 * from CountryConfig — no hardcoded country-specific values.
 *
 * UK-specific files (ukGovernmentFormation.ts, ukGovernment.ts) delegate to
 * these functions with countryId: "UK".
 */

import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { PoliticalParty, CareerEvent, OfficeType, BillStatus } from "@/lib/db/types";

import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import {
  getGovernmentFormationsCollection,
  getPMAppointmentVotesCollection,
  getNoConfidenceVotesCollection,
} from "@/lib/db/collections/governmentFormation";
import {
  type CountryId,
  COUNTRY_CONFIGS,
  getCountryConfig,
  getExecutiveOfficeKey,
  getHeadOfGovernmentOfficeKey,
  isParliamentarySystem,
} from "@/lib/constants/countries";
import {
  getFormationChamberSeats,
  lowerChamberMajorityThreshold,
} from "@/lib/legislature/lowerChamberSeats";
import { computeParliamentaryGovernmentTally } from "@/lib/congress/governmentVoteBreakdown";
import { PM_VACANCY_DEADLINE_TURNS } from "@/lib/constants/turnTime";
import { PM_VOTE_DURATION_HOURS } from "@/lib/constants/governmentFormation";
import { sendCountryGameEvent, DISCORD_COLORS } from "@/lib/discordWebhooks";
import { clearCabinetOnTransition } from "@/lib/cabinetTransition";
import { getGameState } from "@/lib/gameState";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import { recordCountryEvent } from "@/lib/turn/history/recordCountryEvent";
import { installNewLeader, renewLeaderMandate } from "@/lib/turn/rulingPartyConfidence";
import { canFormGovernment, canCollapseGovernment } from "@/lib/turn/onePartyConstraints";
import { getCountryState, updateCountryState } from "@/lib/countryState";
import { logger } from "../observability/logger";
import { resolveGoverningPartyIdsFromDocuments } from "@/lib/government/governingPartyIds";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { hasRequiredPrimeMinisterSeat } from "@/lib/countries/uk/pmSeatEligibility";
import { isSingleplayer } from "@/lib/singleplayer";
import {
  classifyFormationSeats,
  minoritySeatThreshold,
} from "@/lib/government/rules/appointmentEligibility";
import {
  loadRuntimeCountryOffices,
  type RuntimeCountryOffices,
} from "@/lib/countries/runtimeOffices";
import { captureOfficeTransition } from "@/lib/analytics/officeTransitionAnalytics";
import { resetConfidenceGauge } from "@/lib/countries/uk/confidence/resetConfidenceGauge";
import { getElectedOfficialsCollection } from "@/lib/db/collections/electedOfficials";
import { getCharactersCollection } from "@/lib/db/collections/characters";
import { getNppsCollection } from "@/lib/db/collections/npps";
import { getPoliticalPartiesCollection } from "@/lib/db/collections/politicalParties";
import { openCaretaker } from "@/lib/elections/rules/caretaker";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { billsCollection } from "@/lib/db/repositories/bills";
import type { Document } from "mongodb";
import { coalitionsCollection } from "@/lib/db/repositories/coalitions";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { ukCabinetCooldownsCollection } from "@/lib/db/repositories/ukCabinetCooldowns";
import { billWhipsCollection } from "@/lib/db/repositories/billWhips";
import { restoreParliamentarySeats } from "@/lib/parliament/restoreParliamentarySeats";
import { selectNppOppositionLeader } from "@/lib/parliament/rules/nppOpposition";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { getLowerChamberOfficeType } from "@/lib/legislature/chamberOfficeType";

export { resolveGoverningPartyIdsFromDocuments };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Whether a PM-appointment / no-confidence vote's window has closed. Prefers
 * the turn-based `closesOnTurn` (drift-immune, freezes on pause); falls back to
 * the legacy `closesAt` Date for docs not yet backfilled. The Date fallback is
 * retained as a permanent safety net for legacy/un-backfilled docs.
 */
export function isVoteClosed(
  vote: { closesOnTurn?: number | null; closesAt?: Date | null },
  currentTurn: number,
  effectiveNow: Date
): boolean {
  if (typeof vote.closesOnTurn === "number") return currentTurn >= vote.closesOnTurn;
  return !!vote.closesAt && effectiveNow.getTime() >= vote.closesAt.getTime();
}

/**
 * Sum seats held by each party from electedOfficials, scoped to the lower
 * chamber of the given country.
 */
export async function tallySeatsByParty(
  db: Db,
  countryId: CountryId,
  preset?: string
): Promise<Record<string, number>> {
  const activePreset = preset ?? (await getGameStatePreset(db));
  const { lowerOfficeType } = await loadRuntimeCountryOffices(db, countryId, activePreset);

  const officials = await (
    await getElectedOfficialsCollection(db)
  )
    // Seat tallies only need the party key and seat count; the full official
    // document is what made /world's per-country scans expensive.
    .find({ officeType: lowerOfficeType, countryId }, { projection: { party: 1, seatsHeld: 1 } })
    .toArray();

  const seats: Record<string, number> = {};
  for (const official of officials) {
    if (!official.party) continue;
    seats[official.party] = (seats[official.party] ?? 0) + (official.seatsHeld ?? 1);
  }
  return seats;
}

/**
 * `tallySeatsByParty` for several countries with one read of `electedOfficials`
 * instead of one read per country.
 */
export async function tallySeatsByPartyForCountries(
  db: Db,
  countryIds: CountryId[],
  preset?: string
): Promise<Record<string, Record<string, number>>> {
  const activePreset = preset ?? (await getGameStatePreset(db));
  const result: Record<string, Record<string, number>> = {};
  if (countryIds.length === 0) return result;
  const layouts = await Promise.all(
    countryIds.map(
      async (countryId) =>
        [
          countryId,
          (await loadRuntimeCountryOffices(db, countryId, activePreset)).lowerOfficeType,
        ] as const
    )
  );
  const lowerOfficeByCountry = new Map<string, string>(layouts);
  for (const countryId of countryIds) result[countryId] = {};

  const officials = await (
    await getElectedOfficialsCollection(db)
  )
    .find(
      {
        $or: layouts.map(([countryId, officeType]) => ({ officeType, countryId })),
      },
      { projection: { party: 1, seatsHeld: 1, countryId: 1, officeType: 1 } }
    )
    .toArray();

  for (const official of officials) {
    if (!official.party || !official.countryId) continue;
    // The $or pairs office and country loosely; keep only the exact pair.
    if (lowerOfficeByCountry.get(official.countryId) !== official.officeType) continue;
    const seats = result[official.countryId];
    seats[official.party] = (seats[official.party] ?? 0) + (official.seatsHeld ?? 1);
  }
  return result;
}

/**
 * Return the party key (sequentialId string) with the most seats,
 * or null when the map is empty.
 */
export function getLargestParty(seatsByParty: Record<string, number>): string | null {
  const entries = Object.entries(seatsByParty);
  if (entries.length === 0) return null;
  return entries.reduce((best, cur) => (cur[1] > best[1] ? cur : best))[0];
}

/**
 * Pick the Leader of the Opposition for a parliamentary country.
 *
 * Considers both single parties and opposition coalitions, selecting whichever
 * non-governing entity has the largest seat total and a resolvable chair.
 * Coalition seats are summed from the provided `seatsByParty` map (typically
 * derived from `electedOfficials` or a canonical `governmentFormations` doc).
 *
 * Returns null when no opposition entity has both seats and a chair.
 */
export async function resolveOppositionLeader(
  db: Db,
  countryId: CountryId,
  seatsByParty: Record<string, number>,
  govPartyIds: Set<string>,
  partyBySeq: Map<string, PoliticalParty>
): Promise<{ chairId: ObjectId | null; nppId?: ObjectId; partyDoc: PoliticalParty | null } | null> {
  let bestSeats = 0;
  let bestChairId: ObjectId | null = null;
  let bestPartyDoc: PoliticalParty | null = null;

  // Which parties are excluded from opposition consideration. When a government
  // has formed, that's the governing party plus any coalition partners. When no
  // government has formed yet (govPartyIds empty — e.g. a pending formation with
  // no coalition), the plurality winner is the presumptive majority that the UI
  // header surfaces as the "Majority Party", so the Opposition Leader is the
  // chair of the largest *other* party. Without this, the plurality winner's own
  // chair would be wrongly returned as the Opposition Leader.
  const pluralityPartyId = getLargestParty(seatsByParty);
  const excludedPartyIds =
    govPartyIds.size > 0 ? govPartyIds : new Set(pluralityPartyId ? [pluralityPartyId] : []);

  // Single opposition parties. Pick the seated chair when filled, otherwise
  // fall back to the vice-chair (acting as chair) per the 2026-05-22 rule.
  for (const [seqKey, seats] of Object.entries(seatsByParty)) {
    if (excludedPartyIds.has(seqKey)) continue;
    const doc = partyBySeq.get(seqKey);
    if (!doc) continue;
    const actingChair = doc.chairId ?? doc.viceChairId ?? null;
    if (!actingChair) continue;
    if (seats > bestSeats) {
      bestSeats = seats;
      bestChairId = actingChair;
      bestPartyDoc = doc;
    }
  }

  // Opposition coalitions (by combined seat total)
  const coalitions = await coalitionsCollection(db).find({ countryId }).toArray();

  for (const coalition of coalitions) {
    const memberIds = coalition.members.map((m) => m.partySequentialId.toString());
    if (memberIds.some((id) => excludedPartyIds.has(id))) continue;

    const coalitionSeats = memberIds.reduce((sum, id) => sum + (seatsByParty[id] ?? 0), 0);
    if (coalitionSeats > bestSeats && coalition.chairCharacterId) {
      bestSeats = coalitionSeats;
      bestChairId = coalition.chairCharacterId;
      const largestMember = memberIds
        .map((id) => ({ id, seats: seatsByParty[id] ?? 0 }))
        .sort((a, b) => b.seats - a.seats)[0];
      bestPartyDoc = largestMember ? (partyBySeq.get(largestMember.id) ?? null) : null;
    }
  }

  if (countryHasFeature("nppOppositionLeader", countryId)) {
    const members = await (
      await getElectedOfficialsCollection(db)
    )
      .find(
        { countryId, officeType: getLowerChamberOfficeType(countryId), isNPP: true },
        { projection: { nppId: 1, party: 1, seatsHeld: 1 } }
      )
      .toArray();
    const candidates = members.filter(
      (member) =>
        member.nppId &&
        member.party &&
        !excludedPartyIds.has(member.party) &&
        partyBySeq.has(member.party) &&
        !partyBySeq.get(member.party)?.chairId &&
        !partyBySeq.get(member.party)?.viceChairId
    );
    const live = candidates.length
      ? await (
          await getNppsCollection(db)
        )
          .find(
            { _id: { $in: candidates.map((member) => member.nppId!) }, countryId, retiredAt: null },
            { projection: { _id: 1 } }
          )
          .toArray()
      : [];
    const leader = selectNppOppositionLeader({
      members: candidates.map((member) => ({
        nppId: member.nppId!.toString(),
        party: member.party!,
        seats: member.seatsHeld ?? 1,
      })),
      seatsByParty,
      eligiblePartyIds: new Set(candidates.map((member) => member.party!)),
      liveNppIds: new Set(live.map((npp) => npp._id.toString())),
      competingLeaderSeats: bestSeats,
    });
    if (leader) {
      return {
        chairId: null,
        nppId: new ObjectId(leader.nppId),
        partyDoc: partyBySeq.get(leader.party)!,
      };
    }
  }
  if (!bestChairId) return null;
  return { chairId: bestChairId, partyDoc: bestPartyDoc };
}

// ---------------------------------------------------------------------------
// Per-turn seat update
// ---------------------------------------------------------------------------

/*
 * Ensure a `governmentFormations` document exists for a parliamentary country.
 *
 * When the admin seed step was skipped or the document was wiped, no `pending`
 * status exists, so the executive hub cannot gate and no chair can nominate a
 * head of government. This self-heals by creating a fresh `pending` document
 * from country config plus a live seat tally. No-op if a document already
 * exists; never clobbers a formed or pending government.
 *
 * Returns the created document, or null when one already existed.
 */
export async function ensureParliamentaryGovernmentFormation(
  db: Db,
  countryId: CountryId,
  preset?: string
): Promise<GovernmentFormation | null> {
  const govCol = getGovernmentFormationsCollection(db);
  const existing = await govCol.findOne({ _id: countryId });
  if (existing) return null;

  const seatsByParty = await tallySeatsByParty(db, countryId, preset);
  const totalSeats = await getFormationChamberSeats(db, countryId, seatsByParty, preset);
  const now = new Date();

  const doc: GovernmentFormation = {
    _id: countryId,
    countryId,
    cycle: 1,
    status: "pending",
    formationType: null,
    lostMajority: false,
    pmCharacterId: null,
    pmName: null,
    governingPartyId: getLargestParty(seatsByParty),
    coalitionId: null,
    coalitionPartyIds: null,
    totalSeatsSupporting: 0,
    majorityThreshold: lowerChamberMajorityThreshold(totalSeats),
    seatsByParty,
    totalSeats,
    activeVoteId: null,
    formedAt: null,
    formedTurn: null,
    collapsedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  // Upsert (rather than insert) so a concurrent seed loses the race cleanly
  // instead of throwing on a duplicate _id.
  await govCol.updateOne({ _id: countryId }, { $set: doc }, { upsert: true });
  return doc;
}

/**
 * Recalculate current lower chamber seat distribution and persist it to the
 * governmentFormations document for the given country.
 *
 * For coalition governments the supporting-seat total is derived from the
 * live coalition membership. Sets lostMajority when a formed majority/coalition
 * drops below the country's coalition threshold.
 */
export async function updateParliamentaryGovernmentSeats(
  db: Db,
  countryId: CountryId,
  preset?: string
): Promise<void> {
  return withSessionDb(db, (tx) =>
    updateParliamentaryGovernmentSeatsInTransaction(tx, countryId, preset)
  );
}

async function updateParliamentaryGovernmentSeatsInTransaction(
  db: Db,
  countryId: CountryId,
  preset?: string
): Promise<void> {
  const govCol = getGovernmentFormationsCollection(db);

  const existing = await govCol.findOne({ _id: countryId });
  if (!existing) {
    // No document yet — self-heal by seeding a fresh pending formation from
    // config so the appointment flow becomes available. The seeded doc already
    // carries the live seat snapshot, so there is no same-turn delta to apply.
    await ensureParliamentaryGovernmentFormation(db, countryId, preset);
    return;
  }

  const seatsByParty = await tallySeatsByParty(db, countryId, preset);
  const totalSeats = await getFormationChamberSeats(db, countryId, seatsByParty, preset);
  const majorityThreshold = lowerChamberMajorityThreshold(totalSeats);
  const now = new Date();

  if (
    existing.status === "formed" &&
    (existing.pmCharacterId || existing.pmNppId) &&
    !(await hasRequiredPrimeMinisterSeat(db, countryId, existing.pmCharacterId, existing.pmNppId))
  ) {
    await unformGovernmentAndVacatePM(db, countryId, now, { reason: "lost-seat" });
    await Promise.all([
      govCol.updateOne(
        { _id: countryId },
        {
          $set: {
            seatsByParty,
            governingPartyId: getLargestParty(seatsByParty),
            totalSeatsSupporting: 0,
            majorityThreshold,
            totalSeats,
            updatedAt: now,
          },
        }
      ),
      getPMAppointmentVotesCollection(db).updateMany(
        { countryId, status: "active" },
        { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
      ),
      getNoConfidenceVotesCollection(db).updateMany(
        { countryId, status: "active" },
        { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
      ),
    ]);
    return;
  }

  // Safety net: if government is "formed" but PM is vacant, collapse to "pending"
  if (existing.status === "formed" && existing.pmCharacterId) {
    const pmStillExists = await (
      await getCharactersCollection(db)
    ).findOne({ _id: existing.pmCharacterId }, { projection: { _id: 1 } });
    if (!pmStillExists) {
      const governingPartyId = getLargestParty(seatsByParty);
      const gs = await gameStateCollection<{ _id: string; currentTurn: number }>(db).findOne({
        _id: "current",
      });
      const currentTurn = gs?.currentTurn ?? 0;
      await govCol.updateOne(
        { _id: countryId },
        {
          $set: {
            status: "pending",
            formationType: null,
            lostMajority: false,
            pmCharacterId: null,
            pmName: null,
            governingPartyId,
            activeVoteId: null,
            seatsByParty,
            // Start the 96-turn vacancy clock for the orphaned-PM safety net.
            pmVacancyDeadlineTurn: currentTurn + PM_VACANCY_DEADLINE_TURNS,
            updatedAt: now,
          },
        }
      );
      // Japan keeps its outgoing cabinet in post as a caretaker until a new PM is
      // confirmed (seatNewPrimeMinister clears the outgoing cabinet then).
      if (countryId !== (COUNTRY_CONFIGS.JP?.id ?? "JP")) {
        // Restore former cabinet holders before the broad cleanup. The restore
        // pass reads cabinetMembers to find their character ids; running the
        // safety-net delete concurrently can erase those rows first and strand a
        // player with a null currentOffice despite a live electedOfficials seat.
        await clearCabinetOnTransition(db, countryId);
        await Promise.all([
          ukCabinetCooldownsCollection<Document>(db).deleteMany({ countryId }),
          cabinetMembersCollection<Document>(db).deleteMany({ countryId }),
        ]);
      }
      return;
    }
  }

  let totalSeatsSupporting: number;

  // Track coalition seats when coalitionId is set — covers both "coalition" and
  // "minority" formation types that were formed by a coalition chair
  if (existing.coalitionId != null) {
    const coalition = await coalitionsCollection(db).findOne({
      sequentialId: existing.coalitionId,
      countryId,
    });
    const coalitionPartyIds = (coalition?.members ?? []).map((m) => String(m.partySequentialId));
    totalSeatsSupporting = coalitionPartyIds.reduce(
      (sum, partyId) => sum + (seatsByParty[partyId] ?? 0),
      0
    );
  } else if (existing.coalitionPartyIds?.length) {
    totalSeatsSupporting = existing.coalitionPartyIds.reduce(
      (sum, partyId) => sum + (seatsByParty[partyId] ?? 0),
      0
    );
  } else {
    totalSeatsSupporting = existing.governingPartyId
      ? (seatsByParty[existing.governingPartyId] ?? 0)
      : 0;
  }

  // RUNTIME governmentType, not the static config. A country converted at
  // runtime — reunified Germany, or any `regime_change` peace term — is a
  // one-party state that `getCountryConfig` will never describe as one, so the
  // static read left the generic collapse path live in exactly the states it
  // exists to protect.
  const collapseRuntime = await getCountryState(db, countryId);
  const lostMajority =
    canCollapseGovernment({ governmentType: collapseRuntime.governmentType }) &&
    existing.status === "formed" &&
    (existing.formationType === "majority" || existing.formationType === "coalition") &&
    totalSeatsSupporting < majorityThreshold;

  await govCol.updateOne(
    { _id: countryId },
    {
      $set: {
        seatsByParty,
        totalSeatsSupporting,
        lostMajority,
        // Refresh the stored chamber size + threshold so a runtime change in
        // region count (a region transfer) is reflected in the majority math.
        totalSeats,
        majorityThreshold,
        updatedAt: now,
      },
    }
  );
}

// ---------------------------------------------------------------------------
// Post-election reset
// ---------------------------------------------------------------------------

/**
 * Reset parliamentary government after a lower chamber election completes.
 * Cancels in-flight votes, increments cycle, recalculates seats.
 * If a PM is sitting and retains support, they survive. Otherwise full reset.
 */
export async function resetParliamentaryGovernmentAfterElection(
  db: Db,
  countryId: CountryId,
  now: Date
): Promise<void> {
  const govCol = getGovernmentFormationsCollection(db);

  const [existing, seatsByParty, gameStateDoc] = await Promise.all([
    govCol.findOne({ _id: countryId }),
    tallySeatsByParty(db, countryId),
    gameStateCollection<{ _id: string; currentTurn: number }>(db).findOne({ _id: "current" }),
  ]);
  const totalSeats = await getFormationChamberSeats(db, countryId, seatsByParty);
  const majorityThreshold = lowerChamberMajorityThreshold(totalSeats);

  const cycle = (existing?.cycle ?? 0) + 1;
  const currentTurn = gameStateDoc?.currentTurn ?? 0;

  // Cancel any in-flight votes
  await Promise.all([
    getPMAppointmentVotesCollection(db).updateMany(
      { countryId, status: "active" },
      { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
    ),
    getNoConfidenceVotesCollection(db).updateMany(
      { countryId, status: "active" },
      { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
    ),
  ]);

  const hasSittingPM =
    existing?.status === "formed" &&
    (existing.pmCharacterId || existing.pmNppId) &&
    (await hasRequiredPrimeMinisterSeat(db, countryId, existing.pmCharacterId, existing.pmNppId));

  if (hasSittingPM) {
    let totalSeatsSupporting: number;

    // Track coalition seats when coalitionId is set — covers both "coalition" and
    // "minority" formation types that were formed by a coalition chair
    if (existing.coalitionId != null) {
      const coalition = await coalitionsCollection(db).findOne({
        sequentialId: existing.coalitionId,
        countryId,
      });
      const coalitionPartyIds = (coalition?.members ?? []).map((m) => String(m.partySequentialId));
      totalSeatsSupporting = coalitionPartyIds.reduce(
        (sum, pid) => sum + (seatsByParty[pid] ?? 0),
        0
      );
    } else if (existing.coalitionPartyIds?.length) {
      totalSeatsSupporting = existing.coalitionPartyIds.reduce(
        (sum, partyId) => sum + (seatsByParty[partyId] ?? 0),
        0
      );
    } else {
      totalSeatsSupporting = existing.governingPartyId
        ? (seatsByParty[existing.governingPartyId] ?? 0)
        : 0;
    }

    // RUNTIME governmentType — same argument as in
    // `updateParliamentaryGovernmentSeats`: the static config never learns about
    // a runtime conversion, so the one-party collapse lock did not apply to the
    // states it exists to protect.
    const collapseRuntime = await getCountryState(db, countryId);
    const lostMajority =
      canCollapseGovernment({ governmentType: collapseRuntime.governmentType }) &&
      (existing.formationType === "majority" || existing.formationType === "coalition") &&
      totalSeatsSupporting < majorityThreshold;

    await govCol.updateOne(
      { _id: countryId },
      {
        $set: {
          cycle,
          seatsByParty,
          totalSeatsSupporting,
          lostMajority,
          activeVoteId: null,
          noConfidenceCooldown: null,
          updatedAt: now,
        },
      }
    );
  } else {
    const governingPartyId = getLargestParty(seatsByParty);

    // Helper handles status/pm fields, cabinet clear, currentOffice clear, and
    // re-arms the vacancy clock. collapsedAt: null (post-election semantics:
    // fresh cycle clears collapse context). No-op when the formation record
    // is missing; the upsert below covers first-time creation.
    await unformGovernmentAndVacatePM(db, countryId, now, { reason: "post-election" });

    // Cycle-specific fields (not owned by the vacate helper). Upsert ensures
    // first-run creation for countries seeded without a formation record.
    // Duplicates helper fields so the upsert branch produces a complete
    // document; on the non-upsert path, these writes are idempotent.
    await govCol.updateOne(
      { _id: countryId },
      {
        $set: {
          _id: countryId,
          countryId,
          cycle,
          status: "pending",
          formationType: null,
          lostMajority: false,
          pmCharacterId: null,
          pmName: null,
          governingPartyId,
          coalitionId: null,
          coalitionPartyIds: null,
          totalSeatsSupporting: governingPartyId ? (seatsByParty[governingPartyId] ?? 0) : 0,
          majorityThreshold,
          seatsByParty,
          totalSeats,
          activeVoteId: null,
          noConfidenceCooldown: null,
          formedAt: null,
          formedTurn: null,
          collapsedAt: null,
          pmVacancyDeadlineTurn: currentTurn + PM_VACANCY_DEADLINE_TURNS,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        },
      },
      { upsert: true }
    );
  }
}

// ---------------------------------------------------------------------------
// PM Appointment
// ---------------------------------------------------------------------------

/**
 * Appoint a character (player or NPP) as Prime Minister for the given country.
 * Clears any existing PM, assigns the new one, sends Discord notification.
 */
export async function appointPrimeMinister(
  db: Db,
  countryId: CountryId,
  characterId: ObjectId | null,
  nppId: ObjectId | null | undefined,
  characterName: string,
  now: Date,
  preset?: string
): Promise<void> {
  // A local Head of State game pins the player into the executive seat. Route
  // every normal government-formation appointment through the same writer, but
  // replace an election winner before any incumbent/cabinet clearing occurs.
  const pinnedPlayer = isSingleplayer()
    ? await (
        await getCharactersCollection(db)
      ).findOne({
        countryId,
        singleplayerHeadOfState: true,
        retiredAt: { $exists: false },
      })
    : null;
  if (pinnedPlayer && (!characterId || !pinnedPlayer._id.equals(characterId))) {
    characterId = pinnedPlayer._id;
    nppId = null;
    characterName = pinnedPlayer.name;
  }
  const activeGameState = preset ? await getGameState().catch(() => null) : await getGameState();
  const activePreset = preset ?? activeGameState?.preset;
  const offices = await loadRuntimeCountryOffices(db, countryId, activePreset);
  const execKey = offices.headOfGovernmentOfficeKey;
  if (!execKey) throw new Error("The active constitution has no head-of-government office");
  // Capture the outgoing head of government BEFORE any clears so we only
  // announce a genuinely new appointment. Re-appointing the sitting holder
  // (e.g. the same PM winning a fresh formation vote each turn) must not fire a
  // duplicate "New … Appointed" Discord notice — mirrors the confidence-motion
  // skip in the vote resolver. The caller updates pmCharacterId only after this
  // returns, so the stored value is still the outgoing PM here.
  const priorGov = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
  const priorPmCharacterId = priorGov?.pmCharacterId ?? null;
  const isSameHolder =
    characterId != null
      ? priorPmCharacterId?.equals(characterId) === true
      : nppId != null && priorGov?.pmNppId?.equals(nppId) === true;
  const outgoingPlayerPm =
    priorPmCharacterId && !isSameHolder
      ? await (
          await getCharactersCollection(db)
        )
          .findOne({ _id: priorPmCharacterId }, { projection: { party: 1, careerHistory: 1 } })
          .catch(() => null)
      : null;

  // Clear cabinet
  await clearCabinetOnTransition(db, countryId);
  await ukCabinetCooldownsCollection<Document>(db).deleteMany({ countryId });

  // Scope PM clear to this country — other countries may have their own PM
  const clearPM = { $set: { currentOffice: null, updatedAt: now } };
  await Promise.all([
    (await getCharactersCollection(db)).updateMany(
      { "currentOffice.type": execKey, countryId },
      clearPM
    ),
    (await getNppsCollection(db)).updateMany({ "currentOffice.type": execKey, countryId }, clearPM),
  ]);

  await restoreParliamentarySeats(
    db,
    countryId,
    priorGov?.pmCharacterId ? [priorGov.pmCharacterId] : [],
    priorGov?.pmNppId ? [priorGov.pmNppId] : [],
    now
  );

  if (characterId) {
    // ── Leader confidence: install or renew on PM appointment ─────────────
    // Driven by config flag so any future country with an internal-party
    // confidence model opts in without a new country literal here.
    // RUNTIME flag, not the static config. `installOnePartyState` switches
    // `hasLeaderConfidenceModel` on in `countryState` when it converts a
    // country, and the compiled config carries it only for CN/RU/DD — so a
    // converted country (reunified Germany) had the model turned on and then
    // never consulted, leaving its leader with no confidence record at all.
    // `getCountryState` self-heals from the same config when no row exists, so
    // this strictly supersedes the old read rather than narrowing it.
    const leaderConfidenceRuntime = await getCountryState(db, countryId);
    if (leaderConfidenceRuntime.hasLeaderConfidenceModel) {
      const gs = await gameStateCollection<{ _id: string; currentTurn: number }>(db).findOne({
        _id: "current",
      });
      const currentTurn = gs?.currentTurn ?? 0;
      const gov = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
      const existingPmId = gov?.pmCharacterId;
      if (existingPmId && existingPmId.equals(characterId)) {
        // Same leader renewing
        const char = await (
          await getCharactersCollection(db)
        ).findOne({ _id: characterId }, { projection: { party: 1 } });
        await renewLeaderMandate(
          db,
          countryId,
          characterId,
          execKey,
          char?.party ?? null,
          currentTurn
        );
      } else {
        // New leader
        const char = await (
          await getCharactersCollection(db)
        ).findOne({ _id: characterId }, { projection: { party: 1 } });
        await installNewLeader(
          db,
          countryId,
          characterId,
          execKey,
          char?.party ?? null,
          currentTurn
        );
      }
    }
    // ────────────────────────────────────────────────────────────────────

    const char = await (
      await getCharactersCollection(db)
    ).findOne(
      { _id: characterId },
      { projection: { party: 1, currentOffice: 1, careerHistory: 1 } }
    );
    const prev = char?.currentOffice;
    const pmOffice: OfficeType = {
      type: execKey,
      ...(prev && "state" in prev && typeof prev.state === "string"
        ? {
            state: prev.state,
            ...("constituency" in prev && prev.constituency != null
              ? { constituency: prev.constituency as string }
              : {}),
            ...("constituencyId" in prev && prev.constituencyId != null
              ? { constituencyId: prev.constituencyId as string }
              : {}),
          }
        : {}),
    };
    const pmCareer: CareerEvent = {
      type: "appointed",
      office: pmOffice,
      officeLabel: offices.config.executiveTitle,
      date: now,
      ...(char?.party ? { party: char.party } : {}),
    };
    await (
      await getCharactersCollection(db)
    ).updateOne(
      { _id: characterId },
      {
        $set: { currentOffice: pmOffice, updatedAt: now },
        $push: { careerHistory: pmCareer },
      }
    );
    if (!isSameHolder) {
      await captureOfficeTransition({
        db,
        officeType: execKey,
        transitionType: "gained",
        partyId: char?.party,
        selectionMethod: "appointment",
        tenureTurns: 0,
        careerStage: (char?.careerHistory?.length ?? 0) + 1,
        nationId: countryId,
        turn: activeGameState?.currentTurn ?? 0,
        iteration: activeGameState?.iteration,
      });
    }
  } else if (nppId) {
    await (
      await getNppsCollection(db)
    ).updateOne({ _id: nppId }, { $set: { currentOffice: { type: execKey }, updatedAt: now } });
    const runtime = await getCountryState(db, countryId);
    if (runtime.hasLeaderConfidenceModel) {
      const actor = await (
        await getNppsCollection(db)
      ).findOne({ _id: nppId }, { projection: { party: 1 } });
      const ref = { kind: "npp" as const, id: nppId };
      if (isSameHolder)
        await renewLeaderMandate(
          db,
          countryId,
          ref,
          execKey,
          actor?.party ?? null,
          activeGameState?.currentTurn ?? 0
        );
      else
        await installNewLeader(
          db,
          countryId,
          ref,
          execKey,
          actor?.party ?? null,
          activeGameState?.currentTurn ?? 0
        );
    }
  }

  if (outgoingPlayerPm) {
    await captureOfficeTransition({
      db,
      officeType: execKey,
      transitionType: "lost",
      partyId: outgoingPlayerPm.party,
      selectionMethod: characterId || nppId ? "appointment" : "removal",
      tenureTurns: 0,
      careerStage: outgoingPlayerPm.careerHistory?.length ?? 0,
      nationId: countryId,
      turn: activeGameState?.currentTurn ?? 0,
      iteration: activeGameState?.iteration,
    });
  }

  const config = offices.config;
  const appointedPerson = characterId
    ? await (
        await getCharactersCollection(db)
      ).findOne({ _id: characterId }, { projection: { avatarUrl: 1 } })
    : nppId
      ? await (
          await getNppsCollection(db)
        ).findOne({ _id: nppId }, { projection: { avatarUrl: 1 } })
      : null;

  // Country history: record the head-of-government transition. Fetch PM's
  // party for the event (if a player character) — we don't already have it
  // in scope for the NPP branch above.
  await (async () => {
    const gameState = await getGameState();
    const turn = gameState?.currentTurn ?? 0;
    let party: string | undefined;
    if (characterId) {
      const pmChar = await (
        await getCharactersCollection(db)
      ).findOne({ _id: characterId }, { projection: { party: 1 } });
      party = pmChar?.party;
    }
    await recordCountryEvent(
      db,
      {
        countryId,
        turn,
        eventType: "leader_change",
        title: `${characterName} sworn in as ${config.executiveTitle}`,
        officeType: execKey,
        characterId: characterId ?? undefined,
        characterName,
        party,
        details: {
          isNPP: characterId == null,
          nppId: nppId?.toString(),
        },
      },
      now
    );
  })().catch((err) => logger.error("countryHistory", "PM leader_change failed", err));

  // Only announce when the head of government actually changed — a same-holder
  // re-appointment (repeated formation vote, redeploy overlap) must not spam
  // "New … Appointed".
  if (!isSameHolder) {
    afterCommit(db, () =>
      sendCountryGameEvent(countryId, {
        title: `New ${config.executiveTitle} Appointed`,
        description: `**${characterName}** has been appointed as ${config.executiveTitle} of ${config.name}.`,
        color: DISCORD_COLORS.govFormed,
        footer: { text: "A House Divided" },
        timestamp: now.toISOString(),
        ...(appointedPerson?.avatarUrl ? { thumbnail: { url: appointedPerson.avatarUrl } } : {}),
      })
    ).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// NPP Auto-Aye
// ---------------------------------------------------------------------------

/**
 * Auto-cast NPP votes on PM appointment votes for qualifying party members.
 * Parameterized by countryId — queries officials from the country's lower chamber.
 */
export async function autoAyeNPPsForParliamentaryAppointment(
  db: Db,
  countryId: CountryId,
  voteId: ObjectId,
  officeLayout?: RuntimeCountryOffices
): Promise<void> {
  const votesColl = getPMAppointmentVotesCollection(db);
  const vote = await votesColl.findOne({ _id: voteId });
  if (!vote || vote.status !== "active") return;
  const offices = officeLayout ?? (await loadRuntimeCountryOffices(db, countryId));
  if (
    vote.office === "headOfState" &&
    offices.config.headOfStateSelection !== "legislatureAppointment"
  )
    return;

  // Head-of-state appointment votes are a JOINT sitting — NPP deputies of
  // both chambers auto-aye, not just the lower chamber (RU Chairman of the
  // Presidium; spec §2.3).
  const voterOfficeTypes =
    vote.office === "headOfState" ? offices.jointSittingOfficeTypes : [offices.lowerOfficeType];

  const qualifyingPartyIds: Set<string> = vote.coalitionPartyIds?.length
    ? new Set(vote.coalitionPartyIds)
    : new Set([vote.nomineePartyId]);

  const whips = await billWhipsCollection<Document>(db)
    .find<{ partyId: string; direction: "for" | "against" }>({
      targetType: "pmAppointmentVote",
      targetId: voteId,
      // NPP confidence voting only considers NPP whips; character whips already wrote player votes directly.
      $or: [{ audience: "npp" }, { audience: { $exists: false } }],
    })
    .toArray();
  const whipByParty = new Map(whips.map((w) => [w.partyId, w.direction]));

  const officials = await (
    await getElectedOfficialsCollection(db)
  )
    .find({ officeType: { $in: voterOfficeTypes }, countryId, isNPP: true })
    .toArray();

  for (const mp of officials) {
    if (!mp.nppId) continue;
    const nppKey = `npp_${mp.nppId.toString()}`;
    if (vote.votes[nppKey]) continue;

    const inQualifyingParty = mp.party ? qualifyingPartyIds.has(mp.party) : false;
    const whipDir = mp.party ? whipByParty.get(mp.party) : undefined;

    let voteChoice: "aye" | "nay" | null = null;
    if (whipDir) {
      voteChoice = whipDir === "for" ? "aye" : "nay";
    } else if (inQualifyingParty) {
      voteChoice = "aye";
    } else if (
      vote.isConfidenceMotion &&
      mp.party &&
      !vote.confidenceAbstentionPartyIds?.includes(mp.party)
    ) {
      voteChoice = "nay";
    }
    if (voteChoice === null) continue;

    const weight = mp.seatsHeld ?? 1;
    // Filter on `votes.${nppKey}` not yet existing so concurrent auto-aye
    // passes (periodic + resolution + inline-resolve) can't double-count this
    // NPP's increment if they interleave between the in-memory skip check and
    // this write.
    await votesColl.updateOne(
      { _id: voteId, [`votes.${nppKey}`]: { $exists: false } },
      {
        $set: { [`votes.${nppKey}`]: voteChoice, updatedAt: new Date() },
        $inc: { [voteChoice === "aye" ? "votesFor" : "votesAgainst"]: weight },
      }
    );
  }
}

/**
 * Auto-cast NPP votes on an active no-confidence motion along the party line.
 *
 * Mirrors `autoAyeNPPsForParliamentaryAppointment`: same billWhips lookup, same
 * "never overwrite an existing vote" rule, same seat-weighted `$inc` guarded by
 * an `$exists: false` filter so concurrent passes cannot double-count.
 *
 * Direction on a confidence motion is the inverse of an appointment vote. "aye"
 * backs the MOTION, so it is a vote against the government:
 *   - governing party and coalition NPPs vote "nay" (they keep the government)
 *   - opposition NPPs vote "aye"
 *   - NPPs with no party abstain (no party means no party line)
 *
 * A party whip still wins. A whip issued before this pass is honoured here via
 * `billWhips`, and a whip issued afterwards overrides the default through
 * `applyWhipVotesToGovernmentVote`, which decrements the old vote before
 * writing the new one. Auto-voting is the floor, not a ceiling.
 *
 * Without this, NPP-held government benches cast nothing at all and a whipped
 * opposition bloc could carry a motion on its own.
 */
export async function autoVoteNPPsForNoConfidence(
  db: Db,
  countryId: CountryId,
  voteId: ObjectId,
  officeLayout?: RuntimeCountryOffices
): Promise<void> {
  const votesColl = getNoConfidenceVotesCollection(db);
  const vote = await votesColl.findOne({ _id: voteId });
  if (!vote || vote.status !== "active") return;

  const govFormation = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
  const governingPartyIds = await resolveGoverningPartyIdsFromDocuments(
    db,
    countryId,
    govFormation,
    null
  );
  // No resolvable government means there is no party line to follow.
  if (governingPartyIds.size === 0) return;
  const offices = officeLayout ?? (await loadRuntimeCountryOffices(db, countryId));

  const whips = await billWhipsCollection<Document>(db)
    .find<{ partyId: string; direction: "for" | "against" }>({
      targetType: "noConfidenceVote",
      targetId: voteId,
      // NPP confidence voting only considers NPP whips; character whips already wrote player votes directly.
      $or: [{ audience: "npp" }, { audience: { $exists: false } }],
    })
    .toArray();
  const whipByParty = new Map(whips.map((w) => [w.partyId, w.direction]));

  const officials = await (
    await getElectedOfficialsCollection(db)
  )
    .find({ officeType: offices.lowerOfficeType, countryId, isNPP: true })
    .toArray();

  const existingVotes = vote.votes ?? {};
  const seenNppIds = new Set<string>();

  for (const mp of officials) {
    if (!mp.nppId) continue;
    const nppIdStr = mp.nppId.toString();
    if (seenNppIds.has(nppIdStr)) continue;
    seenNppIds.add(nppIdStr);

    const nppKey = `npp_${nppIdStr}`;
    // A vote already on the record (player whip, earlier pass) is never touched.
    if (existingVotes[nppKey]) continue;
    if (!mp.party) continue;

    const whipDir = whipByParty.get(mp.party);
    const voteChoice: "aye" | "nay" = whipDir
      ? whipDir === "for"
        ? "aye"
        : "nay"
      : governingPartyIds.has(mp.party)
        ? "nay"
        : "aye";

    const weight = mp.seatsHeld ?? 1;
    await votesColl.updateOne(
      { _id: voteId, [`votes.${nppKey}`]: { $exists: false } },
      {
        $set: { [`votes.${nppKey}`]: voteChoice, updatedAt: new Date() },
        $inc: { [voteChoice === "aye" ? "votesFor" : "votesAgainst"]: weight },
      }
    );
  }
}

// ---------------------------------------------------------------------------
// Vote Resolution
// ---------------------------------------------------------------------------

/**
 * Resolve an expired PM appointment vote for the given country.
 */
export async function resolveParliamentaryAppointmentVote(
  db: Db,
  countryId: CountryId,
  voteId: ObjectId,
  now: Date,
  officeLayout?: RuntimeCountryOffices
): Promise<void> {
  return withSessionDb(db, (tx) =>
    resolveParliamentaryAppointmentVoteInTransaction(tx, countryId, voteId, now, officeLayout)
  );
}

async function resolveParliamentaryAppointmentVoteInTransaction(
  db: Db,
  countryId: CountryId,
  voteId: ObjectId,
  now: Date,
  officeLayout?: RuntimeCountryOffices
): Promise<void> {
  const votesColl = getPMAppointmentVotesCollection(db);
  const govColl = getGovernmentFormationsCollection(db);
  const offices = officeLayout ?? (await loadRuntimeCountryOffices(db, countryId));

  // Final auto-aye pass
  await autoAyeNPPsForParliamentaryAppointment(db, countryId, voteId, offices);

  const vote = await votesColl.findOne({ _id: voteId });
  if (!vote || vote.status !== "active") return;
  // Head-of-state votes resolve via resolveHeadOfStateAppointmentVote —
  // guard against direct callers routing one through the PM path.
  if (vote.office === "headOfState") return;

  // Decide from the seat-weighted recompute (single source of truth), not the
  // cached running counters — those drift as seats change and can include
  // de-seated voters. Reassign the in-memory fields so every downstream
  // notification / Discord line below quotes the reconciled totals.
  const tally = await computeParliamentaryGovernmentTally(
    db,
    countryId,
    offices.lowerOfficeType,
    vote.votes
  );
  vote.votesFor = tally.votesFor;
  vote.votesAgainst = tally.votesAgainst;
  // Appointment votes need an aye majority to seat someone. A post-election
  // confidence motion is the inverse: the incumbent stays unless nays strictly
  // outnumber ayes. An empty or tied ballot must not unseat.
  const hasMajority = vote.isConfidenceMotion
    ? vote.votesFor >= vote.votesAgainst
    : vote.votesFor > vote.votesAgainst;
  // A member-filed ballot reflects the nominee's party when it opened.
  // Fence the nominee's live seat before applying the result.
  const nomineeSeat =
    hasMajority && vote.nominationMode === "member" && vote.nomineeCharacterId
      ? await (
          await getElectedOfficialsCollection(db)
        ).findOneAndUpdate(
          {
            countryId,
            officeType: offices.lowerOfficeType,
            characterId: vote.nomineeCharacterId,
            isNPP: { $ne: true },
          },
          { $inc: { pmNominationFence: 1 } },
          { returnDocument: "after" }
        )
      : null;
  const passed =
    hasMajority &&
    (vote.nominationMode !== "member" ||
      (nomineeSeat != null && (nomineeSeat.party ?? "") === vote.nomineePartyId));

  // Atomic claim: only the caller that flips status "active" → final runs the
  // side effects. Inline-resolve paths (see processParliamentaryGovernmentVotes
  // callers) and the turn processor can race; the loser returns early. Persist
  // the reconciled totals so the closed record matches the breakdown.
  const claimed = await votesColl.findOneAndUpdate(
    { _id: voteId, status: "active" },
    {
      $set: {
        status: passed ? "passed" : "failed",
        closedAt: now,
        updatedAt: now,
        votesFor: tally.votesFor,
        votesAgainst: tally.votesAgainst,
      },
    }
  );
  if (!claimed) return;

  if (passed) {
    // A passed confidence motion's nominee is always the sitting PM (see
    // openConfidenceMotionForIncumbent) — nothing about the office actually
    // changed. Routing it through appointPrimeMinister clears the cabinet,
    // pushes a duplicate "appointed" career event, and fires a spurious
    // "New {Title} Appointed" Discord notice on top of the correct "Survives
    // Confidence Motion" one below, for a PM who never left office.
    if (!vote.isConfidenceMotion) {
      await appointPrimeMinister(
        db,
        countryId,
        vote.nomineeCharacterId,
        vote.nomineeNppId ?? null,
        vote.nomineeName,
        now
      );
    }

    const gameState = await getGameState();

    // Recalculate totalSeatsSupporting from the coalition/party that won the vote
    const existing = await govColl.findOne({ _id: countryId });
    const currentSeats = existing?.seatsByParty ?? {};
    let totalSeatsSupporting: number;
    if (vote.coalitionPartyIds?.length) {
      totalSeatsSupporting = vote.coalitionPartyIds.reduce(
        (sum, pid) => sum + (currentSeats[pid] ?? 0),
        0
      );
    } else {
      totalSeatsSupporting = vote.nomineePartyId ? (currentSeats[vote.nomineePartyId] ?? 0) : 0;
    }

    await govColl.updateOne(
      { _id: countryId },
      {
        $set: {
          status: "formed",
          pmCharacterId: vote.nomineeCharacterId,
          pmNppId: vote.nomineeNppId ?? null,
          pmName: vote.nomineeName,
          governingPartyId: vote.nomineePartyId,
          formationType: vote.formationType,
          coalitionId: vote.coalitionId,
          coalitionPartyIds: vote.coalitionPartyIds,
          confidenceAbstentionPartyIds: vote.confidenceAbstentionPartyIds ?? [],
          totalSeatsSupporting,
          lostMajority: false,
          activeVoteId: null,
          updatedAt: now,
          // A confidence-motion survival is the same PM/government continuing,
          // not a new formation — don't restart the formation clock or reset
          // the snap-election allowance/vacancy watcher for an office that
          // never actually vacated.
          ...(vote.isConfidenceMotion
            ? {}
            : {
                formedAt: now,
                formedTurn: gameState?.currentTurn ?? null,
                snapElectionsUsed: 0,
                lastSnapElectionTurn: null,
                pmVacancyDeadlineTurn: null,
              }),
        },
      }
    );

    if (!vote.isConfidenceMotion) {
      await resetConfidenceGauge(db, now, gameState?.currentTurn, countryId);
    }

    // Cancel all other active appointment votes — this country now has a government
    await votesColl.updateMany(
      { countryId, status: "active", _id: { $ne: voteId } },
      { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
    );

    await ukCabinetCooldownsCollection<Document>(db).deleteMany({ countryId });

    // PM appointment votes are character-only; the null arm is defensive.
    const nomineeChar = vote.nomineeCharacterId
      ? await (await getCharactersCollection(db)).findOne({ _id: vote.nomineeCharacterId })
      : null;
    if (nomineeChar?.userId) {
      const config = offices.config;
      await afterCommit(db, () =>
        createNotifications([
          {
            userId: nomineeChar.userId,
            title: `Appointed ${config.executiveTitle}`,
            message: `Your appointment as ${config.executiveTitle} has been confirmed (${vote.votesFor} ayes, ${vote.votesAgainst} nays).`,
            type: "system",
            metadata: { recipientCharacterId: vote.nomineeCharacterId!.toString() },
          },
        ])
      );
    }

    const config = offices.config;
    afterCommit(db, () =>
      sendCountryGameEvent(countryId, {
        title: vote.isConfidenceMotion
          ? `${config.executiveTitle} Survives Confidence Motion`
          : "Government Formed",
        description: vote.isConfidenceMotion
          ? `**${vote.nomineeName}** has won the post-election confidence motion (${vote.votesFor} ayes, ${vote.votesAgainst} nays) and remains as ${config.executiveTitle}.`
          : `**${vote.nomineeName}** has been confirmed as ${config.executiveTitle} (${vote.votesFor}–${vote.votesAgainst}).`,
        color: DISCORD_COLORS.govFormed,
        footer: { text: "A House Divided" },
        timestamp: now.toISOString(),
        cardVoteSplit: [
          {
            label: config.legislature.lowerChamber.name,
            votesFor: vote.votesFor,
            votesAgainst: vote.votesAgainst,
            votesAbstain: 0,
            seats: existing?.totalSeats,
          },
        ],
        ...(nomineeChar?.avatarUrl ? { thumbnail: { url: nomineeChar.avatarUrl } } : {}),
      })
    ).catch(() => {});
  } else {
    await govColl.updateOne({ _id: countryId }, { $set: { activeVoteId: null, updatedAt: now } });
    // PM appointment votes are character-only; the null arm is defensive.
    const nomineeChar = vote.nomineeCharacterId
      ? await (await getCharactersCollection(db)).findOne({ _id: vote.nomineeCharacterId })
      : null;

    // S#17: confidence motion failure semantics. If a failed confidence
    // motion has no alternative candidate whose appointment vote has
    // already passed, vacate the incumbent.
    if (vote.isConfidenceMotion) {
      const alternativePassed = await votesColl.findOne({
        countryId,
        status: "passed",
        isConfidenceMotion: { $ne: true },
        closedAt: { $gte: vote.openedAt },
        _id: { $ne: voteId },
      });
      if (!alternativePassed) {
        await unformGovernmentAndVacatePM(db, countryId, now, {
          reason: "confidence-motion-failed",
        });
        const config = offices.config;
        afterCommit(db, () =>
          sendCountryGameEvent(countryId, {
            title: `${config.executiveTitle} Loses Confidence Motion`,
            description: `**${vote.nomineeName}** lost the post-election confidence motion (${vote.votesFor} ayes, ${vote.votesAgainst} nays) and has been removed from office.`,
            color: DISCORD_COLORS.govCollapsed,
            footer: { text: "A House Divided" },
            timestamp: now.toISOString(),
            cardVoteSplit: [
              {
                label: config.legislature.lowerChamber.name,
                votesFor: vote.votesFor,
                votesAgainst: vote.votesAgainst,
                votesAbstain: 0,
              },
            ],
            ...(nomineeChar?.avatarUrl ? { thumbnail: { url: nomineeChar.avatarUrl } } : {}),
          })
        ).catch(() => {});
      }
    }

    if (nomineeChar?.userId) {
      const config = offices.config;
      const title = vote.isConfidenceMotion
        ? `${config.executiveTitle} Confidence Motion Failed`
        : `${config.executiveTitle} Appointment Vote Failed`;
      const message = vote.isConfidenceMotion
        ? `You lost the confidence motion (${vote.votesFor} confidence, ${vote.votesAgainst} no confidence).`
        : `Your appointment as ${config.executiveTitle} was rejected (${vote.votesFor} ayes, ${vote.votesAgainst} nays).`;
      await afterCommit(db, () =>
        createNotifications([
          {
            userId: nomineeChar.userId,
            title,
            message,
            type: "system",
          },
        ])
      );
    }
  }
}

/**
 * Does a no-confidence motion carry?
 *
 * A no-confidence motion removes a sitting government, so it needs a majority
 * of the WHOLE chamber, not votes cast. Abstentions and unvoted seats count
 * against the motion. Tallies are seat-weighted, so `votesFor` is comparable
 * to `majorityThreshold`.
 *
 * Deliberately NOT the cloture rule (3/5 of votes cast) used for legislative
 * debate, and not applied to any other vote type.
 *
 * Fallbacks: stored `majorityThreshold`, then a threshold from `totalSeats`,
 * then a strict majority of votes cast.
 */
export function noConfidenceMotionCarries(input: {
  votesFor: number;
  votesAgainst: number;
  majorityThreshold?: number | null;
  totalSeats?: number | null;
}): boolean {
  const { votesFor, votesAgainst, majorityThreshold, totalSeats } = input;
  const threshold =
    majorityThreshold != null && majorityThreshold > 0
      ? majorityThreshold
      : totalSeats != null && totalSeats > 0
        ? Math.floor(totalSeats / 2) + 1
        : null;
  if (threshold == null) {
    return votesFor > votesAgainst;
  }
  return votesFor >= threshold;
}

/**
 * Resolve an expired no-confidence vote for the given country.
 */
export async function resolveParliamentaryNoConfidenceVote(
  db: Db,
  countryId: CountryId,
  voteId: ObjectId,
  now: Date,
  officeLayout?: RuntimeCountryOffices
): Promise<void> {
  return withSessionDb(db, (tx) =>
    resolveParliamentaryNoConfidenceVoteInTransaction(tx, countryId, voteId, now, officeLayout)
  );
}

async function resolveParliamentaryNoConfidenceVoteInTransaction(
  db: Db,
  countryId: CountryId,
  voteId: ObjectId,
  now: Date,
  officeLayout?: RuntimeCountryOffices
): Promise<void> {
  const votesColl = getNoConfidenceVotesCollection(db);
  const govColl = getGovernmentFormationsCollection(db);
  const offices = officeLayout ?? (await loadRuntimeCountryOffices(db, countryId));

  // Final party-line pass: benches that were never whipped still vote, so a
  // government whose seats are NPP-held is not silently unseated (ticket-1137).
  await autoVoteNPPsForNoConfidence(db, countryId, voteId, offices);

  const vote = await votesColl.findOne({ _id: voteId });
  if (!vote || vote.status !== "active") return;

  // Decide from the seat-weighted recompute (single source of truth) and
  // reassign the in-memory counters so downstream notifications quote the
  // reconciled totals.
  const tally = await computeParliamentaryGovernmentTally(
    db,
    countryId,
    offices.lowerOfficeType,
    vote.votes
  );
  vote.votesFor = tally.votesFor;
  vote.votesAgainst = tally.votesAgainst;
  const govFormationForTally = await govColl.findOne({ _id: countryId });

  // A no-confidence motion names one PM. If that seat is empty (or holds
  // someone else) by the time the motion closes, the motion has no subject:
  // cancel it rather than adjudicating a departed incumbent. Otherwise the
  // failed branch below cancels appointment votes filed during the vacancy and
  // blocks the formation of a replacement government.
  const targetStillInOffice = noConfidenceTargetStillInOffice(
    govFormationForTally
      ? {
          status: govFormationForTally.status,
          pmCharacterId: govFormationForTally.pmCharacterId?.toString(),
          pmNppId: govFormationForTally.pmNppId?.toString(),
        }
      : null,
    {
      targetPmCharacterId: vote.targetPmCharacterId?.toString(),
      targetPmNppId: vote.targetPmNppId?.toString(),
    }
  );
  if (!targetStillInOffice) {
    await votesColl.updateOne(
      { _id: voteId, status: "active" },
      { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
    );
    return;
  }

  const passed = noConfidenceMotionCarries({
    votesFor: vote.votesFor,
    votesAgainst: vote.votesAgainst,
    majorityThreshold: govFormationForTally?.majorityThreshold,
    totalSeats: govFormationForTally?.totalSeats,
  });
  const notificationInputs: NotificationInput[] = [];

  // Atomic claim: only the caller that flips status "active" → final runs the
  // side effects. Inline-resolve paths (executive hub/API) and the turn
  // processor can race; the loser returns early. Persist reconciled totals.
  const claimed = await votesColl.findOneAndUpdate(
    { _id: voteId, status: "active" },
    {
      $set: {
        status: passed ? "passed" : "failed",
        closedAt: now,
        updatedAt: now,
        votesFor: tally.votesFor,
        votesAgainst: tally.votesAgainst,
      },
    }
  );
  if (!claimed) return;

  if (passed) {
    // Helper handles status, pm fields, cabinet clear, currentOffice clear,
    // and re-arms the 96-turn vacancy clock. collapsedAt: now (from reason).
    await unformGovernmentAndVacatePM(db, countryId, now, { reason: "no-confidence" });

    // NC-specific recalcs: re-derive seat tally and governing party after the
    // vote. Not owned by the vacate helper (cycle-specific data).
    const seatsByParty = await tallySeatsByParty(db, countryId);
    const governingPartyId = getLargestParty(seatsByParty);
    await govColl.updateOne(
      { _id: countryId },
      { $set: { seatsByParty, governingPartyId, updatedAt: now } }
    );

    const pmChar = vote.targetPmCharacterId
      ? await (await getCharactersCollection(db)).findOne({ _id: vote.targetPmCharacterId })
      : null;
    if (pmChar?.userId) {
      notificationInputs.push({
        userId: pmChar.userId,
        title: "Removed from Office",
        message: `You have been removed as ${offices.config.executiveTitle} by a vote of no confidence (${vote.votesFor} for, ${vote.votesAgainst} against).`,
        type: "system",
        metadata: { recipientCharacterId: vote.targetPmCharacterId!.toString() },
      });
    }

    afterCommit(db, () =>
      sendCountryGameEvent(countryId, {
        title: "Government Collapses — No Confidence Vote Passed",
        description: `A vote of no confidence has passed (${vote.votesFor} - ${vote.votesAgainst}). The ${offices.config.executiveTitle} has been removed from office.`,
        color: DISCORD_COLORS.govCollapsed,
        footer: { text: "A House Divided" },
        timestamp: now.toISOString(),
        cardVoteSplit: [
          {
            label: offices.config.legislature.lowerChamber.name,
            votesFor: vote.votesFor,
            votesAgainst: vote.votesAgainst,
            votesAbstain: 0,
            seats: govFormationForTally?.totalSeats ?? undefined,
          },
        ],
        ...(pmChar?.avatarUrl ? { thumbnail: { url: pmChar.avatarUrl } } : {}),
      })
    ).catch(() => {});
  } else {
    await govColl.updateOne({ _id: countryId }, { $set: { activeVoteId: null, updatedAt: now } });

    const noConfidenceThresholdSeats =
      govFormationForTally?.majorityThreshold != null && govFormationForTally.majorityThreshold > 0
        ? govFormationForTally.majorityThreshold
        : govFormationForTally?.totalSeats != null && govFormationForTally.totalSeats > 0
          ? Math.floor(govFormationForTally.totalSeats / 2) + 1
          : null;
    const noConfidenceThresholdText =
      noConfidenceThresholdSeats != null
        ? `${noConfidenceThresholdSeats} seats`
        : "a majority of the chamber";

    // S#17: VONC fails → the sitting PM survives. Cancel any PM appointment
    // votes that were filed during the VONC window (they're moot now).
    // Notify each nominee so they know why.
    const activeAppointments = await getPMAppointmentVotesCollection(db)
      .find({ countryId, status: "active" })
      .toArray();
    if (activeAppointments.length > 0) {
      await getPMAppointmentVotesCollection(db).updateMany(
        { countryId, status: "active" },
        { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
      );
      const nomineeIds = activeAppointments.flatMap((appointment) =>
        appointment.nomineeCharacterId ? [appointment.nomineeCharacterId] : []
      );
      const nominees =
        nomineeIds.length > 0
          ? await charactersCollection(db)
              .find({ _id: { $in: nomineeIds } }, { projection: { _id: 1, userId: 1 } })
              .toArray()
          : [];
      const nomineeById = new Map(nominees.map((nominee) => [nominee._id.toString(), nominee]));
      for (const appt of activeAppointments) {
        const nominee = appt.nomineeCharacterId
          ? nomineeById.get(appt.nomineeCharacterId.toString())
          : null;
        if (nominee?.userId) {
          notificationInputs.push({
            userId: nominee.userId,
            title: "PM Appointment Vote Cancelled",
            message:
              "Your PM appointment vote was cancelled because the vote of no confidence it was filed during failed.",
            type: "system",
          });
        }
      }
    }

    const pmChar = vote.targetPmCharacterId
      ? await (await getCharactersCollection(db)).findOne({ _id: vote.targetPmCharacterId })
      : null;
    if (pmChar?.userId) {
      notificationInputs.push({
        userId: pmChar.userId,
        title: "Survived No-Confidence Vote",
        message: `You survived the vote of no confidence (${vote.votesAgainst} confidence, ${vote.votesFor} no confidence). A motion needs ${noConfidenceThresholdText} to carry.`,
        type: "system",
        metadata: { recipientCharacterId: vote.targetPmCharacterId!.toString() },
      });
    }
  }

  await afterCommit(db, () => createNotifications(notificationInputs));
}

// ---------------------------------------------------------------------------
// Turn Processing Entry Points
// ---------------------------------------------------------------------------

/**
 * Process expired votes for the given country.
 * Multiple appointment votes may be active concurrently — resolve all expired ones.
 * If one passes mid-loop, resolveParliamentaryAppointmentVote cancels the rest.
 * CRITICAL: filters by countryId to prevent cross-country vote processing.
 */
export async function processParliamentaryGovernmentVotes(
  db: Db,
  countryId: CountryId,
  now: Date,
  // The turn being processed. Turn-phase callers MUST pass the in-flight turn
  // (gameState.currentTurn is not bumped to newTurn until the turn finishes, so
  // reading it mid-turn is stale by one and resolves votes a turn late).
  // Render-path callers may omit it — at render time gameState.currentTurn is
  // already the last completed turn.
  currentTurnOverride?: number
): Promise<void> {
  let currentTurn = currentTurnOverride;
  if (currentTurn == null) {
    const gsForTurn = await gameStateCollection<{ _id: string; currentTurn: number }>(db).findOne({
      _id: "current",
    });
    currentTurn = gsForTurn?.currentTurn ?? 0;
  }

  // Filter the (tiny) active-vote set in memory with isVoteClosed — the same
  // null-safe close decision used by the command and whippable paths
  // (turn-based when closesOnTurn is set, closesAt fallback otherwise). Avoids
  // a $or query and the Mongo type friction of matching missing/null turns.

  // Resolve all expired appointment votes (multiple may be active concurrently)
  const activeAppointments = await getPMAppointmentVotesCollection(db)
    .find({ countryId, status: "active" })
    .toArray();
  const expiredAppointments = activeAppointments.filter((v) => isVoteClosed(v, currentTurn, now));
  const activeNoConfidence = await getNoConfidenceVotesCollection(db).findOne({
    countryId,
    status: "active",
  });
  const confidenceExpired =
    activeNoConfidence && isVoteClosed(activeNoConfidence, currentTurn, now);
  if (expiredAppointments.length === 0 && !confidenceExpired) return;
  const offices = await loadRuntimeCountryOffices(db, countryId);

  for (const vote of expiredAppointments) {
    // If a prior vote in this loop passed and cancelled the rest, this vote's
    // status will have been set to "cancelled" — the resolvers re-read status
    // and skip cancelled votes.
    if (vote.office === "headOfState") {
      // Head-of-state appointment (RU Chairman of the Presidium) resolves
      // through its own path — joint-sitting tally, ceremonial seating,
      // no cabinet/confidence side effects. Dynamic import avoids a static
      // cycle (hosAppointment imports this module's auto-aye).
      const { resolveHeadOfStateAppointmentVote } = await import("@/lib/turn/hosAppointment");
      await resolveHeadOfStateAppointmentVote(db, countryId, vote._id, now, offices);
    } else {
      await resolveParliamentaryAppointmentVote(db, countryId, vote._id, now, offices);
    }
  }

  // No-confidence: still one at a time

  if (activeNoConfidence && isVoteClosed(activeNoConfidence, currentTurn, now)) {
    await resolveParliamentaryNoConfidenceVote(db, countryId, activeNoConfidence._id, now, offices);
  }
}

/**
 * Every-4-turn NPP auto-vote pass for all active PM appointment votes, plus
 * the country's active no-confidence motion (party-line default).
 * Multiple appointment votes may be active concurrently.
 * CRITICAL: filters by countryId.
 */
export async function processParliamentaryNPPAutoAye(
  db: Db,
  countryId: CountryId,
  _now: Date,
  currentTurn: number
): Promise<void> {
  if (currentTurn % 4 !== 0) return;

  const activeVotes = await getPMAppointmentVotesCollection(db)
    .find({ countryId, status: "active" })
    .toArray();

  const activeNoConfidence = await getNoConfidenceVotesCollection(db).findOne({
    countryId,
    status: "active",
  });
  if (activeVotes.length === 0 && !activeNoConfidence) return;
  const offices = await loadRuntimeCountryOffices(db, countryId);

  for (const vote of activeVotes) {
    await autoAyeNPPsForParliamentaryAppointment(db, countryId, vote._id, offices);
  }

  // Same cadence for an active confidence motion, so the live tally shows the
  // benches as they stand instead of an empty chamber until resolution.

  if (activeNoConfidence) {
    await autoVoteNPPsForNoConfidence(db, countryId, activeNoConfidence._id, offices);
  }
}

// ---------------------------------------------------------------------------
// Appointment Eligibility Check
// ---------------------------------------------------------------------------

export type AppointmentEligibility =
  | {
      eligible: true;
      formationType: "majority" | "coalition" | "minority";
      coalitionId: number | null;
      coalitionPartyIds: string[] | null;
      qualifyingPartyIds: number[];
    }
  | { eligible: false };

/**
 * Determine whether a character may nominate a PM.
 *
 * Must be a party or coalition chair whose group meets the seat threshold
 * for majority, coalition, or minority government, and there must be at
 * least one player-character MP among the qualifying parties. A qualifying
 * coalition takes precedence over the chair's own party; the party-only bid
 * is the fallback.
 *
 * Seats are computed live from electedOfficials so stale
 * `govFormation.seatsByParty` cannot wrongly block chairs after mid-term
 * seat moves.
 *
 * Single source of truth: POST appoint, executive API, and the UK/JP/DE hubs.
 */
export async function checkAppointmentEligibility(
  db: Db,
  countryId: CountryId,
  characterId: ObjectId,
  majorityThreshold: number
): Promise<AppointmentEligibility> {
  // Runtime governmentType so a post-Stage-4 conversion immediately
  // changes the canFormGovernment ruling-party gate.
  const runtime = await getCountryState(db, countryId);
  const runtimeConfig = { governmentType: runtime.governmentType };
  const { lowerOfficeType } = await loadRuntimeCountryOffices(db, countryId);
  // Always compute live to avoid stale stored seatsByParty when a player
  // switches parties mid-term and their seat moves to a new party.
  const seatsByParty = await tallySeatsByParty(db, countryId);
  const liveLowerSeats = await getFormationChamberSeats(db, countryId, seatsByParty);
  const minorityThreshold = minoritySeatThreshold(liveLowerSeats);

  // --- Check as coalition chair first ---
  // A chair of both a party and a qualifying coalition nominates for the whole
  // coalition, so partner-party MPs are nominable; otherwise fall through to
  // the party-only bid below.
  const chairCoalition = await coalitionsCollection(db).findOne({
    countryId,
    chairCharacterId: characterId,
  });

  if (chairCoalition) {
    // One-party state guard: coalitions are not allowed unless the lead
    // member is the ruling party. Load the lead party so the gate can
    // read its regimeStatus.
    const leadPartySeqId = chairCoalition.members[0]?.partySequentialId;
    const leadParty =
      leadPartySeqId !== undefined
        ? await (
            await getPoliticalPartiesCollection(db)
          ).findOne({ countryId, sequentialId: leadPartySeqId })
        : null;
    const memberPartyIds = chairCoalition.members.map((m) => m.partySequentialId);
    const coalitionSeats = memberPartyIds.reduce(
      (sum, pid) => sum + (seatsByParty[String(pid)] ?? 0),
      0
    );
    const coalitionPartySeqIds = memberPartyIds.map(String);
    const strength = classifyFormationSeats(coalitionSeats, majorityThreshold, minorityThreshold);

    if (canFormGovernment(runtimeConfig, leadParty) && strength) {
      const pcMpCount = await (
        await getElectedOfficialsCollection(db)
      ).countDocuments({
        officeType: lowerOfficeType,
        countryId,
        party: { $in: coalitionPartySeqIds },
        isNPP: { $ne: true },
      });
      if (pcMpCount > 0) {
        return {
          eligible: true,
          formationType: strength === "majority" ? "coalition" : "minority",
          coalitionId: chairCoalition.sequentialId,
          coalitionPartyIds: coalitionPartySeqIds,
          qualifyingPartyIds: memberPartyIds,
        };
      }
    }
  }

  // Check as party chair (or acting vice-chair when chair seat vacant).
  // The vice-chair inherits chair authority, including PM-proposal
  // eligibility, when the chair slot is null. Match either the seated chair
  // OR a VC whose chair seat is vacant.
  const chairParty = await (
    await getPoliticalPartiesCollection(db)
  ).findOne({
    countryId,
    $or: [{ chairId: characterId }, { chairId: null, viceChairId: characterId }],
  });

  // One-party state guard: only the ruling party may form government.
  if (!chairParty || !canFormGovernment(runtimeConfig, chairParty)) {
    return { eligible: false };
  }

  const partySeats = seatsByParty[String(chairParty.sequentialId)] ?? 0;
  const formationType = classifyFormationSeats(partySeats, majorityThreshold, minorityThreshold);
  if (formationType) {
    const pcMpCount = await (
      await getElectedOfficialsCollection(db)
    ).countDocuments({
      officeType: lowerOfficeType,
      countryId,
      party: String(chairParty.sequentialId),
      isNPP: { $ne: true },
    });
    if (pcMpCount > 0) {
      return {
        eligible: true,
        formationType,
        coalitionId: null,
        coalitionPartyIds: null,
        qualifyingPartyIds: [chairParty.sequentialId],
      };
    }
  }

  return { eligible: false };
}

// ---------------------------------------------------------------------------
// Dissolution slate-clearing helpers
// ---------------------------------------------------------------------------

/**
 * Clears the sitting PM, unforms the government, re-arms the 96-turn PM
 * vacancy clock, and scopes all cabinet / currentOffice clears to the
 * country. No-op if no governmentFormations record exists.
 *
 * `collapsedAt` is derived from `opts.reason`:
 *  - "post-election" → null (fresh cycle clears collapse context)
 *  - "snap" or "no-confidence" → now (gov just collapsed at this moment)
 *  - Override via `opts.collapsedAt` if a caller needs an explicit value.
 *
 * Does NOT touch `cycle`, `seatsByParty`, `governingPartyId`,
 * `majorityThreshold`, `totalSeats`, or `noConfidenceCooldown` — those are
 * cycle-specific concerns owned by `resetParliamentaryGovernmentAfterElection`.
 */
export async function unformGovernmentAndVacatePM(
  db: Db,
  countryId: CountryId,
  now: Date,
  opts?: {
    reason?: "snap" | "no-confidence" | "post-election" | "confidence-motion-failed" | "lost-seat";
    collapsedAt?: Date | null;
  }
): Promise<void> {
  return withSessionDb(db, (tx) =>
    unformGovernmentAndVacatePMInTransaction(tx, countryId, now, opts)
  );
}

async function unformGovernmentAndVacatePMInTransaction(
  db: Db,
  countryId: CountryId,
  now: Date,
  opts?: {
    reason?: "snap" | "no-confidence" | "post-election" | "confidence-motion-failed" | "lost-seat";
    collapsedAt?: Date | null;
  }
): Promise<void> {
  const govCol = getGovernmentFormationsCollection(db);
  const existing = await govCol.findOne({ _id: countryId });
  if (!existing) return;
  const offices = await loadRuntimeCountryOffices(db, countryId);
  const execKeyVacate = offices.headOfGovernmentOfficeKey;
  if (!execKeyVacate) throw new Error("The active constitution has no head-of-government office");

  const gs = await gameStateCollection<{ _id: string; currentTurn: number }>(db).findOne({
    _id: "current",
  });
  const currentTurn = gs?.currentTurn ?? 0;

  const reason = opts?.reason ?? "snap";
  const collapsedAt =
    opts?.collapsedAt !== undefined ? opts.collapsedAt : reason === "post-election" ? null : now;

  const isJapan = countryId === (COUNTRY_CONFIGS.JP?.id ?? "JP");
  const keepCaretakerCabinet = reason === "snap" || isJapan;
  await govCol.updateOne(
    { _id: countryId },
    {
      $set: {
        status: "pending",
        pmCharacterId: null,
        pmNppId: null,
        pmName: null,
        formationType: null,
        lostMajority: false,
        coalitionId: null,
        coalitionPartyIds: null,
        confidenceAbstentionPartyIds: [],
        activeVoteId: null,
        collapsedAt,
        formedAt: null,
        formedTurn: null,
        updatedAt: now,
        // Always re-arm on vacate. Anchor-preserving semantics would break
        // the auto-snap loop (expired clock never re-armed → watcher fires
        // every turn). Matches existing NC-pass and reset-else-branch behavior.
        pmVacancyDeadlineTurn: currentTurn + PM_VACANCY_DEADLINE_TURNS,
        ...(keepCaretakerCabinet
          ? { caretaker: openCaretaker(currentTurn, existing.pmName ?? null) }
          : {}),
      },
      ...(keepCaretakerCabinet ? {} : { $unset: { caretaker: "" } }),
    }
  );

  // A motion of no confidence names a specific PM. Once the seat is vacant the
  // motion has no subject, so cancel it here — the single choke point for every
  // departure (snap, resignation, lost confidence, lost seat). Leaving it
  // active lets it resolve later against a departed PM and cancel replacement
  // appointment votes filed during the vacancy.
  await cancelActiveNoConfidenceVotes(db, countryId, now);

  // Japan's outgoing cabinet stays in post as a caretaker until a new PM is
  // confirmed (seatNewPrimeMinister calls clearCabinetOnTransition then).
  if (!isJapan) {
    // Restore former cabinet holders before the broad cleanup. The restore pass
    // reads cabinetMembers to find their character ids; running the safety-net
    // delete concurrently can erase those rows first and strand a player with a
    // null currentOffice despite a live electedOfficials seat.
    await clearCabinetOnTransition(db, countryId);
    await Promise.all([
      ukCabinetCooldownsCollection<Document>(db).deleteMany({ countryId }),
      // Extra sweep catches any position not in the country's position map.
      cabinetMembersCollection<Document>(db).deleteMany({ countryId }),
    ]);
  }

  const departingNpps = countryHasFeature("pmRequiresLowerSeat", countryId)
    ? await (
        await getNppsCollection(db)
      )
        .find({ countryId, "currentOffice.type": execKeyVacate }, { projection: { _id: 1 } })
        .toArray()
    : [];
  const clearPM = { $set: { currentOffice: null, updatedAt: now } };
  const departingPlayers = await (
    await getCharactersCollection(db)
  )
    .find(
      { countryId, "currentOffice.type": execKeyVacate },
      { projection: { party: 1, careerHistory: 1 } }
    )
    .toArray()
    .catch(() => []);
  await Promise.all([
    (await getCharactersCollection(db)).updateMany(
      { "currentOffice.type": execKeyVacate, countryId },
      clearPM
    ),
    (await getNppsCollection(db)).updateMany(
      { "currentOffice.type": execKeyVacate, countryId },
      clearPM
    ),
  ]);
  await restoreParliamentarySeats(
    db,
    countryId,
    departingPlayers.map((player) => player._id),
    departingNpps.map((npp) => npp._id),
    now
  );
  await Promise.all(
    departingPlayers.map((player) =>
      afterCommit(db, () =>
        captureOfficeTransition({
          db: unboundDb(db),
          officeType: execKeyVacate,
          transitionType: "lost",
          partyId: player.party,
          selectionMethod:
            reason === "post-election" || reason === "lost-seat" ? "election" : "removal",
          tenureTurns:
            existing.formedTurn != null
              ? Math.max(0, currentTurn - existing.formedTurn)
              : undefined,
          careerStage: player.careerHistory?.length ?? 0,
          nationId: countryId,
          turn: currentTurn,
        })
      )
    )
  );
}

/**
 * Increments cycle, recalculates seatsByParty / governingPartyId from
 * current electedOfficials for the country's lower chamber. Does NOT touch
 * `pmCharacterId`, `status`, `cabinet`, vacancy clock, or cancel any
 * active votes. Used by `runPostElectionGovernmentPhases` when the S#17
 * confidence-motion flow leaves the PM seated pending the motion's
 * resolution.
 *
 * No-op if no governmentFormations record exists.
 */
export async function updateSeatCountsOnly(db: Db, countryId: CountryId, now: Date): Promise<void> {
  const govCol = getGovernmentFormationsCollection(db);
  const existing = await govCol.findOne({ _id: countryId });
  if (!existing) return;

  const seatsByParty = await tallySeatsByParty(db, countryId);
  const governingPartyId =
    existing.status === "formed" && (existing.pmCharacterId || existing.pmNppId)
      ? (existing.governingPartyId ?? getLargestParty(seatsByParty))
      : getLargestParty(seatsByParty);
  const cycle = (existing.cycle ?? 0) + 1;

  await govCol.updateOne(
    { _id: countryId },
    { $set: { cycle, seatsByParty, governingPartyId, updatedAt: now } }
  );
}

/**
 * Auto-file a Confidence Motion for the incumbent PM after a lower-chamber
 * election resolves. Creates a pmAppointmentVotes doc with
 * `isConfidenceMotion: true`, nominee = current PM, 24h duration.
 *
 * Returns { opened: false, reason } and performs no mutation when:
 *  - No gov record exists or no sitting PM (reason: "no-incumbent")
 *  - Gov is not in "formed" status (reason: "gov-not-formed")
 *  - Incumbent is no longer a sitting MP of the lower chamber
 *    (reason: "incumbent-lost-seat")
 */
export async function openConfidenceMotionForIncumbent(
  db: Db,
  countryId: CountryId,
  now: Date
): Promise<{ opened: boolean; reason?: string; voteId?: ObjectId }> {
  const govCol = getGovernmentFormationsCollection(db);
  const gov = await govCol.findOne({ _id: countryId });

  if (!gov || !(gov.pmCharacterId || gov.pmNppId)) {
    return { opened: false, reason: "no-incumbent" };
  }
  if (gov.status !== "formed") {
    return { opened: false, reason: "gov-not-formed" };
  }

  const existingMotion = await getPMAppointmentVotesCollection(db).findOne({
    countryId,
    status: "active",
    isConfidenceMotion: true,
  });
  if (existingMotion) {
    return { opened: false, reason: "already-active" };
  }

  const offices = await loadRuntimeCountryOffices(db, countryId);
  const lowerOfficeType = offices.lowerOfficeType;

  // Verify incumbent retained a seat in the newly-elected lower chamber.
  const official = await (
    await getElectedOfficialsCollection(db)
  ).findOne({
    ...(gov.pmCharacterId ? { characterId: gov.pmCharacterId } : { nppId: gov.pmNppId }),
    officeType: lowerOfficeType,
    countryId,
  });
  if (!official) {
    return { opened: false, reason: "incumbent-lost-seat" };
  }

  const closesAt = new Date(now.getTime() + PM_VOTE_DURATION_HOURS * 3_600_000);
  const gsForTurn = await gameStateCollection<{ _id: string; currentTurn: number }>(db).findOne({
    _id: "current",
  });
  const closesOnTurn = (gsForTurn?.currentTurn ?? 0) + PM_VOTE_DURATION_HOURS;
  const voteId = new ObjectId();

  const voteDoc = {
    _id: voteId,
    countryId,
    nomineeCharacterId: gov.pmCharacterId,
    nomineeNppId: gov.pmNppId ?? null,
    nomineeMode: gov.pmCharacterId ? ("character" as const) : ("npp" as const),
    nomineeName: gov.pmName ?? "",
    nomineePartyId: official.party ?? gov.governingPartyId ?? "",
    nominatedByCharacterId: gov.pmCharacterId,
    formationType: gov.formationType ?? "majority",
    coalitionId: gov.coalitionId ?? null,
    coalitionPartyIds: gov.coalitionPartyIds ?? null,
    confidenceAbstentionPartyIds: gov.confidenceAbstentionPartyIds ?? [],
    votesFor: 0,
    votesAgainst: 0,
    votes: {} as Record<string, "aye" | "nay">,
    isConfidenceMotion: true,
    status: "active" as const,
    openedAt: now,
    closesAt,
    closesOnTurn,
    closedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  await getPMAppointmentVotesCollection(db).insertOne(voteDoc);

  const config = offices.config;
  const chamberName = config.legislature.lowerChamber.shortName;
  const pmChar = gov.pmCharacterId
    ? await (await getCharactersCollection(db)).findOne({ _id: gov.pmCharacterId })
    : null;
  if (pmChar?.userId) {
    await afterCommit(db, () =>
      createNotifications([
        {
          userId: pmChar.userId,
          title: `${config.executiveTitle} Confidence Motion`,
          message: `A post-election confidence motion has opened. ${chamberName} members will vote over the next ${PM_VOTE_DURATION_HOURS} hours on whether you remain ${config.executiveTitle}.`,
          type: "system",
          metadata: { recipientCharacterId: gov.pmCharacterId?.toString() },
        },
      ])
    );
  }
  afterCommit(db, () =>
    sendCountryGameEvent(countryId, {
      title: `${config.executiveTitle} Confidence Motion Opened`,
      description: `A post-election confidence motion is underway for **${gov.pmName}**. ${chamberName} members have ${PM_VOTE_DURATION_HOURS} hours to vote.`,
      color: DISCORD_COLORS.govFormed,
      footer: { text: "A House Divided" },
      timestamp: now.toISOString(),
    })
  ).catch(() => {});

  return { opened: true, voteId };
}

/**
 * Cancels every active VONC for the given country. Safe to call on countries
 * that never create VONC docs (e.g. US) — naturally no-ops. Returns count.
 */
export async function cancelActiveNoConfidenceVotes(
  db: Db,
  countryId: CountryId,
  now: Date
): Promise<number> {
  const result = await getNoConfidenceVotesCollection(db).updateMany(
    { countryId, status: "active" },
    { $set: { status: "cancelled", closedAt: now, updatedAt: now } }
  );
  return result.modifiedCount;
}

/**
 * Non-terminal bill statuses that are cleared when the lower chamber
 * dissolves. Explicitly excludes `enrolled` and `cabinet_review` — those
 * are "past the lower chamber" and survive dissolution.
 *
 * Exported because `mergeCountry` composes its whole-country lapse list from
 * this one (plus the past-the-chamber statuses a COUNTRY dissolution also
 * overtakes) — one taxonomy, not two hand-maintained copies.
 */
export const LOWER_CHAMBER_FAIL_STATUSES: BillStatus[] = [
  "proposed",
  "active",
  "passed_origin",
  "active_other",
  "active_both",
  "override_shugiin",
  "veto_override",
  "vetoed",
];

/**
 * Fails in-progress bills whose `currentChamber` equals the country's
 * lower-chamber key. Bills currently in the upper chamber (US Senate,
 * UK Lords, JP Sangiin), in JP cabinet_review, or enrolled are preserved.
 * Returns number of bills failed.
 */
export async function failInProgressBills(
  db: Db,
  countryId: CountryId,
  now: Date
): Promise<number> {
  const offices = await loadRuntimeCountryOffices(db, countryId);
  const lowerChamberKey = offices.config.legislature.lowerChamber.key;
  if (!lowerChamberKey) return 0;

  const telemetryBills = await billsCollection(db)
    .find(
      { countryId, currentChamber: lowerChamberKey, status: { $in: LOWER_CHAMBER_FAIL_STATUSES } },
      { projection: { status: 1, category: 1, "provisions.type": 1 } }
    )
    .toArray()
    .catch(() => []);
  const result = await billsCollection<Document>(db).updateMany(
    {
      countryId,
      currentChamber: lowerChamberKey,
      status: { $in: LOWER_CHAMBER_FAIL_STATUSES },
    },
    { $set: { status: "failed", failedAt: now, updatedAt: now } }
  );
  if (result.modifiedCount > 0 && telemetryBills.length > 0) {
    const [committed, gameState] = await Promise.all([
      billsCollection(db)
        .find(
          { _id: { $in: telemetryBills.map((bill) => bill._id) }, status: "failed", failedAt: now },
          { projection: { _id: 1 } }
        )
        .toArray()
        .catch(() => []),
      gameStateCollection<{ _id: string; currentTurn?: number }>(db)
        .findOne({ _id: "current" }, { projection: { currentTurn: 1 } })
        .catch(() => null),
    ]);
    const committedIds = new Set(committed.map((bill) => bill._id.toString()));
    await Promise.all(
      telemetryBills
        .filter((bill) => committedIds.has(bill._id.toString()))
        .map((bill) =>
          captureBillStatusChanged({
            db,
            billId: bill._id.toString(),
            fromStatus: bill.status,
            toStatus: "failed",
            scope: "national",
            chamber: lowerChamberKey,
            category: bill.category,
            provisionFamily: bill.provisions?.[0]?.type,
            nationId: countryId,
            turn: gameState?.currentTurn ?? 0,
          })
        )
    );
  }

  return result.modifiedCount;
}

// ---------------------------------------------------------------------------
// Utility: Get all parliamentary country IDs
// ---------------------------------------------------------------------------

/** Returns all active/beta/coming-soon parliamentary country IDs. */
export function getParliamentaryCountryIds(preset?: string): CountryId[] {
  return (Object.keys(COUNTRY_CONFIGS) as CountryId[]).filter((id) => {
    const config = getCountryConfig(id, preset);
    return (
      isParliamentarySystem(config) ||
      (config.governmentType === "presidential" &&
        config.electionSystems.headOfGovernment === "parliamentary" &&
        getHeadOfGovernmentOfficeKey(id, preset) !== getExecutiveOfficeKey(id, preset))
    );
  });
}

/**
 * Mirror a formed government's `governingPartyId` onto
 * `countryState.rulingPartyId` so the country record reflects who governs.
 *
 * `governingPartyId` is the ruling party's sequentialId as a string;
 * `rulingPartyId` is the numeric sequentialId. Idempotent: only writes on a
 * `formed` government with a numeric governingPartyId, and only when the value
 * changed. Non-numeric ids ("independent") are skipped.
 *
 * Excludes one-party states: there `rulingPartyId` is authoritative and is
 * mutated by leadership flows, so driving it from governmentFormations each
 * turn would revert legitimate changes.
 *
 * Runs every turn, so existing worlds self-heal without a migration.
 */
export async function syncRulingPartyIdFromFormedGovernment(
  db: Db,
  countryId: CountryId
): Promise<void> {
  const runtime = await getCountryState(db, countryId);
  if (runtime.governmentType === "onePartyState") return;
  const gov = await getGovernmentFormationsCollection(db).findOne({ _id: countryId });
  if (!gov || gov.status !== "formed") return;
  const seqId = Number(gov.governingPartyId);
  if (!Number.isInteger(seqId)) return; // skip "independent"/non-numeric
  if (runtime.rulingPartyId === seqId) return;
  await updateCountryState(db, countryId, { rulingPartyId: seqId });
}
