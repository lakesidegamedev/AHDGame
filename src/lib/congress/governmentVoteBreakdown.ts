import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { ObjectId } from "mongodb";
import type { Db } from "@/lib/mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { buildVotesByParty, type VoteByParty } from "@/lib/congress/billVoting";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";

export type { VoteByParty };

/**
 * Resolve lower-chamber voter keys (character ObjectId strings and `npp_${id}`)
 * to party slugs and seat weights. Used for PM appointment, no-confidence, and
 * US leadership elections.
 */
export async function buildVoterPartyAndWeightMaps(
  db: Db,
  countryId: CountryId,
  // A single chamber officeType, or several for joint-sitting votes (RU
  // head-of-state appointment spans both Supreme Soviet chambers).
  lowerChamberKey: string | string[],
  voteKeys: string[]
): Promise<{ voterPartyMap: Map<string, string>; weightMap: Map<string, number> }> {
  const voterPartyMap = new Map<string, string>();
  const weightMap = new Map<string, number>();

  if (voteKeys.length === 0) {
    return { voterPartyMap, weightMap };
  }

  const charIdStrs = voteKeys.filter((k) => ObjectId.isValid(k));
  const nppIdStrs = voteKeys
    .filter((k) => k.startsWith("npp_"))
    .map((k) => k.slice(4))
    .filter((id) => ObjectId.isValid(id));

  const charOids = charIdStrs.map((id) => new ObjectId(id));
  const nppOids = nppIdStrs.map((id) => new ObjectId(id));

  const [characters, npps] = await Promise.all([
    charOids.length > 0
      ? charactersCollection(db)
          .find({ _id: { $in: charOids } })
          .project({ _id: 1, party: 1 })
          .toArray()
      : [],
    nppOids.length > 0
      ? nppsCollection(db)
          .find({ _id: { $in: nppOids } })
          .project({ _id: 1, party: 1 })
          .toArray()
      : [],
  ]);

  for (const c of characters) {
    voterPartyMap.set(c._id.toString(), c.party ?? "independent");
  }
  for (const n of npps) {
    voterPartyMap.set(`npp_${n._id.toString()}`, n.party ?? "independent");
  }

  const orClauses: object[] = [];
  if (charOids.length > 0) {
    orClauses.push({ characterId: { $in: charOids } });
  }
  if (nppOids.length > 0) {
    orClauses.push({ nppId: { $in: nppOids }, isNPP: true });
  }

  const officials =
    orClauses.length > 0
      ? await electedOfficialsCollection(db)
          .find({
            $and: [officialsCountryScope(countryId)],
            officeType: Array.isArray(lowerChamberKey) ? { $in: lowerChamberKey } : lowerChamberKey,
            $or: orClauses,
          })
          .project({ characterId: 1, nppId: 1, isNPP: 1, seatsHeld: 1 })
          .toArray()
      : [];

  for (const o of officials) {
    const w = o.seatsHeld ?? 1;
    if (o.characterId) {
      weightMap.set(o.characterId.toString(), w);
    }
    if (o.nppId && o.isNPP) {
      weightMap.set(`npp_${o.nppId.toString()}`, w);
    }
  }

  return { voterPartyMap, weightMap };
}

export interface ParliamentaryGovernmentTally {
  votesFor: number;
  votesAgainst: number;
  voteByParty: VoteByParty[];
}

/**
 * Single source of truth for a PM-appointment / no-confidence tally. Recomputes
 * the seat-weighted aye/nay totals AND the per-party breakdown from the same
 * scoped votes map, so the headline number and the breakdown can never diverge.
 *
 * A vote-map key absent from `weightMap` holds no current seat in the country's
 * lower chamber (a de-seated member or a cross-country leak) and is excluded —
 * this caps any total at the chamber's current seat count.
 */
