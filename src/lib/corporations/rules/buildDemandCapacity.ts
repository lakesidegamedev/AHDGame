/** Shared physical sizing for funded build advice, independent of operating history. */
import {
  commodityMixWeight,
  COMMODITY_BASE_PRICES,
  type CommodityType,
} from "@/lib/constants/commodities";
import { expansionCapacityBreakdown } from "../investment/expansion/rules";
import type { BuildDemandRow } from "./fundedBuildDemand";

export interface BuildDemandProducer {
  stateId: string;
  countryId?: string;
  supply: Partial<Record<CommodityType, number>>;
  capacity: number;
  produced?: number;
  queued: number;
  queueCompletionTurn?: number | null;
}

/** National rows include regional rows. Each output is sized separately; never sum them. */
export function sizeBuildDemand(input: {
  rows: readonly BuildDemandRow[];
  supply: Partial<Record<CommodityType, number>>;
  outputMultiplier: number;
  stateId: string;
  countryId: string;
  producers: readonly BuildDemandProducer[];
}): BuildDemandRow[] {
  return input.rows.map((row) => {
    const weight = commodityMixWeight(input.supply, COMMODITY_BASE_PRICES, row.commodity);
    const outputPerUnit = weight * input.outputMultiplier;
    if (!Number.isFinite(outputPerUnit) || outputPerUnit <= 0) {
      return { ...row, capacityUnits: null };
    }
    let completionTurn: number | null = 0;
    const producers = [];
    for (const p of input.producers) {
      const inMarket =
        row.scope === "regional" ? p.stateId === input.stateId : p.countryId === input.countryId;
      if (!inMarket || !((p.supply[row.commodity] ?? 0) > 0)) continue;
      const weight = commodityMixWeight(p.supply, COMMODITY_BASE_PRICES, row.commodity);
      producers.push({
        capacity: p.capacity,
        produced: p.produced ?? NaN,
        queued: p.queued,
        weight,
      });
      const output = p.queued * weight;
      if (output > 0 && completionTurn !== null) {
        completionTurn =
          p.queueCompletionTurn == null ? null : Math.max(completionTurn, p.queueCompletionTurn);
      }
    }
    const {
      idle,
      queued: dailyOutput,
      remaining,
    } = expansionCapacityBreakdown(row.unmet, producers);
    return {
      ...row,
      idleDailyOutput: idle,
      remainingDailyOrders: remaining,
      ...(dailyOutput != null && dailyOutput > 0
        ? { construction: { dailyOutput, completionTurn } }
        : {}),
      capacityUnits: remaining != null ? remaining / outputPerUnit : null,
    };
  });
}

/** The tightest primary market. National totals already include their regional subsets. */
export function limitingBuildOutput(rows: readonly BuildDemandRow[]): BuildDemandRow | null {
  const primary = [...new Map(rows.map((row) => [row.commodity, row])).values()];
  if (!primary.length || primary.some((row) => !Number.isFinite(row.capacityUnits))) return null;
  return primary.reduce((limiting, row) =>
    row.capacityUnits! < limiting.capacityUnits! ? row : limiting
  );
}

/** Capacity whose entire output mix has measured buyers after idle plants and queues. */
export function fullMixBuildRoom(rows: readonly BuildDemandRow[]): number | null {
  const capacityUnits = limitingBuildOutput(rows)?.capacityUnits;
  return capacityUnits == null ? null : Math.max(0, capacityUnits);
}
