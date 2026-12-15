/**
 * Expansion sizing keeps a turn of running costs in cash and never treats a
 * shortage in one output as buyers for another. Recommendations require a
 * profitable operating scenario; missing figures leave the choice manual.
 */
import { forecastSectorInvestment, type InvestmentForecastInput } from "../rules";

/**
 * Clearing's realization bounds cover the sale-price drop as scarcity eases.
 * Stress physical input prices in the opposite direction, leaving wages and
 * other observed costs unchanged. Missing input detail stresses all costs.
 */
/**
 * Sale-price stress for expansion advice. Pinned to the original 0.7 / 1.5
 * realization band: tying it to the live clamp meant raising the shortage
 * ceiling made the advisor harsher on exactly the scarce sectors it is meant to
 * steer capacity into.
 */
export const EXPANSION_SALE_STRESS_FACTOR = 0.7 / 1.5;

export function stressExpansionForecast(input: InvestmentForecastInput): InvestmentForecastInput {
  const saleFactor = EXPANSION_SALE_STRESS_FACTOR;
  const inputs = Math.max(0, input.inputsCostDailyAnchor ?? input.operatingCostDailyAnchor);
  return {
    ...input,
    revenueDailyAnchor: input.revenueDailyAnchor * saleFactor,
    policyCreditDailyAnchor:
      Math.max(0, input.policyCreditDailyAnchor ?? 0) * saleFactor +
      Math.min(0, input.policyCreditDailyAnchor ?? 0),
    operatingCostDailyAnchor: input.operatingCostDailyAnchor + inputs * (1 / saleFactor - 1),
  };
}

/** Every output must have measured buyers; latent demand is excluded by the caller. */
export function sellableExpansionUnits(legs: readonly { weight: number; gap: number }[]): number {
  if (legs.length === 0) return 0;
  let limit = Infinity;
  for (const leg of legs) {
    if (!Number.isFinite(leg.weight) || leg.weight <= 0 || !Number.isFinite(leg.gap)) return 0;
    limit = Math.min(limit, Math.max(0, leg.gap) / leg.weight);
  }
  return limit;
}

/**
 * Existing plants can meet a shortage before a new build arrives. Reserve
 * their unused nameplate and undelivered queues, including parked plants.
 * This is conservative advice, not a reservation or a promise of sales.
 */
export function expansionCapacityBreakdown(
  gap: number | null,
  producers: readonly { capacity: number; produced: number; queued: number; weight: number }[]
) {
  let idle = 0;
  let queued = 0;
  let reserved = 0;
  for (const p of producers) {
    const weight = Number.isFinite(p.weight) && p.weight >= 0 ? p.weight : NaN;
    const unused =
      p.capacity >= 0 && p.produced >= 0 && Number.isFinite(p.produced)
        ? Math.max(0, p.capacity - p.produced)
        : NaN;
    const pending = p.queued >= 0 ? p.queued : NaN;
    idle += unused * weight;
    queued += pending * weight;
    // Keep the existing summation order at whole-facility boundaries.
    reserved += (unused + pending) * weight;
  }
  const remaining = gap == null ? NaN : gap - reserved;
  return {
    idle: Number.isFinite(idle) ? idle : null,
    queued: Number.isFinite(queued) ? queued : null,
    remaining: Number.isFinite(remaining) ? Math.max(0, remaining) : null,
  };
}

export function expansionGapAfterExistingCapacity(
  gap: number,
  producers: Parameters<typeof expansionCapacityBreakdown>[1]
): number | null {
  return expansionCapacityBreakdown(gap, producers).remaining;
}

/** Gross expenses are reserved without relying on next turn's sales receipts. */
export function expansionOperatingReserve(input: {
  overheadPerTurnAnchor: number;
  sectors: readonly {
    costPerTurnAnchor: number;
    capacityUnits: number;
    queuedUnits: number;
    current: boolean;
  }[];
}): number | null {
  if (!Number.isFinite(input.overheadPerTurnAnchor) || input.overheadPerTurnAnchor < 0) return null;
  let reserve = input.overheadPerTurnAnchor;
  for (const sector of input.sectors) {
    // A sector with no plants and nothing queued has no running costs to
    // reserve, whether or not it has run a turn yet.
    if (sector.capacityUnits === 0 && sector.queuedUnits === 0) continue;
    if (
      !sector.current ||
      ![sector.costPerTurnAnchor, sector.capacityUnits, sector.queuedUnits].every(
        Number.isFinite
      ) ||
      sector.capacityUnits <= 0 ||
      sector.queuedUnits < 0
    )
      return null;
    // Reserve the fully delivered queue, rather than assuming it stays at today's scale.
    reserve +=
      Math.max(0, sector.costPerTurnAnchor) * (1 + sector.queuedUnits / sector.capacityUnits);
  }
  return reserve;
}