export async function computeParliamentaryGovernmentTally(
  db: Db,
  countryId: CountryId,
  // Single chamber officeType, or several for joint-sitting votes (RU HoS).
  lowerChamberKey: string | string[],
  votes: Record<string, "aye" | "nay"> | undefined
): Promise<ParliamentaryGovernmentTally> {
  if (!votes || Object.keys(votes).length === 0) {
    return { votesFor: 0, votesAgainst: 0, voteByParty: [] };
  }

  const parties = await politicalPartiesCollection(db).find({ countryId }).toArray();
  const partyMap = new Map(parties.map((p) => [String(p.sequentialId), p]));

  const keys = Object.keys(votes);
  const { voterPartyMap, weightMap } = await buildVoterPartyAndWeightMaps(
    db,
    countryId,
    lowerChamberKey,
    keys
  );

  const asBillVotes: Record<string, "for" | "against" | "abstain"> = {};
  for (const [k, v] of Object.entries(votes)) {
    if (!weightMap.has(k)) continue; // stale / cross-country voter — excluded
    asBillVotes[k] = v === "aye" ? "for" : "against";
  }

  const voteByParty = buildVotesByParty(asBillVotes, voterPartyMap, partyMap, weightMap);
  let votesFor = 0;
  let votesAgainst = 0;
  for (const p of voteByParty) {
    votesFor += p.for;
    votesAgainst += p.against;
  }
  return { votesFor, votesAgainst, voteByParty };
}

export interface CabinetNominationTally {
  votesFor: number;
  votesAgainst: number;
  votesAbstain: number;
  houseVotesFor?: number;
  houseVotesAgainst?: number;
  houseVotesAbstain?: number;
}

/**
 * Seat-weighted cabinet-nomination tally (US Senate advice & consent). Votes
 * use "for" | "against" | "abstain". Keys with no current senate seat in the
 * given country are excluded, so the total can never exceed the chamber size
 * and cross-country / de-seated NPP keys carry no weight.
 *
 * For VP nominations, also computes House tally if houseVotes are provided.
 */
export async function computeCabinetNominationTally(
  db: Db,
  countryId: CountryId,
  votes: Record<string, "for" | "against" | "abstain"> | undefined,
  houseVotes?: Record<string, "for" | "against" | "abstain"> | undefined
): Promise<CabinetNominationTally> {
  if (!votes || Object.keys(votes).length === 0) {
    return { votesFor: 0, votesAgainst: 0, votesAbstain: 0 };
  }
  const keys = Object.keys(votes);
  const { weightMap } = await buildVoterPartyAndWeightMaps(db, countryId, "senate", keys);
  let votesFor = 0;
  let votesAgainst = 0;
  let votesAbstain = 0;
  for (const [k, v] of Object.entries(votes)) {
    const w = weightMap.get(k);
    if (w == null) continue; // stale / cross-country voter — excluded
    if (v === "for") votesFor += w;
    else if (v === "against") votesAgainst += w;
    else votesAbstain += w;
  }

  // House tally for VP nominations
  let houseVotesFor: number | undefined;
  let houseVotesAgainst: number | undefined;
  let houseVotesAbstain: number | undefined;
  if (houseVotes && Object.keys(houseVotes).length > 0) {
    const houseKeys = Object.keys(houseVotes);
    const { weightMap: houseWeightMap } = await buildVoterPartyAndWeightMaps(
      db,
      countryId,
      "house",
      houseKeys
    );
    houseVotesFor = 0;
    houseVotesAgainst = 0;
    houseVotesAbstain = 0;
    for (const [k, v] of Object.entries(houseVotes)) {
      const w = houseWeightMap.get(k);
      if (w == null) continue;
      if (v === "for") houseVotesFor += w;
      else if (v === "against") houseVotesAgainst += w;
      else houseVotesAbstain += w;
    }
  }

  return {
    votesFor,
    votesAgainst,
    votesAbstain,
    houseVotesFor,
    houseVotesAgainst,
    houseVotesAbstain,
  };
}

