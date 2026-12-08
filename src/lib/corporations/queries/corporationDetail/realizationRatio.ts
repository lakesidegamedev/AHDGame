import type { Db } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { TURNS_PER_DAY } from "@/lib/constants/corporations";
import { getRevenueMultiplier } from "@/lib/utils/productionPolicy";
import { corporationHistoryCollection } from "@/lib/db/repositories/corporationHistory";

/**
 * Realization-vs-nameplate reconciliation.
 *
 * `sector.revenue` is a DAILY NAMEPLATE baseline written before the turn's
 * realized-output multipliers (market clearing / sold fraction, capacity
 * haircut, throughput, utilization, strikes, embargo suspension). Those
 * produce the realized `hourlyRevenue` summed into `CorporationHistory.revenue`,
 * which is what the Revenue/Costs chart plots.
 *
 * Replicating the turn processor's per-sector realization math here would
 * duplicate a large mode-gated computation. Instead this derives ONE per-corp
 * ratio from the latest history snapshot and applies it uniformly. For
 * multi-sector corps with heterogeneous haircuts that is an approximation,
 * but far better than assuming 100% realization, and every downstream line
 * stays internally consistent because they all scale off the same corrected
 * revenue.
 */
export async function computeRevenueRealizationRatio(
  db: Db,
  corporation: Pick<Corporation, "_id">,
  sectors: readonly CorporateSector[],
  toCorpCurrency: (amount: number, sector: Pick<CorporateSector, "countryId">) => number
): Promise<number> {
  const latest = await corporationHistoryCollection<{
    revenue?: number;
    storeGoodsCost?: number;
  }>(db).findOne(
    { corporationId: corporation._id },
    { sort: { turn: -1 }, projection: { revenue: 1, storeGoodsCost: 1 } }
  );

  const nameplateHourly = sectors.reduce((sum, sector) => {
    const multiplier = getRevenueMultiplier(sector.productionPolicyLevel ?? 0);
    return sum + (toCorpCurrency(sector.revenue, sector) * multiplier) / TURNS_PER_DAY;
  }, 0);

  // Stores' goods resold are inside recorded revenue at full value; the
  // nameplate is economic revenue, so leave them out of the ratio.
  const latestRevenue =
    typeof latest?.revenue === "number" ? latest.revenue - (latest.storeGoodsCost ?? 0) : undefined;
  const realizedHourly =
    typeof latestRevenue === "number" && Number.isFinite(latestRevenue) ? latestRevenue : null;

  // No history yet (brand-new corp) or a degenerate nameplate total ⇒ there is
  // no correction we can trust. Fall back to the pre-fix nameplate behaviour
  // rather than dividing by ~0 or applying a ratio computed from nothing.
  if (realizedHourly == null || !Number.isFinite(nameplateHourly) || nameplateHourly <= 0) return 1;
  const ratio = realizedHourly / nameplateHourly;
  return Number.isFinite(ratio) ? Math.max(0, ratio) : 1;
}
