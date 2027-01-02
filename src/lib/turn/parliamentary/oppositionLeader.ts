/**
 * Leader of the Opposition. resolveOppositionLeader picks the largest
 * opposition party or coalition with a leader who can represent it.
 */
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { PoliticalParty } from "@/lib/db/types";
import type { Coalition } from "@/lib/db/types/coalition";
import type { CountryId } from "@/lib/constants/countries";
import { getElectedOfficialsCollection } from "@/lib/db/collections/electedOfficials";
import { getNppsCollection } from "@/lib/db/collections/npps";
import { coalitionsCollection } from "@/lib/db/repositories/coalitions";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { selectNppOppositionLeader } from "@/lib/parliament/rules/nppOpposition";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { getLowerChamberOfficeType } from "@/lib/legislature/chamberOfficeType";
import { getLargestParty, sumPartySeats } from "./rules/seats";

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

  // Which parties are excluded from opposition consideration. When a government
  // has formed, that's the governing party plus any coalition partners. When no
  // government has formed yet (govPartyIds empty — e.g. a pending formation with
  // no coalition), the plurality winner is the presumptive majority that the UI
  // header surfaces as the "Majority Party", so the Opposition Leader is the
  // chair of the largest *other* party. Without this, the plurality winner's own
  // chair would be wrongly returned as the Opposition Leader.
  const pluralityPartyId = getLargestParty(seatsByParty);
  const excludedPartyIds =
    govPartyIds.size > 0
      ? govPartyIds
      : options?.noGoverningParty
        ? new Set<string>()
        : new Set(pluralityPartyId ? [pluralityPartyId] : []);

  // Single opposition parties. Pick the seated chair when filled, otherwise
  // fall back to the vice-chair acting as chair.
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
    const members = await (
      await getElectedOfficialsCollection(db)
    )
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
