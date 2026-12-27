import type { Db } from "mongodb";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { PoliticalParty } from "@/lib/db/types/party";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { UK_REGIONS } from "@/lib/countries/uk/data/ukRegionDirectory";
import { getLowerChamberOfficeType } from "@/lib/legislature/chamberOfficeType";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";

export interface MapHouseState {
  leadingParty: string;
  leadColor: string;
  seats: number;
  total: number;
  tooltip: string[];
}

const VACANT_COLOR = "#334155";
const DEFAULT_COLORS: Record<string, string> = {
  democrat: "#3B82F6",
  republican: "#EF4444",
  independent: "#9CA3AF",
  LAB: "#E4003B",
  CON: "#0087DC",
  LD: "#FAA61A",
  SNP: "#FFF95D",
  PC: "#3F8428",
  GREEN: "#02A95B",
  REF: "#12B6CF",
};

function partyColor(partyId: string, storedColor?: string): string {
  return DEFAULT_COLORS[partyId] ?? storedColor ?? "#8B5CF6";
}

function tiedPartyNames(
  sorted: [string, number][],
  topSeats: number,
  partyNameMap: Map<string, string>
): string {
  const names = sorted
    .filter(([, seats]) => seats === topSeats)
    .map(([partyId]) => partyNameMap.get(partyId) ?? partyId)
    .sort();
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}

export async function computeHouseMap(
  db: Db,
  countryId: CountryId,
  preloaded?: {
    parties?: Pick<PoliticalParty, "sequentialId" | "name" | "color">[];
    officials?: ElectedOfficial[];
  }
): Promise<Record<string, MapHouseState>> {
  const officeType = getLowerChamberOfficeType(countryId);
  const countryFilter =
    countryId === COUNTRY_CONFIGS.US.id
      ? { $or: [{ countryId }, { countryId: { $exists: false } }] }
      : { countryId };
  const [parties, allReps] = await Promise.all([
    preloaded?.parties
      ? Promise.resolve(preloaded.parties)
      : politicalPartiesCollection(db)
          .find({ countryId }, { projection: { sequentialId: 1, name: 1, color: 1 } })
          .toArray(),
    preloaded?.officials
      ? Promise.resolve(preloaded.officials.filter((o) => o.officeType === officeType))
      : electedOfficialsCollection(db)
          .find(
            { officeType, ...countryFilter },
            { projection: { state: 1, party: 1, seatsHeld: 1, countryId: 1 } }
          )
          .toArray(),
  ]);
  // Filter to correct country using countryId field
  const reps = allReps.filter((r) => r.state && (r.countryId ?? "US") === countryId);

  const partyColorMap = new Map(
    parties.map((p) => [String(p.sequentialId), partyColor(String(p.sequentialId), p.color)])
  );
  const partyNameMap = new Map(parties.map((p) => [String(p.sequentialId), p.name]));

  if (countryId === COUNTRY_CONFIGS.UK.id) {
    return buildCommonsUK(reps, partyColorMap, partyNameMap);
  }
  return buildHouseOrCommons(reps, partyColorMap, partyNameMap);
}

export function buildHouseOrCommons(
  reps: ElectedOfficial[],
  partyColorMap: Map<string, string>,
  partyNameMap: Map<string, string>
): Record<string, MapHouseState> {
  const byState = new Map<string, ElectedOfficial[]>();
  for (const r of reps) {
    if (!r.state) continue;
    const list = byState.get(r.state) ?? [];
    list.push(r);
    byState.set(r.state, list);
  }
  const result: Record<string, MapHouseState> = {};
  for (const [stateId, list] of byState.entries()) {
    const seatsByParty = new Map<string, number>();
    let total = 0;
    for (const r of list) {
      const seats = r.seatsHeld ?? 1;
      const pId = r.party ?? "independent";
      seatsByParty.set(pId, (seatsByParty.get(pId) ?? 0) + seats);
      total += seats;
    }
    if (total === 0) continue;
    const sorted = [...seatsByParty.entries()].sort((a, b) => b[1] - a[1]);
    const [topParty, topSeats] = sorted[0];
    const runnerUp = sorted[1]?.[1] ?? 0;
    const tied = runnerUp === topSeats;
    const name = partyNameMap.get(topParty) ?? topParty;
    result[stateId] = {
      leadingParty: tied ? "" : topParty,
      leadColor: tied ? VACANT_COLOR : (partyColorMap.get(topParty) ?? partyColor(topParty)),
      seats: topSeats,
      total,
      tooltip: [
        tied
          ? `Tied delegation: ${tiedPartyNames(sorted, topSeats, partyNameMap)} at ${topSeats} seats`
          : `${name}: ${topSeats} / ${total} seats`,
        ...(!tied && runnerUp > 0 ? [`Lead: +${topSeats - runnerUp}`] : []),
        ...sorted.map(([pId, s]) => `${partyNameMap.get(pId) ?? pId}: ${s}`),
      ],
    };
  }
  return result;
}

function buildCommonsUK(
  mps: ElectedOfficial[],
  partyColorMap: Map<string, string>,
  partyNameMap: Map<string, string>
): Record<string, MapHouseState> {
  const byState = new Map<string, ElectedOfficial[]>();
  for (const mp of mps) {
    if (!mp.state) continue;
    const list = byState.get(mp.state) ?? [];
    list.push(mp);
    byState.set(mp.state, list);
  }
  const result: Record<string, MapHouseState> = {};
  for (const region of UK_REGIONS) {
    const stateId = region.id;
    const list = byState.get(stateId) ?? [];
    const seatsByParty = new Map<string, number>();
    let total = 0;
    for (const r of list) {
      const seats = r.seatsHeld ?? 1;
      const pId = r.party ?? "independent";
      seatsByParty.set(pId, (seatsByParty.get(pId) ?? 0) + seats);
      total += seats;
    }
    const regionName = region.name;
    const totalConst = region.constituencies;
    if (total === 0) {
      result[region.id] = {
        leadingParty: "",
        leadColor: VACANT_COLOR,
        seats: 0,
        total: totalConst,
        tooltip: [regionName, `${totalConst} constituencies`, "No MPs elected yet"],
      };
      continue;
    }
    const sorted = [...seatsByParty.entries()].sort((a, b) => b[1] - a[1]);
    const [topParty, topSeats] = sorted[0];
    const runnerUp = sorted[1]?.[1] ?? 0;
    const tied = runnerUp === topSeats;
    const name = partyNameMap.get(topParty) ?? topParty;
    result[region.id] = {
      leadingParty: tied ? "" : topParty,
      leadColor: tied ? VACANT_COLOR : (partyColorMap.get(topParty) ?? partyColor(topParty)),
      seats: topSeats,
      total,
      tooltip: [
        regionName,
        tied
          ? `Tied delegation: ${tiedPartyNames(sorted, topSeats, partyNameMap)} at ${topSeats} MPs`
          : `${name}: ${topSeats} / ${total} MPs`,
        ...(!tied && runnerUp > 0 ? [`Lead: +${topSeats - runnerUp}`] : []),
        ...sorted.map(([pId, s]) => `${partyNameMap.get(pId) ?? pId}: ${s}`),
      ],
    };
  }
  return result;
}
