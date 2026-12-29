import figures from "@/lib/seeds/reference/worldFigures.json";

/**
 * Sourced population and GDP for one country in one starting year.
 *
 * Written by `scripts/seeds/import_world_figures.py` from IMF, World Bank and UN
 * data. Do not edit the JSON by hand: change the importer and run it again.
 */
export interface WorldFigure {
  population: number;
  /** Annual GDP in millions of current US dollars, the same unit macro seeds use. */
  gdpMillionsUsd: number;
  /** The year observed or projected, which can be earlier than the starting year. */
  year: number;
  source: string;
}

interface EraFigures {
  /** Population, GDP, year and source, in the order the file's `columns` gives. */
  countries: Record<string, (number | string)[]>;
  /** Countries no source covers. They keep the game's estimate. */
  missing: string[];
}

const ERAS = figures.eras as Record<string, EraFigures>;

/** The sourced figure, or undefined when no source covers this country and year. */
export function worldFigure(presetId: string, entityId: string): WorldFigure | undefined {
  const row = ERAS[presetId]?.countries[entityId];
  if (!row) return undefined;
  const [population, gdpMillionsUsd, year, source] = row;
  return {
    population: Number(population),
    gdpMillionsUsd: Number(gdpMillionsUsd),
    year: Number(year),
    source: String(source),
  };
}

/** Countries this starting year has no source for. Undefined for an era never imported. */
export function countriesWithoutFigures(presetId: string): readonly string[] | undefined {
  return ERAS[presetId]?.missing;
}
