import type { ProductionPlan } from "@/lib/market/producerMarket/production";
import { cashCoverShare, oversupplyScale } from "@/lib/market/producerMarket/oversupplyCutRules";
import { producerRunBudget } from "@/lib/market/producerMarket/productionPlan";

/**
 * Trim planned output of glutted goods (oversupplyCutRules). Single-good plants
 * run less; joint plants keep their run and make less of that good only.
 * Returns the scale applied per good (1 = none).
 */
export function applyOversupplyCut(
  plans: readonly ProductionPlan[],
  last: ReadonlyMap<string, { offered: number; taken: number }>,
  cashByAccount: ReadonlyMap<string, number>,
  lastBookPressure?: Readonly<Record<string, number>>,
  healthyPlantCommodities?: ReadonlySet<string>
): Map<string, number> {
  const scales = new Map<string, number>();
  if (plans.length === 0) return scales;
  const maxPressureByCommodity = new Map<string, number>();
  for (const [lane, pressure] of Object.entries(lastBookPressure ?? {})) {
    if (!Number.isFinite(pressure)) continue;
    const separator = lane.indexOf("|");
    if (separator < 0) continue;
    const commodity = lane.slice(0, separator);
    maxPressureByCommodity.set(
      commodity,
      Math.max(maxPressureByCommodity.get(commodity) ?? -Infinity, pressure)
    );
  }
  const plansByCommodity = new Map<string, Set<ProductionPlan>>();
  for (const plan of plans)
    for (const output of plan.outputs) {
      const group = plansByCommodity.get(output.commodity) ?? new Set<ProductionPlan>();
      group.add(plan);
      plansByCommodity.set(output.commodity, group);
    }
  const { fixedBills, variableNeed } = producerRunBudget(plans);
  const cover = new Map<string, number>();
  const coverOf = (accountId: string) => {
    let c = cover.get(accountId);
    if (c == null) {
      c = cashCoverShare(
        cashByAccount.get(accountId) ?? 0,
        fixedBills.get(accountId) ?? 0,
        variableNeed.get(accountId) ?? 0
      );
      cover.set(accountId, c);
    }
    return c;
  };
  for (const [commodity, seen] of last) {
    let planned = 0;
    for (const p of plansByCommodity.get(commodity) ?? [])
      for (const o of p.outputs)
        if (o.commodity === commodity)
          planned +=
            p.capacityUnits *
            p.activeFraction *
            p.outputMultiplier *
            o.unitsPerOutput *
            coverOf(p.accountId);
    const lastBuyerPressure = maxPressureByCommodity.get(commodity);
    const scale = oversupplyScale({
      lastOffered: seen.offered,
      lastTaken: seen.taken,
      plannedSupply: planned,
      ...(lastBuyerPressure != null ? { lastBuyerPressure } : {}),
    });
    scales.set(commodity, scale);
    if (!(scale < 1)) continue;
    for (const p of plansByCommodity.get(commodity) ?? []) {
      if (healthyPlantCommodities?.has(`${p.id}|${commodity}`)) continue;
      if (!p.outputs.some((o) => o.commodity === commodity && o.unitsPerOutput > 0)) continue;
      const only = p.outputs.every((o) => o.commodity === commodity || !(o.unitsPerOutput > 0));
      if (only) p.outputMultiplier *= scale;
      else
        p.outputs = p.outputs.map((o) =>
          o.commodity === commodity ? { ...o, unitsPerOutput: o.unitsPerOutput * scale } : o
        );
    }
  }
  return scales;
}
