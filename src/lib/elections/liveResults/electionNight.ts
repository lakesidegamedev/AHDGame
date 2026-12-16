/**
 * Shared election-night helpers for the Commons, US House, Bundestag, and other chambers.
 *
 * Single entry point for:
 *  - which race types get a national board
 *  - picking an anchor election on a country elections page
 *  - chamber titles / majority style
 *  - building the national seat aggregation (used by the results API)
 *
 * Display math (unit calls, final-hour drip, projection kind) lives in
 * `computeResults.ts`; this module is the election-night façade both the
 * `/elections/[id]/results` page and country-list embeds should go through.
 */
import type { Db } from "mongodb";
import type { Election } from "@/lib/db/types/election";
import type { ElectionVoteTally } from "@/lib/db/types/voteTally";
import { resolveOfficeKeyForElectionType } from "@/lib/elections/officeResolution";
import { computeSeatEstimates } from "@/lib/elections/buildPollingData";
import { resolvedSeatsEstimate } from "@/lib/elections/resolvedSeatsEstimate";
import {
  CHAMBER_LABELS,
  NATIONAL_AGGREGATION_TYPES,
  computeFinalHour,
  computeNationalProjection,
  seatAllocationGap,
  unitRevealOffset,
  type FinalHourInput,
} from "./computeResults";
import { electionNightStyle, majorityThreshold } from "./electionNightChrome";
import type { NationalParty, NationalRegion, NationalResults } from "./types";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";

export {
  CHAMBER_LABELS,
  NATIONAL_AGGREGATION_TYPES,
  WESTMINSTER_STYLE_TYPES,
  computeNationalProjection,
} from "./computeResults";

// Anchor picking and titles live in `electionNightChrome` so a list page can
// use them without this module's aggregation graph; re-exported for callers
// that already import the whole façade.
export {
  electionNightBoardState,
  electionNightStyle,
  electionNightTitle,
  isElectionNightType,
  majorityThreshold,
  pickElectionNightAnchor,
  type ElectionNightAnchorCandidate,
  type ElectionNightBoardState,
} from "./electionNightChrome";

const INDEPENDENT_COLOR = "#9CA3AF";

export interface ElectionNightPartyInfo {
  name: string;
  abbreviation: string;
  color: string;
}

async function loadRegionNames(db: Db, regionIds: string[]): Promise<Map<string, string>> {
  if (regionIds.length === 0) return new Map();
  const docs = await statesCollection<{ _id: string; name?: string }>(db)
    .find({ _id: { $in: regionIds } })
    .project<{ _id: string; name?: string }>({ name: 1 })
    .toArray();
  return new Map(docs.map((d) => [d._id, d.name ?? d._id]));
}

function partyInfo(
  map: Map<string, ElectionNightPartyInfo>,
  partyId: string
): ElectionNightPartyInfo {
  return (
    map.get(partyId) ?? {
      name: "Independent",
      abbreviation: "IND",
      color: INDEPENDENT_COLOR,
    }
  );
}

/**
 * National seat aggregation across sibling region elections of the same
 * type + cycle. Regions "declare" one by one across the final hour via
 * deterministic reveal offsets. Shared by every national multi-seat night
 * (Commons, House, Bundestag, …).
 */
