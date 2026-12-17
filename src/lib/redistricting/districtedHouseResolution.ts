import type { Db, AnyBulkWriteOperation } from "mongodb";
import { ObjectId } from "mongodb";
import type { CongressionalDistrict } from "@/lib/db/types/congressionalDistrict";
import type { PoliticalParty } from "@/lib/db/types/party";
import { getPartyPool, type Pool } from "./pools";
import {
  computePartyBaselines,
  computePartySeatQuotas,
  assignPartiesToDistrictsByQuota,
  assignDistrictsToNominees,
} from "./districtedResolution";
import { buildNomineesByParty, buildSeatResult } from "./districtedSeatResult";
import { getMultiSeatMinShare } from "@/lib/elections/resolution/seatAllocation";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { congressionalDistrictsCollection } from "@/lib/db/repositories/congressionalDistricts";
import { loadSubdivisionFile } from "@/lib/maps/subdivisionData";
import { freezeHouseDistrictResult, type HouseDistrictResult } from "./rules/houseResult";
import { getPartyHex } from "@/lib/utils/politics";

export interface DistrictedArgs {
  electionId?: string;
  preset?: string;
  countryId: string;
  stateId: string;
  candidateVotes: Record<string, number>;
  candidateParty: Record<string, string>;
  candidateCharacterId: Record<string, string | null>;
  /** NPP holder id per candidate; set for isNPP candidates (id in `npps`).
   *  Mutually exclusive with candidateCharacterId for a given candidate. */
  candidateNppId?: Record<string, string | null>;
  abstainingCandidates?: ReadonlySet<string>;
  primaryShares: Record<string, number> | null;
  districtBoosts?: Record<string, Record<string, number>>;
  now: Date;
  /**
   * Stamp the computed holders onto the `congressionalDistricts` docs.
   *
   * OFF by default, and only the turn resolver may turn it on. This function
   * doubles as the live "Projected Seats" projection in `enrichElection`, which
   * runs on every House race page view: with persistence unconditional, opening
   * a live race rewrote that state's sitting members from an in-progress tally.
   * The projection path also has no NPP id map, so it wrote `npps` ids into
   * `holderCharacterId` and every NPP-held seat rendered unheld.
   */
  persist?: boolean;
  preloadedDistricts?: CongressionalDistrict[];
  preloadedParties?: PoliticalParty[];
}

export interface SeatResult {
  houseDistrictResult?: HouseDistrictResult;
  isMultiSeat: boolean;
  authoritativeSeats: number;
  seatsEstimate: Record<string, number>;
  winners: [string, number][];
  losers: string[];
}

export interface DistrictedProjection {
  result: SeatResult;
  /** District index -> winning candidate id. */
  assignment: Map<number, string>;
}

export interface DistrictedProjectionInput {
  countryId: string;
  candidateVotes: Record<string, number>;
  candidateParty: Record<string, string>;
  primaryShares: Record<string, number> | null;
  districtBoosts?: Record<string, Record<string, number>>;
  districts: CongressionalDistrict[];
  parties: PoliticalParty[];
}

/**
 * Pure seat projection over already-loaded district and party records.
 *
 * Split out of {@link districtedHouseResolution} so the race page can reuse
 * the exact same engine for the votes-to-next-seat line without another
 * database round-trip per projected vote total. Returns null when the state
 * has no districts drawn.
 */
export function projectDistrictedSeats(
  input: DistrictedProjectionInput
): DistrictedProjection | null {
  const docs = input.districts;
  if (docs.length === 0) return null;

  // Build a party→pool lookup keyed by the identifier forms candidate.party may use.
  const parties = input.parties;
  const poolByKey = new Map<string, Pool>();
  for (const p of parties) {
    const pool = getPartyPool({
      economicPosition: p.economicPosition,
      pool: (p as { pool?: Pool }).pool,
    });
    poolByKey.set(String(p.sequentialId), pool);
    poolByKey.set(String(p._id), pool);
    if (p.abbreviation) poolByKey.set(p.abbreviation.toLowerCase(), pool);
    if (p.name) poolByKey.set(p.name.toLowerCase(), pool);
  }
  const partyPool: Record<string, Pool> = {};
  for (const party of new Set(Object.values(input.candidateParty))) {
    partyPool[party] = poolByKey.get(String(party)) ?? poolByKey.get(party.toLowerCase()) ?? "grey";
  }

  const baselines = computePartyBaselines(input.candidateVotes, input.candidateParty);

  // Pass 1: proportional party seat quotas from the statewide vote, then place
  // each party's quota into the districts where it is strongest (lean + boost).
  // Quotas are proportional so a statewide plurality — or a lean-invariant
  // centrist party — can no longer sweep every district; gerrymandering shifts
  // WHICH districts each party holds, not HOW MANY.
  const quotas = computePartySeatQuotas(
    baselines,
    docs.length,
    getMultiSeatMinShare("house", docs.length, input.countryId)
  );
  const districtWinners = assignPartiesToDistrictsByQuota(
    docs.map((d) => ({ index: d.index, netLean: d.netLean })),
    baselines,
    partyPool,
    quotas,
    input.districtBoosts
  );

  // Pass 2: assign nominees to won districts by primary share.
  const nomineesByParty = buildNomineesByParty(
    input.candidateParty,
    input.candidateVotes,
    input.primaryShares
  );
  const assignment = assignDistrictsToNominees(districtWinners, nomineesByParty);

  return {
    result: buildSeatResult(assignment, Object.keys(input.candidateVotes), docs.length),
    assignment,
  };
}

