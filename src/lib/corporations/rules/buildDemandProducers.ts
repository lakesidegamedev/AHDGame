/** Convert current sector capacity into comparable output for build advice. */
import type { Corporation, CorporateSector, SectorBuildOrder } from "@/lib/db/types/corporation";
import { getEffectiveStrategyRates } from "@/lib/constants/sectorStrategies";
import { getSectorTechEffects } from "@/lib/techTree/rules/selectors";
import type { LegacyTechContext } from "@/lib/techTree/rules/legacyTech";
import type { CommodityType } from "@/lib/constants/commodities";
import { deliveredFraction } from "../buildDelivery";
import { isMaterialBuildOrder } from "./materialCapex";
import { productionProductivityMultiplier } from "./productionProductivity";

export function buildAdviceOutputMultiplier(input: {
  sector: Pick<
    CorporateSector,
    "sectorType" | "strategyId" | "transitionFromStrategyId" | "transitionStartTurn"
  >;
  supply: Partial<Record<CommodityType, number>>;
  owner?: Corporation;
  techEnabled: boolean;
  /** Era context: how pre-start-decade tech counts. */
  legacyTech: LegacyTechContext;
  turn: number;
  preset: string;
}) {
  const { sector, owner } = input;
  if (input.techEnabled && !owner) return NaN;
  return productionProductivityMultiplier({
    sector,
    supply: input.supply,
    outputRateMult:
      input.techEnabled && owner
        ? getSectorTechEffects(owner, sector.sectorType, input.legacyTech).outputRateMult
        : undefined,
    currentTurn: input.turn,
    preset: input.preset,
  });
}

/** Material orders have a planning date, but physical deliveries determine completion. */
export function remainingBuildQueue(orders: readonly SectorBuildOrder[], turn: number) {
  let units = 0;
  let lastTurn: number | null = 0;
  for (const order of orders) {
    const remaining = order.unitsOrdered * (1 - deliveredFraction(order, turn));
    units += remaining;
    if (remaining <= 0 || lastTurn === null) continue;
    lastTurn =
      isMaterialBuildOrder(order) ||
      !Number.isSafeInteger(order.onlineTurn) ||
      order.onlineTurn <= turn
        ? null
        : Math.max(lastTurn, order.onlineTurn);
  }
  return { units, lastTurn: units > 0 ? lastTurn : null };
}

export function buildDemandProducer(input: {
  sector: CorporateSector;
  owner?: Corporation;
  countryId?: string;
  techEnabled: boolean;
  legacyTech: LegacyTechContext;
  turn: number;
  preset: string;
  hardwareInputReliefStartTurn?: number;
}) {
  const { sector, turn } = input;
  const supply = getEffectiveStrategyRates(
    sector.sectorType,
    sector.strategyId ?? "standard",
    sector.transitionFromStrategyId,
    sector.transitionStartTurn,
    turn,
    input.preset,
    input.hardwareInputReliefStartTurn
  ).supply;
  const multiplier = buildAdviceOutputMultiplier({ ...input, supply });
  const queue = remainingBuildQueue(sector.buildQueue ?? [], turn);
  const capacity = sector.operatingCapacityUnits ?? sector.capitalStock ?? NaN;
  return {
    stateId: sector.stateId,
    countryId: input.countryId ?? sector.countryId,
    supply,
    capacity: capacity * multiplier,
    produced: sector.producedUnits ?? (capacity === 0 ? 0 : undefined),
    queued: queue.units * multiplier,
    queueCompletionTurn: queue.lastTurn,
  };
}