export interface CabinetNominationVoter {
  id: string;
  name: string;
  party: string;
  partyName: string;
  partyColor: string;
  vote: "for" | "against" | "abstain";
  isNPP: boolean;
  seatsHeld: number;
  sequentialId?: number;
}

export interface CabinetNominationBreakdown {
  voteByParty: VoteByParty[];
  voters: CabinetNominationVoter[];
}

/**
 * Per-party and individual voter breakdown for a cabinet nomination.
 * When `activeOnly` is true, restricts to current Senate seat-holders
 * (matching the active tally); for closed nominations, falls back to weight 1
 * for any historical voter who has since left the Senate.
 */
export async function computeCabinetNominationBreakdown(
  db: Db,
  countryId: CountryId,
  votes: Record<string, "for" | "against" | "abstain"> | undefined,
  activeOnly: boolean
): Promise<CabinetNominationBreakdown> {
  if (!votes || Object.keys(votes).length === 0) {
    return { voteByParty: [], voters: [] };
  }

  const keys = Object.keys(votes);
  const charIdStrs = keys.filter((k) => ObjectId.isValid(k));
  const nppIdStrs = keys
    .filter((k) => k.startsWith("npp_"))
    .map((k) => k.slice(4))
    .filter((id) => ObjectId.isValid(id));
  const charOids = charIdStrs.map((id) => new ObjectId(id));
  const nppOids = nppIdStrs.map((id) => new ObjectId(id));

  const [parties, characters, npps, { voterPartyMap, weightMap }] = await Promise.all([
    politicalPartiesCollection(db).find({ countryId }).toArray(),
    charOids.length > 0
      ? charactersCollection(db)
          .find({ _id: { $in: charOids } })
          .project({ _id: 1, name: 1, party: 1, sequentialId: 1 })
          .toArray()
      : [],
    nppOids.length > 0
      ? nppsCollection(db)
          .find({ _id: { $in: nppOids } })
          .project({ _id: 1, name: 1, party: 1 })
          .toArray()
      : [],
    buildVoterPartyAndWeightMaps(db, countryId, "senate", keys),
  ]);

  const partyMap = new Map(parties.map((p) => [String(p.sequentialId), p]));
  const charMap = new Map(characters.map((c) => [c._id.toString(), c]));
  const nppMap = new Map(npps.map((n) => [`npp_${n._id.toString()}`, n]));

  const scopedVotes: Record<string, "for" | "against" | "abstain"> = {};
  const effectiveWeightMap = new Map<string, number>();
  const voters: CabinetNominationVoter[] = [];

  for (const [k, v] of Object.entries(votes)) {
    const liveWeight = weightMap.get(k);
    if (activeOnly && liveWeight == null) continue;
    const seatsHeld = liveWeight ?? 1;

    const isNPP = k.startsWith("npp_");
    const char = isNPP ? undefined : charMap.get(k);
    const npp = isNPP ? nppMap.get(k) : undefined;
    if (!char && !npp) continue;

    scopedVotes[k] = v;
    effectiveWeightMap.set(k, seatsHeld);

    const partySlug = voterPartyMap.get(k) ?? "independent";
    const partyDoc = partyMap.get(partySlug);
    voters.push({
      id: isNPP ? k.slice(4) : k,
      name: (isNPP ? npp?.name : char?.name) ?? "Unknown",
      party: partySlug,
      partyName: partyDoc?.name ?? partySlug,
      partyColor: partyDoc?.color ?? "#6b7280",
      vote: v,
      isNPP,
      seatsHeld,
      ...(char?.sequentialId !== undefined ? { sequentialId: char.sequentialId } : {}),
    });
  }

  const voteByParty = buildVotesByParty(scopedVotes, voterPartyMap, partyMap, effectiveWeightMap);
  return { voteByParty, voters };
}

