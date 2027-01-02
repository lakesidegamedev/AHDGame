import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { CongressionalDistrict } from "@/lib/db/types/congressionalDistrict";
import { congressionalDistrictsCollection } from "@/lib/db/repositories/congressionalDistricts";
import { redistrictLedgerCollection } from "@/lib/db/repositories/redistrictLedger";
import { computeRedistrictCaps } from "@/lib/redistricting/caps";
import { computeEfficiencyGap } from "@/lib/redistricting/legality";

const BACKLASH_BASE = 0.03;
const BACKLASH_CAP = 0.08;
const BACKLASH_SLOPE = 0.25;

const MAP_BACKLASH_ELECTION_TYPES = new Set([
  "house",
  "governor",
  "special_governor",
  "stateSenate",
]);

export function isUnfairMapBacklashEligibleType(electionType: string): boolean {
  return MAP_BACKLASH_ELECTION_TYPES.has(electionType);
}

/**
 * Pure opposition backlash boost in states with an unfair congressional map:
 * when the current efficiency gap breaches the legal ceiling and a map-drawing
 * party is recorded, opposition parties receive a bounded mobilization boost
 * while the map-drawing party stays neutral (no artificial turnout crash).
 */
export function computeUnfairMapBacklash(args: {
  efficiencyGap: number;
  ceiling: number;
  drawnByParty: string | null | undefined;
  partyIdsInRace: ReadonlySet<string>;
  gerrymanderToleranceMult?: number;
}): Map<string, number> {
  const modifiers = new Map<string, number>();
  if (!args.drawnByParty) return modifiers;
  const mult =
    typeof args.gerrymanderToleranceMult === "number" &&
    Number.isFinite(args.gerrymanderToleranceMult)
      ? args.gerrymanderToleranceMult
      : 1;
  const effectiveCeiling =
    mult === 1 ? args.ceiling : Math.max(0.05, Math.min(0.5, args.ceiling * mult));
  if (!(args.efficiencyGap > effectiveCeiling)) return modifiers;

  const over = args.efficiencyGap - effectiveCeiling;
  const boost = 1 + Math.min(BACKLASH_CAP, BACKLASH_BASE + over * BACKLASH_SLOPE);
  for (const partyId of args.partyIdsInRace) {
    if (partyId !== args.drawnByParty) {
      modifiers.set(partyId, boost);
    }
  }
  return modifiers;
}

export interface StateUnfairMapInfo {
  efficiencyGap: number;
  ceiling: number;
  drawnByParty: string | null;
}

/**
 * Load a state's live district map fairness status and the party that drew it.
 * Returns null when the country/state uses no district maps.
 */
export async function loadStateUnfairMapInfo(
  db: Db,
  countryId: CountryId,
  stateId: string,
  gerrymanderToleranceMult = 1
): Promise<StateUnfairMapInfo | null> {
  const distCol = congressionalDistrictsCollection(db);
  const ledgerCol = redistrictLedgerCollection(db);
  if (typeof distCol.find !== "function" || typeof ledgerCol.findOne !== "function") {
    return null;
  }

  const districts = (await distCol
    .find({ countryId, stateId } as Partial<CongressionalDistrict>)
    .toArray()) as CongressionalDistrict[];
  if (districts.length === 0) return null;

  const [caps, latestLedger] = await Promise.all([
    computeRedistrictCaps(db, countryId, stateId, districts.length, gerrymanderToleranceMult),
    ledgerCol.findOne(
      { countryId, stateId },
      { sort: { createdAt: -1 }, projection: { actorParty: 1 } }
    ),
  ]);

  const efficiencyGap = computeEfficiencyGap(districts.map((d) => d.squares));
  return {
    efficiencyGap,
    ceiling: caps.efficiencyGapCeiling,
    drawnByParty: latestLedger?.actorParty ?? null,
  };
}
