import {
  deliveredMetricEffects,
  isUnbookedOpeningStatute,
  netMetricLawPressure,
  netMetricLawPressureByFamily,
  metricLawApplies,
  type MetricLawProgram,
  type MetricLawSettlement,
} from "./lawDelivery";

/** Pressure up to here counts in full. */
const FULL_STRENGTH_PRESSURE = 0.8;
/** How quickly each further unit counts for less. */
const PRESSURE_TAPER = 0.25;
/** Outer bound once market and living conditions are added. */
const PRESSURE_BOUND = 1.6;

/**
 * Many laws can push one metric the same way. Each adds less than the last, but
 * never nothing: a hard stop left a country that was far past it unable to move
 * the metric with any single law.
 */
export function effectivePolicyPressure(raw: number): number {
  const size = Math.abs(raw);
  if (!(size > FULL_STRENGTH_PRESSURE)) return raw;
  return (
    Math.sign(raw) *
    (FULL_STRENGTH_PRESSURE +
      PRESSURE_TAPER * Math.log(1 + (size - FULL_STRENGTH_PRESSURE) / PRESSURE_TAPER))
  );
}

export function addConditionPressure(pressure: number | undefined, points: number): number {
  return Math.max(-PRESSURE_BOUND, Math.min(PRESSURE_BOUND, (pressure ?? 0) + points));
}

export interface MetricPolicyPressure {
  grossLaw: number;
  openingLaw: number;
  netLaw: number;
  cabinet: number;
  combined: number;
}

export function metricPolicyPressure(input: {
  board: { countryId: string; scope: "national" | "regional"; regionId?: string };
  programs: readonly MetricLawProgram[];
  opening: readonly MetricLawProgram[];
  settlements: ReadonlyMap<string, MetricLawSettlement>;
  turn: number;
  temporary: readonly { target: string; favorableNormalizedPoints: number }[];
}): Record<string, MetricPolicyPressure> {
  const programs = input.programs.filter((p) => metricLawApplies(p, input.board));
  const openingPrograms = input.opening.filter((p) => metricLawApplies(p, input.board));
  const gross = deliveredMetricEffects(programs, input.settlements, input.turn);
  for (const program of programs)
    if (isUnbookedOpeningStatute(program, input.settlements))
      for (const effect of program.primaryMetricEffects)
        if (/^\d{2}$/.test(effect.metricId) && Number.isFinite(effect.favorableNormalizedPoints))
          gross[effect.metricId] = (gross[effect.metricId] ?? 0) + effect.favorableNormalizedPoints;
  const net = netMetricLawPressure(
    netMetricLawPressureByFamily(programs, openingPrograms, input.settlements, input.turn)
  );
  const opening: Record<string, number> = {};
  for (const program of input.opening.filter((p) => metricLawApplies(p, input.board)))
    for (const effect of program.primaryMetricEffects)
      opening[effect.metricId] = (opening[effect.metricId] ?? 0) + effect.favorableNormalizedPoints;
  const cabinet: Record<string, number> = {};
  for (const effect of input.temporary)
    if (/^M\d{2}$/.test(effect.target)) {
      const id = effect.target.slice(1);
      cabinet[id] = (cabinet[id] ?? 0) + effect.favorableNormalizedPoints;
    }
  return Object.fromEntries(
    [...new Set([...Object.keys(gross), ...Object.keys(opening), ...Object.keys(cabinet)])].map(
      (id) => {
        const netLaw = net[id] ?? 0;
        return [
          id,
          {
            grossLaw: gross[id] ?? 0,
            openingLaw: opening[id] ?? 0,
            netLaw,
            cabinet: cabinet[id] ?? 0,
            combined: Number(effectivePolicyPressure(netLaw + (cabinet[id] ?? 0)).toFixed(4)),
          },
        ];
      }
    )
  );
}