/**
 * Resolve a US House election per-district by shifting the statewide tally by
 * each district's square lean. Returns null when the state's congressionalDistricts
 * docs are absent (caller falls back to legacy allocateSeats). Pure unless
 * `persist` is set — see {@link DistrictedArgs.persist}.
 */
export async function districtedHouseResolution(
  db: Db,
  args: DistrictedArgs
): Promise<SeatResult | null> {
  const docs =
    args.preloadedDistricts ??
    (await congressionalDistrictsCollection(db)
      .find({ countryId: args.countryId, stateId: args.stateId } as Partial<CongressionalDistrict>)
      .toArray());
  if (docs.length === 0) return null;

  // Build a party→pool lookup keyed by the identifier forms candidate.party may use.
  const parties =
    args.preloadedParties ??
    (await politicalPartiesCollection(db)
      .find({ countryId: args.countryId } as Partial<PoliticalParty>)
      .toArray());
  const poolByKey = new Map<string, Pool>();
  for (const p of parties) {
    const pool = getPartyPool({
      economicPosition: p.economicPosition,
      pool: (p as { pool?: Pool }).pool,
    });
    poolByKey.set(String(p.sequentialId), pool);
    poolByKey.set(String(p._id), pool);
    if (p.abbreviation) poolByKey.set(p.abbreviation.toLowerCase(), pool);
    if (p.name) poolByKey.set(p.name.toLowerCase(), pool);
  }
  const partyPool: Record<string, Pool> = {};
  for (const party of new Set(Object.values(args.candidateParty))) {
    partyPool[party] = poolByKey.get(String(party)) ?? poolByKey.get(party.toLowerCase()) ?? "grey";
  }

  const projection = projectDistrictedSeats({
    countryId: args.countryId,
    candidateVotes: args.candidateVotes,
    candidateParty: args.candidateParty,
    primaryShares: args.primaryShares,
    districtBoosts: args.districtBoosts,
    districts: docs,
    parties,
  });
  if (!projection) return null;

  // Stamp holders onto the district docs. Resolution only — see `persist`.
  const docByIndex = new Map(docs.map((d) => [d.index, d]));
  const holderUpdates: AnyBulkWriteOperation<CongressionalDistrict>[] = [];
  const partyLabels = Object.fromEntries([
    ["independent", "IND"],
    ...parties.flatMap((p) => [
      [String(p._id), p.abbreviation],
      [String(p.sequentialId), p.abbreviation],
      [p.abbreviation, p.abbreviation],
    ]),
  ]);
  for (const [index, candidateId] of args.persist ? projection.assignment : []) {
    const d = docByIndex.get(index);
    if (!d) continue;
    const abstaining = args.abstainingCandidates?.has(candidateId) ?? false;
    const nppIdRaw = abstaining ? null : (args.candidateNppId?.[candidateId] ?? null);
    // NPP winners resolve against the `npps` collection, not `characters`, so
    // stamp holderNppId and leave holderCharacterId null (and vice versa).
    const charIdRaw =
      abstaining || nppIdRaw ? null : (args.candidateCharacterId[candidateId] ?? null);
    holderUpdates.push({
      updateOne: {
        filter: { _id: d._id },
        update: {
          $set: {
            holderCharacterId: charIdRaw ? new ObjectId(charIdRaw) : null,
            holderNppId: nppIdRaw ? new ObjectId(nppIdRaw) : null,
            holderParty: abstaining
              ? null
              : (partyLabels[args.candidateParty[candidateId]] ?? null),
            updatedAt: args.now,
          },
        },
      },
    });
  }

  if (args.persist && args.electionId) {
    projection.result.houseDistrictResult = freezeHouseDistrictResult({
      electionId: args.electionId,
      countryId: args.countryId,
      stateId: args.stateId,
      indices: docs.map((d) => d.index),
      assignment: projection.assignment,
      candidateParty: args.candidateParty,
      partyColors: Object.fromEntries(
        parties.map((p) => [String(p.sequentialId), getPartyHex(String(p.sequentialId), p.color)])
      ),
      partyLabels,
      geometry: await loadSubdivisionFile("congressional-districts", args.stateId, {
        preset: args.preset,
      }),
    });
  }
  if (holderUpdates.length)
    await congressionalDistrictsCollection<CongressionalDistrict>(db).bulkWrite(holderUpdates);
  return projection.result;
}
