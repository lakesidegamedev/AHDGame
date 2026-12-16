import type { ProductionPlan } from "@/lib/market/producerMarket/production";
import {
  cashCoverShare,
  oversupplyTarget,
  supplyScaleForTarget,
} from "@/lib/market/producerMarket/oversupplyCutRules";
import { producerRunBudget } from "@/lib/market/producerMarket/productionPlan";

/**
 * Trim planned output of glutted goods (oversupplyCutRules). Single-good plants
 * run less; joint plants keep their run and make less of that good only.
 * Returns the scale applied per good (1 = none).
 */
export function applyOversupplyCut(
  plans: readonly ProductionPlan[],
  last: ReadonlyMap<string, { offered: number; taken: number; healthy?: readonly string[] }>,
  cashByAccount: ReadonlyMap<string, number>,
  lastBookPressure?: Readonly<Record<string, number>>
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
  // Keep the full budget calculation and validation. A company can pay
  // for several products even when only one of them has a surplus.
  const { fixedBills, variableNeed } = producerRunBudget(plans);
  const candidates = new Map<string, { target: number; producers: Set<ProductionPlan> }>();
  for (const [commodity, seen] of last) {
    scales.set(commodity, 1);
    const target = oversupplyTarget({
      lastOffered: seen.offered,
      lastTaken: seen.taken,
      lastBuyerPressure: maxPressureByCommodity.get(commodity),
    });
    if (target !== undefined) candidates.set(commodity, { target, producers: new Set() });
  }
  if (!candidates.size) return scales;
  for (const plan of plans)
    for (const output of plan.outputs) candidates.get(output.commodity)?.producers.add(plan);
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
  for (const [commodity, { target, producers }] of candidates) {
    let planned = 0;
    for (const p of producers)
      for (const o of p.outputs)
        if (o.commodity === commodity)
          planned +=
            p.capacityUnits *
            p.activeFraction *
            p.outputMultiplier *
            o.unitsPerOutput *
            coverOf(p.accountId);
    const scale = supplyScaleForTarget(target, planned);
    scales.set(commodity, scale);
    if (!(scale < 1)) continue;
    // A plant can sell well in one market and poorly in another.
    // Index the successful plants only for goods that actually get cut.
    const healthy = new Set(last.get(commodity)?.healthy);
    for (const p of producers) {
      if (healthy.has(p.id)) continue;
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