/** Compute many cabinet tallies after one seat-map load per chamber. */
export async function computeCabinetNominationTallies(
  db: Db,
  countryId: CountryId,
  nominations: readonly {
    _id: ObjectId;
    votes?: Record<string, "for" | "against" | "abstain">;
    houseVotes?: Record<string, "for" | "against" | "abstain">;
  }[]
): Promise<Map<string, CabinetNominationTally>> {
  const senateKeys = [...new Set(nominations.flatMap((n) => Object.keys(n.votes ?? {})))];
  const houseKeys = [...new Set(nominations.flatMap((n) => Object.keys(n.houseVotes ?? {})))];
  const [senate, house] = await Promise.all([
    buildVoterPartyAndWeightMaps(db, countryId, "senate", senateKeys),
    buildVoterPartyAndWeightMaps(db, countryId, "house", houseKeys),
  ]);

  const tallyVotes = (
    votes: Record<string, "for" | "against" | "abstain"> | undefined,
    weightMap: ReadonlyMap<string, number>
  ) => {
    const tally = { votesFor: 0, votesAgainst: 0, votesAbstain: 0 };
    for (const [voterId, vote] of Object.entries(votes ?? {})) {
      const weight = weightMap.get(voterId);
      if (weight == null) continue;
      if (vote === "for") tally.votesFor += weight;
      else if (vote === "against") tally.votesAgainst += weight;
      else tally.votesAbstain += weight;
    }
    return tally;
  };

  return new Map(
    nominations.map((nomination) => {
      const tally = tallyVotes(nomination.votes, senate.weightMap);
      const houseTally = tallyVotes(nomination.houseVotes, house.weightMap);
      const hasHouseVotes =
        Object.keys(nomination.votes ?? {}).length > 0 &&
        Object.keys(nomination.houseVotes ?? {}).length > 0;
      return [
        nomination._id.toString(),
        {
          ...tally,
          ...(hasHouseVotes
            ? {
                houseVotesFor: houseTally.votesFor,
                houseVotesAgainst: houseTally.votesAgainst,
                houseVotesAbstain: houseTally.votesAbstain,
              }
            : {}),
        },
      ];
    })
  );
}

/**
 * Single source of truth for a US House / Senate leadership election tally
 * (Speaker, Majority/Minority Leader, etc.). Tallies are **seat-weighted** via
 * `seatsHeld` so multi-seat members (redistricting / aggregated NPP blocs)
 * contribute their full chamber weight — matching bill votes and the "N seats ·
 * plurality wins" leadership UI.
 *
 * Votes are scoped to current chamber seat-holders: a key absent from the seat
 * map is a de-seated or cross-country voter and is excluded.
 */
export async function computeCongressLeadershipTally(
  db: Db,
  officeType: "house" | "senate",
  votes: Record<string, "for" | "against"> | undefined
): Promise<ParliamentaryGovernmentTally> {
  if (!votes || Object.keys(votes).length === 0) {
    return { votesFor: 0, votesAgainst: 0, voteByParty: [] };
  }

  const parties = await politicalPartiesCollection(db).find({ countryId: "US" }).toArray();
  const partyMap = new Map(parties.map((p) => [String(p.sequentialId), p]));

  const keys = Object.keys(votes);
  const { voterPartyMap, weightMap } = await buildVoterPartyAndWeightMaps(
    db,
    "US",
    officeType,
    keys
  );

  const scopedVotes: Record<string, "for" | "against" | "abstain"> = {};
  for (const [k, v] of Object.entries(votes)) {
    if (!weightMap.has(k)) continue; // stale / cross-country voter — excluded
    scopedVotes[k] = v;
  }

  const voteByParty = buildVotesByParty(scopedVotes, voterPartyMap, partyMap, weightMap);
  let votesFor = 0;
  let votesAgainst = 0;
  for (const p of voteByParty) {
    votesFor += p.for;
    votesAgainst += p.against;
  }
  return { votesFor, votesAgainst, voteByParty };
}
