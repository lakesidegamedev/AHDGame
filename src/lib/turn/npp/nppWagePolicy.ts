// src/lib/turn/npp/nppWagePolicy.ts
/**
 * NPP wage policy for labour wages+ worlds.
 *
 * Quality, unionization and labour cost all hang off wageLevel. Player CEOs
 * set it; NPP CEOs use this pass instead: shortage plus healthy margins pays
 * up for quality, glut or losses cut toward the floor. Steps bound per turn so
 * a shock does not rewrite the wage bill in one tick. Union floors apply at
 * cost time (collectiveAgreementEffects) and are not written here.
 */
import type { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import { clampWageLevel } from "@/lib/labour/laborCost";
import {
  sectorShortageScore,
  type CommodityPriceRatioFn,
  type PlacementSignals,
} from "@/lib/turn/npp/marketSignals";
import { CHRONIC_LOW_FILL_THRESHOLD } from "@/lib/turn/npp/strategyExpectedRevenue";
import type { SectorProfitInfo } from "@/lib/turn/npp/sectorProfitability";
import type { NppSectorUpdateDoc } from "@/lib/turn/npp/corpDecisionTypes";
import { nppSoldShare, type SoldShareWorld } from "@/lib/turn/npp/rules/fundedSellThrough";
import {
  NPP_WAGE_BASELINE,
  NPP_WAGE_GLUT_TARGET,
  NPP_WAGE_SHORTAGE_TARGET,
  NPP_WAGE_STEP,
} from "@/lib/turn/npp/nppCorporationTuning";

export type NppWageSectorUpdate = {
  filter: { _id: ObjectId };
  update: NppSectorUpdateDoc;
};

/** Append one wage-level write per eligible sector, at most one step each. */
export function pushNppWageUpdates(args: {
  corp: Pick<Corporation, "countryId">;
  sectorProfits: SectorProfitInfo[];
  divestedSectorIds: ObjectId[];
  priceRatioOf: CommodityPriceRatioFn;
  statePriceRatioOf?: PlacementSignals["statePriceRatioOf"];
  now: Date;
  sectorUpdates: NppWageSectorUpdate[];
  /** Which sold share the glut test reads (rules/fundedSellThrough nppSoldShare). */
  soldShareWorld: SoldShareWorld;
}): void {
  const {
    corp,
    sectorProfits,
    divestedSectorIds,
    priceRatioOf,
    statePriceRatioOf,
    now,
    soldShareWorld,
  } = args;
  for (const sp of sectorProfits) {
    if (divestedSectorIds.includes(sp.sector._id)) continue;
    if (sp.sector.mothballed === true) continue;
    const soldShare = nppSoldShare(sp.sector, soldShareWorld);
    const chronicLowFill = soldShare != null && soldShare < CHRONIC_LOW_FILL_THRESHOLD;
    const shortage = sectorShortageScore(
      sp.sector.sectorType,
      sp.sector.countryId ?? corp.countryId,
      (commodity, cid) =>
        statePriceRatioOf?.(commodity, sp.sector.stateId) ?? priceRatioOf(commodity, cid)
    );
    let target = NPP_WAGE_BASELINE;
    if (chronicLowFill || sp.marginCategory === "loss" || shortage <= 0.85) {
      target = NPP_WAGE_GLUT_TARGET;
    } else if (
      shortage >= 1.15 &&
      (sp.marginCategory === "healthy" || sp.marginCategory === "strong")
    ) {
      target = NPP_WAGE_SHORTAGE_TARGET;
    }
    const current = sp.sector.wageLevel ?? NPP_WAGE_BASELINE;
    const delta = Math.max(-NPP_WAGE_STEP, Math.min(NPP_WAGE_STEP, target - current));
    const next = clampWageLevel(Math.round((current + delta) * 100) / 100);
    if (next !== current) {
      args.sectorUpdates.push({
        filter: { _id: sp.sector._id },
        update: { $set: { wageLevel: next, updatedAt: now } },
      });
    }
  }
}