export type ExpansionSizingReason =
  "history" | "debt" | "constraints" | "unprofitable" | "cash" | "demand" | null;
export function recommendSectorExpansion(input: {
  unitsPerFacility: number;
  /** Buildable capacity units, already adjusted for output productivity. */
  measuredDemandUnits: number | null;
  shareHeadroomUnits: number;
  queuedUnits: number;
  cashAnchor: number;
  operatingReserveAnchor: number | null;
  /** Loans, bonds or arrears outstanding: the cash budget cannot model repayments. */
  indebted?: boolean;
  constrained: boolean;
  forecast: InvestmentForecastInput | null;
}): {
  cashFacilities: number;
  demandFacilities: number;
  reason: ExpansionSizingReason;
  reserveAnchor: number | null;
} {
  const empty = (reason: ExpansionSizingReason) => ({
    cashFacilities: 0,
    demandFacilities: 0,
    reason,
    reserveAnchor: input.operatingReserveAnchor,
  });
  if (input.indebted) return empty("debt");
  const observed = input.forecast;
  if (
    !observed ||
    input.operatingReserveAnchor == null ||
    input.measuredDemandUnits == null ||
    ![
      input.unitsPerFacility,
      input.measuredDemandUnits,
      input.shareHeadroomUnits,
      input.queuedUnits,
      input.cashAnchor,
      input.operatingReserveAnchor,
    ].every(Number.isFinite) ||
    input.unitsPerFacility <= 0 ||
    input.operatingReserveAnchor < 0
  )
    return empty("history");
  if (input.constrained) return empty("constraints");
  const f = stressExpansionForecast(observed);
  const room = Math.max(
    0,
    Math.min(input.shareHeadroomUnits, input.measuredDemandUnits) - Math.max(0, input.queuedUnits)
  );
  // Full running costs for the proposed capacity stay in cash alongside the existing company reserve.
  const perUnitRunning =
    (Math.max(0, f.operatingCostDailyAnchor + f.overheadDailyAnchor) / f.capacityUnits +
      Math.max(0, f.upkeepDailyAnchor) / f.capacityUnits) /
    f.turnsPerDay;
  const priceAndReserve = input.unitsPerFacility * (f.chargedPerUnitAnchor + perUnitRunning);
  if (!(priceAndReserve > 0) || !Number.isFinite(priceAndReserve)) return empty("history");
  const cashFacilities = Math.max(
    0,
    Math.floor((input.cashAnchor - input.operatingReserveAnchor) / priceAndReserve)
  );
  const demandFacilities = Math.min(
    cashFacilities,
    Math.max(0, Math.floor(room / input.unitsPerFacility))
  );
  if (demandFacilities < 1) return empty(cashFacilities < 1 ? "cash" : "demand");
  // The sizing inputs are construction capacity, while forecasts cap sales in
  // produced-output units. Convert only at that boundary, not a second time
  // when counting facilities.
  const forecastDemandUnits = room * (f.producedUnits / f.capacityUnits);
  const horizons = [1, Math.min(192, f.buildTurns), 48, 96, 192];
  const one = forecastSectorInvestment(
    {
      ...f,
      units: input.unitsPerFacility,
      demandGapUnits: forecastDemandUnits,
    },
    horizons
  );
  if (!one || one.some((point) => point.availableCashAnchor <= 0)) return empty("unprofitable");
  // A mixed plant must remain cash positive at the selected quantity, not only at one facility.
  const scenario = forecastSectorInvestment(
    {
      ...f,
      units: demandFacilities * input.unitsPerFacility,
      demandGapUnits: forecastDemandUnits,
    },
    horizons
  );
  if (!scenario || scenario.some((point) => point.availableCashAnchor <= 0))
    return empty("unprofitable");
  return {
    cashFacilities: Math.min(cashFacilities, demandFacilities),
    demandFacilities,
    reason: null,
    reserveAnchor: input.operatingReserveAnchor,
  };
}
