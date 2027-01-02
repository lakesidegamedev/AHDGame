import { describe, expect, it } from "vitest";
import { totalPopulation } from "@/lib/demographics/cohortVector";
import {
  battleDeathsCountedThrough,
  planBattleDeaths,
  uncountedBattleDead,
  type TurnBattleDead,
} from "./battleDeaths";

const flat = (perCell: number) => ({
  male: Array<number>(101).fill(perCell),
  female: Array<number>(101).fill(perCell),
});
const region = (regionId: string, countryId: string, perCell: number, female = false) => ({
  regionId,
  countryId,
  vector: flat(perCell),
  sexEnabled: { male: true, female },
});

describe("planBattleDeaths", () => {
  it("removes exactly the reported dead, split by each region's service-age people", () => {
    const regions = [region("A", "US", 1_000), region("B", "US", 3_000), region("C", "RU", 1_000)];
    const { vectors, deathsByRegion } = planBattleDeaths({ US: 4_000 }, regions);
    expect(deathsByRegion.A).toBeCloseTo(1_000);
    expect(deathsByRegion.B).toBeCloseTo(3_000);
    expect(vectors.has("C")).toBe(false);
    for (const { regionId, vector } of regions.slice(0, 2))
      expect(totalPopulation(vector) - totalPopulation(vectors.get(regionId)!)).toBeCloseTo(
        deathsByRegion[regionId]!
      );
  });

  it("touches only the ages and sexes that serve", () => {
    const after = planBattleDeaths({ US: 1_200 }, [region("A", "US", 1_000)]).vectors.get("A")!;
    expect(after.male[17]).toBe(1_000);
    expect(after.male[18]).toBeCloseTo(900);
    expect(after.male[29]).toBeCloseTo(900);
    expect(after.male[30]).toBe(1_000);
    expect(after.female[20]).toBe(1_000);
    const shared = planBattleDeaths({ US: 1_200 }, [region("A", "US", 1_000, true)]);
    expect(shared.vectors.get("A")!.female[20]).toBeCloseTo(950);
  });

  it("never goes below zero, and ignores a force with no country behind it", () => {
    const { vectors, deathsByRegion } = planBattleDeaths({ US: 1e9, REBELS: 500 }, [
      region("A", "US", 10),
    ]);
    expect(deathsByRegion).toEqual({ A: 120 });
    expect(Math.min(...vectors.get("A")!.male)).toBe(0);
  });
});

describe("counting each battle once", () => {
  const battles: TurnBattleDead[] = [
    { turn: 8, deadByCountry: { US: 1 } },
    { turn: 9, deadByCountry: { US: 10, RU: 20 } },
    { turn: 10, deadByCountry: { US: 100, RU: 200 } },
    { turn: 11, deadByCountry: { US: 1_000 } },
  ];

  it("counts from each country's own last stamp, covering skipped turns", () => {
    const through = battleDeathsCountedThrough(
      [
        { countryId: "US", stamp: { worldEpochId: "w", turn: 8 } },
        { countryId: "US" },
        { countryId: "RU", stamp: { worldEpochId: "w", turn: 9 } },
      ],
      10,
      "w"
    );
    expect(uncountedBattleDead(battles, through, 10)).toEqual({ US: 110, RU: 200 });
  });

  it("starts from the current turn when there is no stamp from this world", () => {
    const through = battleDeathsCountedThrough(
      [{ countryId: "US", stamp: { worldEpochId: "old", turn: 3 } }, { countryId: "RU" }],
      10,
      "w"
    );
    expect(uncountedBattleDead(battles, through, 10)).toEqual({ US: 100, RU: 200 });
  });
});