export async function buildNationalElectionNight(
  db: Db,
  election: Election,
  partyMap: Map<string, ElectionNightPartyInfo>,
  clock: Omit<FinalHourInput, "status" | "endTurn"> & { windowMs?: number }
): Promise<NationalResults | null> {
  const electionType = election.electionType;
  if (!NATIONAL_AGGREGATION_TYPES.has(electionType)) return null;
  // JP Sangiin elects half the chamber per night: the other class shares the cycle but is not tonight.
  const chamberClass = election.chamberClass;

  const siblings = await electionsCollection(db)
    .find(
      {
        countryId: election.countryId,
        electionType,
        cycle: election.cycle,
        status: { $in: ["active", "upcoming", "completed", "resolved"] },
        ...(chamberClass ? { chamberClass } : {}),
      },
      {
        projection: {
          state: 1,
          totalSeats: 1,
          status: 1,
          allocationMethod: 1,
          startTurn: 1,
          primaryEndTurn: 1,
          endTurn: 1,
        },
      }
    )
    .toArray();
  if (siblings.length < 2) return null;

  const tallies = await electionVoteTalliesCollection(db)
    .find({ electionId: { $in: siblings.map((s) => s._id) } })
    .project<
      Pick<
        ElectionVoteTally,
        | "electionId"
        | "state"
        | "totalVotes"
        | "candidateParties"
        | "candidateIsNPP"
        | "seatsEstimate"
        | "finalized"
      >
    >({
      electionId: 1,
      state: 1,
      totalVotes: 1,
      candidateParties: 1,
      candidateIsNPP: 1,
      seatsEstimate: 1,
      finalized: 1,
    })
    .toArray();
  const tallyByElection = new Map(tallies.map((t) => [t.electionId.toString(), t]));

  const regionNames = await loadRegionNames(db, [...new Set(siblings.map((s) => s.state))]);

  const projectedByParty: Record<string, number> = {};
  const declaredByParty: Record<string, number> = {};
  const regions: NationalRegion[] = [];
  let regionsDeclared = 0;
  let totalSeats = 0;
  const seatBalance = { vacantSeats: 0, unallocatedSeats: 0, discrepancy: 0 };

  for (const sibling of siblings) {
    const sid = sibling._id.toString();
    const tally = tallyByElection.get(sid);
    const seats = sibling.totalSeats ?? 0;
    totalSeats += seats;

    const hasStarted =
      sibling.status !== "upcoming" &&
      (sibling.status !== "active" ||
        clock.currentTurn >= Math.max(sibling.startTurn ?? 0, sibling.primaryEndTurn ?? 0));
    const seatsByParty: Record<string, number> = {};
    if (tally && hasStarted) {
      const activeIds = new Set(Object.keys(tally.totalVotes ?? {}));
      const estimate =
        resolvedSeatsEstimate(tally, null) ??
        computeSeatEstimates(
          electionType,
          seats,
          tally as ElectionVoteTally,
          activeIds,
          election.countryId ?? "US",
          sibling.allocationMethod
        ) ??
        {};
      for (const [cid, seatCount] of Object.entries(estimate)) {
        if (seatCount <= 0) continue;
        const party = tally.candidateParties?.[cid] ?? "independent";
        seatsByParty[party] = (seatsByParty[party] ?? 0) + seatCount;
      }
    }

    const allocatedSeats = Object.values(seatsByParty).reduce((sum, count) => sum + count, 0);
    const gap = seatAllocationGap(seats, allocatedSeats);
    seatBalance.unallocatedSeats += gap.unallocatedSeats;
    seatBalance.discrepancy += gap.discrepancy;
    const finalHour = computeFinalHour(
      { ...clock, status: sibling.status, endTurn: sibling.endTurn },
      clock.windowMs
    );
    const declared =
      allocatedSeats > 0 &&
      (sibling.status === "resolved" ||
        (sibling.status === "completed" && tally?.finalized === true) ||
        (finalHour !== null && finalHour.progress >= unitRevealOffset(sid, sibling.state)));
    if (declared) regionsDeclared++;

    for (const [party, seatCount] of Object.entries(seatsByParty)) {
      projectedByParty[party] = (projectedByParty[party] ?? 0) + seatCount;
      if (declared) declaredByParty[party] = (declaredByParty[party] ?? 0) + seatCount;
    }

    regions.push({
      electionId: sid,
      name: regionNames.get(sibling.state) ?? sibling.state,
      seats,
      declared,
      seatsByParty,
    });
  }

  // Seats of the class not up tonight are already held. Classless legacy rows
  // are excluded: the turn retires them as class elections fill seats.
  const officeType = chamberClass
    ? resolveOfficeKeyForElectionType(election.countryId, electionType)
    : null;
  if (officeType) {
    const holdovers = await electedOfficialsCollection(db)
      .find(
        {
          countryId: election.countryId,
          officeType,
          chamberClass: { $exists: true, $ne: chamberClass },
        },
        { projection: { party: 1, characterId: 1, seatsHeld: 1 } }
      )
      .toArray();
    for (const o of holdovers) {
      const seats = o.seatsHeld ?? 1;
      totalSeats += seats;
      // A vacant seat counts towards the chamber but for no party.
      if (o.characterId == null && !o.party) {
        seatBalance.vacantSeats += seats;
        continue;
      }
      const party = o.party ?? "independent";
      projectedByParty[party] = (projectedByParty[party] ?? 0) + seats;
      declaredByParty[party] = (declaredByParty[party] ?? 0) + seats;
    }
  }

  const parties: NationalParty[] = Object.keys(projectedByParty)
    .map((party) => {
      const info = partyInfo(partyMap, party);
      return {
        party,
        name: info.name,
        abbreviation: info.abbreviation,
        color: info.color,
        declaredSeats: declaredByParty[party] ?? 0,
        projectedSeats: projectedByParty[party] ?? 0,
      };
    })
    .sort((a, b) => b.projectedSeats - a.projectedSeats);

  const style = electionNightStyle(electionType);
  const threshold = majorityThreshold(totalSeats);
  regions.sort((a, b) => a.name.localeCompare(b.name));

  return {
    style,
    chamberLabel: CHAMBER_LABELS[electionType] ?? "Legislature",
    totalSeats,
    majorityThreshold: threshold,
    regionsDeclared,
    totalRegions: regions.length,
    parties,
    seatBalance,
    regions,
    projection: computeNationalProjection(parties, threshold, style),
  };
}
