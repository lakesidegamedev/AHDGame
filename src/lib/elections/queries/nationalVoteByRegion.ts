import type { Db } from "mongodb";
import { regionBundleFor } from "@/lib/admin/seedDiagnostic/regionBundles";
import type { CountryId } from "@/lib/constants/countries";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { statesCollection } from "@/lib/db/repositories/states";
import { deriveGranularElectorateUnits } from "@/lib/demographics/granularElectorate";
import {
  spreadNationalVote,
  type NationalVoteCandidate,
  type RegionalVote,
} from "@/lib/elections/rules/nationalVoteByRegion";
import { isRpRegionId } from "@/lib/world/rp/rpModeManifest";

/**
 * Regional view of a nationwide presidential count. Worlds that merge a country
 * into one or a few macro-regions still show its real regions, read from the
 * same census the merged electorate was built from.
 */
export async function loadNationalVoteByRegion(
  db: Db,
  input: {
    countryId: CountryId;
    preset: string | null | undefined;
    startingYear: number | null | undefined;
    votes: Readonly<Record<string, number>>;
    candidates: readonly NationalVoteCandidate[];
  }
): Promise<RegionalVote[]> {
  if (!Object.values(input.votes).some((count) => count > 0)) return [];
  const preset = input.preset ?? DEFAULT_SEED_PRESET;
  const live = await statesCollection(db)
    .find({ countryId: input.countryId }, { projection: { _id: 1, name: 1, population: 1 } })
    .toArray();
  const merged = live.length < 2 || live.some((state) => isRpRegionId(state._id));
  const rows = merged ? (regionBundleFor(input.countryId, preset) ?? []) : live;
  return spreadNationalVote({
    votes: input.votes,
    candidates: input.candidates,
    regions: rows.map((row) => ({
      id: String(row._id),
      name: row.name,
      population: row.population ?? 0,
      groups: (
        deriveGranularElectorateUnits(
          input.countryId,
          String(row._id),
          preset,
          null,
          undefined,
          undefined,
          { year: null, startingYear: input.startingYear ?? null }
        )?.units ?? []
      ).map((unit) => ({
        populationPct: unit.share * 100,
        economicLean: unit.economicLean,
        socialLean: unit.socialLean,
        turnout: unit.turnout,
      })),
    })),
  });
}
