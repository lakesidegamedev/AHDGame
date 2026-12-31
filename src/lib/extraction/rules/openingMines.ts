/**
 * Shares a fresh world's opening mines out by what its economy orders.
 *
 * Ranking deposits by market value alone fills the world with rare earth pits,
 * because one ton is worth hundreds of barrels, and leaves power stations and
 * steel mills without fuel. Here the resource furthest below its need goes
 * next, to the country richest in it relative to its other deposits.
 */
import type { ExtractableResource } from "@/lib/constants/commodities";
import { rankStrategySites } from "./seedPlacement";

type Resources = Partial<Record<ExtractableResource, number>>;

/**
 * Relative number of opening plants per recipe. Sized from the raw materials a
 * new 2027 world's plants, households and governments order, over what one plant
 * of each recipe delivers.
 */
export const OPENING_MINE_NEED_2027: Readonly<Record<string, number>> = Object.freeze({
  oil_gas: 27,
  natural_gas_drilling: 84,
  coal_mining: 80,
  iron_mining: 64,
  rare_earth_mining: 106,
  timber_logging: 31,
});

export interface OpeningMineCountry {
  countryId: string;
  regions: readonly { stateId: string; resources: Resources }[];
  /** Plants each of the country's mining companies opens with, in company order. */
  companyPlants: readonly number[];
}

export interface OpeningMine {
  stateId: string;
  strategyId: string;
  supportedDailyRevenue: number;
  /** Other regions of the country with a deposit for the same recipe, richest first. */
  otherSites: readonly { stateId: string; supportedDailyRevenue: number }[];
}

/** One mine per company, in company order. Countries with no usable deposit are left out. */
export function planOpeningMines(
  countries: readonly OpeningMineCountry[],
  need: Readonly<Record<string, number>> = OPENING_MINE_NEED_2027
): Map<string, OpeningMine[]> {
  const recipes = Object.keys(need).filter((id) => need[id] > 0);
  const options = countries.map((country) => {
    const sites = new Map(recipes.map((id) => [id, rankStrategySites(country.regions, id)]));
    const wealth = new Map(
      recipes.map((id) => [
        id,
        sites.get(id)!.reduce((sum, site) => sum + site.supportedDailyRevenue, 0),
      ])
    );
    return { country, sites, wealth };
  });
  const world = new Map(
    recipes.map((id) => [id, options.reduce((sum, o) => sum + o.wealth.get(id)!, 0)])
  );
  const worldShare = (option: (typeof options)[number], id: string) =>
    world.get(id)! > 0 ? option.wealth.get(id)! / world.get(id)! : 0;
  /** Above 1 when the country holds more of this resource than of deposits in general. */
  const advantage = (option: (typeof options)[number], id: string) => {
    const total = recipes.reduce((sum, recipe) => sum + worldShare(option, recipe), 0);
    return total > 0 ? (worldShare(option, id) * recipes.length) / total : 0;
  };

  const plan = new Map<string, OpeningMine[]>();
  const waiting = new Map<string, number>();
  for (const { country, sites } of options) {
    const usable = recipes.some((id) => sites.get(id)!.length > 0);
    if (usable && country.companyPlants.length > 0) {
      plan.set(country.countryId, []);
      waiting.set(country.countryId, 0);
    }
  }
  const opened = new Map(recipes.map((id) => [id, 0]));
  const open = new Set(recipes);
  while (open.size > 0) {
    const recipe = [...open].sort(
      (a, b) => opened.get(a)! / need[a] - opened.get(b)! / need[b] || a.localeCompare(b)
    )[0];
    const best = options
      .filter(({ country, sites }) => {
        const next = waiting.get(country.countryId);
        return (
          next !== undefined && next < country.companyPlants.length && sites.get(recipe)!.length > 0
        );
      })
      .sort(
        (a, b) =>
          advantage(b, recipe) - advantage(a, recipe) ||
          a.country.countryId.localeCompare(b.country.countryId)
      )[0];
    if (!best) {
      open.delete(recipe);
      continue;
    }
    const { countryId, companyPlants } = best.country;
    const mines = plan.get(countryId)!;
    const sites = best.sites.get(recipe)!;
    // Companies after the same resource start from different deposits while there are enough.
    const sameRecipe = mines.filter((mine) => mine.strategyId === recipe).length;
    const site = sites[sameRecipe % sites.length];
    mines.push({
      stateId: site.stateId,
      strategyId: recipe,
      supportedDailyRevenue: site.supportedDailyRevenue,
      otherSites: sites.filter((other) => other !== site),
    });
    opened.set(recipe, opened.get(recipe)! + companyPlants[mines.length - 1]);
    waiting.set(countryId, mines.length);
  }
  return plan;
}
