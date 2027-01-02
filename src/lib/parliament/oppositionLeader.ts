// Shared Leader-of-the-Opposition resolution.
//
// The executive hub (ParliamentaryExecutiveHub.tsx) renders the Opposition
// Leader plaque, and the shadow-cabinet route authorizes appointments against
// the SAME signal. Both funnel through `resolveOppositionLeaderFromState` here
// so the route can never drift to a weaker check than the hub displays.

import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { Coalition } from "@/lib/db/types/coalition";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import type { ParliamentaryGovernment } from "@/lib/db/types/parliamentaryGovernment";
import { type CountryId } from "@/lib/constants/countries";
import { getLowerChamberOfficeType } from "@/lib/legislature/chamberOfficeType";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { getNppsCollection } from "@/lib/db/collections/npps";
import { coalitionsCollection } from "@/lib/db/repositories/coalitions";
import { selectNppOppositionLeader } from "@/lib/parliament/rules/nppOpposition";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { resolveGoverningPartyIdsFromDocuments } from "@/lib/government/governingPartyIds";
import { getLargestParty, sumPartySeats } from "@/lib/turn/parliamentary/rules/seats";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { parliamentaryGovernmentsCollection } from "@/lib/db/repositories/parliamentaryGovernments";

/**
 * Pick the Leader of the Opposition for a parliamentary country.
 *
 * Considers both single parties and opposition coalitions, selecting whichever
 * non-governing entity has the largest seat total and a resolvable chair.
 * Coalition seats are summed from the provided `seatsByParty` map.
 * Returns null when no opposition entity has both seats and a chair.
 */
export async function resolveOppositionLeader(
  db: Db,
  countryId: CountryId,
  seatsByParty: Record<string, number>,
  govPartyIds: Set<string>,
  partyBySeq: Map<string, PoliticalParty>,
  /** Preloaded coalition docs; when set the per-country coalition read is skipped. */
  coalitions?: ReadonlyArray<Coalition>,
  /**
   * True when the head of government belongs to no party (a presidential
   * republic with an independent President). No party is in government, so
   * every party is measured as opposition and the plurality exclusion for an
   * unformed parliament must not apply.
   */
  options?: { noGoverningParty?: boolean }
): Promise<{ chairId: ObjectId | null; nppId?: ObjectId; partyDoc: PoliticalParty | null } | null> {
  let bestSeats = 0;
  let bestChairId: ObjectId | null = null;
  let bestPartyDoc: PoliticalParty | null = null;

  const pluralityPartyId = getLargestParty(seatsByParty);
  const excludedPartyIds =
    govPartyIds.size > 0
      ? govPartyIds
      : options?.noGoverningParty
        ? new Set<string>()
        : new Set(pluralityPartyId ? [pluralityPartyId] : []);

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

  const byCountry =
    coalitions?.filter((coalition) => coalition.countryId === countryId) ??
    (await coalitionsCollection(db).find({ countryId }).toArray());

  for (const coalition of byCountry) {
    const memberIds = coalition.members.map((m) => m.partySequentialId.toString());
    if (memberIds.some((id) => excludedPartyIds.has(id))) continue;

    const coalitionSeats = sumPartySeats(seatsByParty, memberIds);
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
    const gs = await gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { preset: 1 } }
    );
    const members = await electedOfficialsCollection(db)
      .find(
        { countryId, officeType: getLowerChamberOfficeType(countryId, gs?.preset), isNPP: true },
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

export interface ResolvedOppositionLeader {
  /** Player party or coalition chair; null when a seated NPC leads the opposition. */
  chairId: ObjectId | null;
  nppId?: ObjectId;
  /** The single opposition party, or a coalition's largest member. May be null. */
  partyDoc: PoliticalParty | null;
}

/**
 * Resolve the Leader of the Opposition from already-loaded parliamentary state.
 *
 * This mirrors exactly what the executive hub does when it renders the
 * Opposition Leader plaque: union the governing bloc via
 * `resolveGoverningPartyIdsFromDocuments`, then select the largest non-governing
 * party/coalition with a chair or a supported NPC representative via `resolveOppositionLeader`.
 * Gated on a governing party existing (matching the hub's `if (govPartyId)`),
 * so a country with no formed government surfaces no Opposition Leader.
 */
export async function resolveOppositionLeaderFromState(
  db: Db,
  countryId: CountryId,
  seatsByParty: Record<string, number>,
  partyBySeq: Map<string, PoliticalParty>,
  govFormation: Pick<
    GovernmentFormation,
    "governingPartyId" | "coalitionPartyIds" | "coalitionId"
  > | null,
  parlGov: Pick<ParliamentaryGovernment, "governingPartyId"> | null,
  /** Preloaded coalition docs; when set the per-country coalition reads are skipped. */
  coalitions?: ReadonlyArray<Coalition>
): Promise<ResolvedOppositionLeader | null> {
  const govPartyId = govFormation?.governingPartyId ?? parlGov?.governingPartyId ?? null;
  if (!govPartyId) return null;

  const govPartyIds = await resolveGoverningPartyIdsFromDocuments(
    db,
    countryId,
    govFormation,
    parlGov,
    coalitions
  );
  return resolveOppositionLeader(db, countryId, seatsByParty, govPartyIds, partyBySeq, coalitions);
}

/**
 * Self-contained Opposition Leader resolution from `(db, countryId)`.
 *
 * Loads the same inputs the hub computes inline — the lower-chamber seat tally,
 * the country's party docs, and the government-formation documents — then
 * delegates to {@link resolveOppositionLeaderFromState}. Used by the
 * shadow-cabinet route, which starts from only the country code.
 */
export async function resolveOppositionLeaderForCountry(
  db: Db,
  countryId: CountryId
): Promise<ResolvedOppositionLeader | null> {
  const gameState = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { preset: 1 } }
  );
  const lowerChamberKey = getLowerChamberOfficeType(countryId, gameState?.preset);

  const [govFormation, parlGov, lowerOfficials, partyDocs] = await Promise.all([
    getGovernmentFormationsCollection(db).findOne({ _id: countryId }),
    parliamentaryGovernmentsCollection(db).findOne({ _id: countryId }),
    electedOfficialsCollection(db).find({ officeType: lowerChamberKey, countryId }).toArray(),
    politicalPartiesCollection(db).find({ countryId }).toArray(),
  ]);

  // Seat composition from the lower chamber — identical to the hub's tally.
  const seatsByParty: Record<string, number> = {};
  for (const official of lowerOfficials) {
    if (!official.party) continue;
    seatsByParty[official.party] = (seatsByParty[official.party] ?? 0) + (official.seatsHeld ?? 1);
  }

  const partyBySeq = new Map(partyDocs.map((p) => [String(p.sequentialId), p]));

  return resolveOppositionLeaderFromState(
    db,
    countryId,
    seatsByParty,
    partyBySeq,
    govFormation,
    parlGov
  );
}
