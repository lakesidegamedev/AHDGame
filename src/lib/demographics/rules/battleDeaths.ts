/**
 * Soldiers killed in battle leave the population of the country that sent them.
 * The whole reported loss is counted as dead, because that is what the battle report
 * and the war record already call it, so the two figures agree.
 */
import { totalPopulation, type AgeSexVector } from "@/lib/demographics/cohortVector";

/** Ages a country can call up, matching the widest band conscription allows. */
export const SERVICE_AGE_MIN = 18;
export const SERVICE_AGE_MAX = 29;

/** One turn's battle dead, by the country that took them. */
export interface TurnBattleDead {
  turn: number;
  deadByCountry: Readonly<Record<string, number>>;
}

export interface BattleDeathRegion {
  regionId: string;
  countryId: string;
  vector: AgeSexVector;
  /** Who the country's service law takes; only they can die in uniform. */
  sexEnabled: { male: boolean; female: boolean };
}

/** The stamp a region's population step leaves behind. */
export interface PopulationStamp {
  worldEpochId?: string;
  turn?: number;
}

/**
 * The last turn whose battles each country has already paid for. A region without a
 * stamp from this world has only ever been counted from now, so old battles stay out.
 */
export function battleDeathsCountedThrough(
  regions: ReadonlyArray<{ countryId: string; stamp?: PopulationStamp }>,
  turn: number,
  worldEpochId: string
): Map<string, number> {
  const through = new Map<string, number>();
  for (const { countryId, stamp } of regions) {
    const counted =
      stamp?.worldEpochId === worldEpochId && typeof stamp.turn === "number"
        ? stamp.turn
        : undefined;
    if (counted === undefined) continue;
    through.set(countryId, Math.max(through.get(countryId) ?? 0, counted));
  }
  for (const { countryId } of regions)
    if (!through.has(countryId)) through.set(countryId, turn - 1);
  return through;
}

/** Each country's dead in the turns its population step has not yet counted. */
export function uncountedBattleDead(
  battles: readonly TurnBattleDead[],
  countedThrough: ReadonlyMap<string, number>,
  turn: number
): Record<string, number> {
  const dead: Record<string, number> = {};
  for (const battle of battles) {
    if (battle.turn > turn) continue;
    for (const [countryId, people] of Object.entries(battle.deadByCountry)) {
      const through = countedThrough.get(countryId);
      if (through === undefined || battle.turn <= through) continue;
      if (!Number.isFinite(people) || people <= 0) continue;
      dead[countryId] = (dead[countryId] ?? 0) + people;
    }
  }
  return dead;
}

/**
 * Take each country's dead out of its service-age people, every region losing the same
 * share of them. A force larger than that whole group can only empty it, and each region
 * keeps the one-person floor the rest of the population step relies on.
 */
export function planBattleDeaths(
  deadByCountry: Readonly<Record<string, number>>,
  regions: readonly BattleDeathRegion[]
): { vectors: Map<string, AgeSexVector>; deathsByRegion: Record<string, number> } {
  const vectors = new Map<string, AgeSexVector>();
  const deathsByRegion: Record<string, number> = {};
  for (const [countryId, dead] of Object.entries(deadByCountry)) {
    if (!(dead > 0)) continue;
    const pools = regions
      .filter((region) => region.countryId === countryId)
      .map((region) => {
        const serviceAge = (["male", "female"] as const).reduce(
          (sum, sex) =>
            region.sexEnabled[sex]
              ? sum +
                region.vector[sex]
                  .slice(SERVICE_AGE_MIN, SERVICE_AGE_MAX + 1)
                  .reduce((cells, cell) => cells + cell, 0)
              : sum,
          0
        );
        const available = Math.min(serviceAge, Math.max(0, totalPopulation(region.vector) - 1));
        return { region, serviceAge, available };
      });
    const totalAvailable = pools.reduce((sum, pool) => sum + pool.available, 0);
    if (!(totalAvailable > 0)) continue;
    const share = Math.min(1, dead / totalAvailable);
    for (const { region, serviceAge, available } of pools) {
      if (!(available > 0)) continue;
      const deaths = available * share;
      const kept = 1 - deaths / serviceAge;
      const vector = { male: [...region.vector.male], female: [...region.vector.female] };
      for (const sex of ["male", "female"] as const) {
        if (!region.sexEnabled[sex]) continue;
        for (let age = SERVICE_AGE_MIN; age <= SERVICE_AGE_MAX; age++) vector[sex][age] *= kept;
      }
      vectors.set(region.regionId, vector);
      deathsByRegion[region.regionId] = deaths;
    }
  }
  return { vectors, deathsByRegion };
}
