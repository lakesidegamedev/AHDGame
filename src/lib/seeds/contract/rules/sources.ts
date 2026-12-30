/**
 * Source guard: a core country's opening population and GDP must agree with the
 * published figure for that year, and no country may carry another's figures.
 */
import type { ScaleFinding } from "./scale";

/** How far a seed may sit from its source before it needs a written reason. */
export const SOURCE_TOLERANCE = 0.1;
/** Two countries this close on both population and GDP hold the same figures. */
export const SAME_FIGURE_TOLERANCE = 0.02;
/** Most differences that may be recorded at once. Lower it when a figure is corrected. */
export const KNOWN_DIFFERENCE_LIMIT = 19;
/** How far a recorded difference may move before its entry must be updated. */
const RECORDED_DRIFT = 0.02;

export type SourcedField = "population" | "gdp";

export interface NationalFigureInput {
  readonly countryId: string;
  readonly population: number;
  readonly gdpUsd: number;
}

export interface PublishedFigure {
  readonly population: number;
  readonly gdpUsd: number;
}

/** A known difference from the source: how large, as a share, and why it stands. */
export interface KnownDifference {
  readonly countryId: string;
  readonly field: SourcedField;
  /** Seed over source, minus one. */
  readonly difference: number;
  readonly reason: string;
}

const pct = (value: number) => `${value >= 0 ? "+" : ""}${(value * 100).toFixed(1)}%`;

export function checkAgainstSource(
  seed: NationalFigureInput,
  source: PublishedFigure | undefined,
  known: readonly KnownDifference[]
): ScaleFinding[] {
  const { countryId } = seed;
  if (!source) return [{ countryId, check: "source", detail: "no published figure to compare" }];
  const findings: ScaleFinding[] = [];
  const compare = (field: SourcedField, seeded: number, published: number) => {
    const difference = seeded / published - 1;
    const entry = known.find((row) => row.countryId === countryId && row.field === field);
    const within = Math.abs(difference) <= SOURCE_TOLERANCE;
    if (!entry) {
      if (within) return;
      findings.push({
        countryId,
        check: `${field}Source`,
        detail: `${pct(difference)} from its source; correct it or record why it differs`,
      });
      return;
    }
    // Drift is measured against the source for small gaps and the seed for large ones.
    const moved = Math.abs((1 + difference) / (1 + entry.difference) - 1) > RECORDED_DRIFT;
    if (within || moved) {
      findings.push({
        countryId,
        check: `${field}Source`,
        detail: `${pct(difference)} from its source but recorded as ${pct(entry.difference)}; update or remove the entry`,
      });
    }
  };
  compare("population", seed.population, source.population);
  // A missing exchange rate is its own gap, reported by the scale guard.
  if (Number.isFinite(seed.gdpUsd)) compare("gdp", seed.gdpUsd, source.gdpUsd);
  return findings;
}

const nearlyEqual = (a: number, b: number, tolerance: number) =>
  Math.abs(a - b) <= tolerance * Math.max(Math.abs(a), Math.abs(b));

const sharesFigures = (a: PublishedFigure, b: PublishedFigure, tolerance: number) =>
  nearlyEqual(a.population, b.population, tolerance) && nearlyEqual(a.gdpUsd, b.gdpUsd, tolerance);

/**
 * Pairs of countries whose population and GDP both match, unless the published
 * figures are just as close. France and Italy really were the same size in 1991.
 */
export function checkCopiedCountries(
  rows: readonly NationalFigureInput[],
  sourceOf: (countryId: string) => PublishedFigure | undefined
): ScaleFinding[] {
  const findings: ScaleFinding[] = [];
  rows.forEach((row, index) => {
    for (const other of rows.slice(0, index)) {
      if (!sharesFigures(row, other, SAME_FIGURE_TOLERANCE)) continue;
      const mine = sourceOf(row.countryId);
      const theirs = sourceOf(other.countryId);
      if (mine && theirs && sharesFigures(mine, theirs, SOURCE_TOLERANCE)) continue;
      findings.push({
        countryId: row.countryId,
        check: "copiedCountry",
        detail: `population and GDP match ${other.countryId}`,
      });
    }
  });
  return findings;
}
