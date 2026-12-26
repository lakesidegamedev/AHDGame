/**
 * Funded-market zero-sales pass for AI-run corporations: reopen the plant whose recipe is
 * shortest, and mothball every plant that has sold nothing for the threshold of settled turns.
 */
import type { ObjectId } from "mongodb";
import type { CorporateSector } from "@/lib/db/types";
import { chooseFundedRestart } from "@/lib/market/producerMarket/fundedRestartRules";
import { offtakeUnits } from "@/lib/market/producerMarket/captiveDeliveryRules";
import type { NppCorpDecision, NppCorpDecisionContext } from "@/lib/turn/npp/corpDecisionTypes";
import type { OperatorPermissions } from "@/lib/corporations/rules/operatorPolicy";
import { inManualRestartGrace } from "@/lib/turn/npp/nppCorporationTuning";
import { AI_ZERO_SALES_MOTHBALL_TURNS } from "@/lib/turn/npp/rules/transitionConversion";
import {
  evaluateGroupSupplySectorStatus,
  shouldReopenForGroupSupply,
} from "@/lib/corporations/groups/rules/supplyFocus";

interface FundedZeroSalesInput {
  ctx: NppCorpDecisionContext;
  operator: OperatorPermissions;
  sectors: CorporateSector[];
  divestedSectorIds: ObjectId[];
  newlyMothballedIds: Set<string>;
  sectorUpdates: NppCorpDecision["sectorUpdates"];
  now: Date;
}

/**
 * 2e. Funded market: an AI-run corporation mothballs at most one plant per turn
 * that has sold nothing for {@link AI_ZERO_SALES_MOTHBALL_TURNS} settled turns,
 * matching the one-plant-per-turn reopening cadence in `glutMothballing.ts`.
 * Its wages and site bills buy nothing; the glut restart brings it back when the
 * market's price recovers. Player autopilot and caretakers never do this.
 */
export function pushFundedZeroSalesMothballs({
  ctx,
  operator,
  sectors,
  divestedSectorIds,
  newlyMothballedIds,
  sectorUpdates,
  now,
}: FundedZeroSalesInput): void {
  if (
    ctx.transitionFirstFundedTurn != null &&
    operator.role === "npp" &&
    !ctx.corp.countryOwnerId
  ) {
    // Funded restart: under the Group Supply objective, reopen cold plants
    // feeding an active group deficit first before falling back to open-market pressure.
    const isRestartEligible = (s: CorporateSector) =>
      !divestedSectorIds.some((d) => d.equals(s._id)) &&
      !(s.sectorType === "extraction" && s.capacityUtilization === 0);
    let groupReopen: CorporateSector | null = null;
    if (ctx.groupSupplyNeeds && ctx.groupSupplyNeeds.size > 0) {
      let bestMissing = 0;
      for (const s of sectors) {
        if (s.mothballed !== true || !isRestartEligible(s)) continue;
        const status = evaluateGroupSupplySectorStatus(s, ctx.groupSupplyNeeds, ctx.turn);
        if (!shouldReopenForGroupSupply(status)) continue;
        if (
          !groupReopen ||
          status.missingUnits > bestMissing ||
          (status.missingUnits === bestMissing && s._id.toString() < groupReopen._id.toString())
        ) {
          groupReopen = s;
          bestMissing = status.missingUnits;
        }
      }
    }
    const reopen =
      groupReopen ??
      (ctx.fundedRestartPressureOf
        ? chooseFundedRestart(sectors, ctx.fundedRestartPressureOf, isRestartEligible)
        : null);
    if (reopen)
      sectorUpdates.push({
        filter: { _id: reopen._id, mothballed: true },
        update: {
          $set: {
            mothballed: false,
            producerZeroSalesTurns: 0,
            fundedLowSaleTurns: 0,
            pnlLossTurns: 0,
            updatedAt: now,
          },
        },
      });
    const captive = (ctx.captiveDeliveryStage ?? 0) >= 1;
    let mothballedThisTurn = 0;
    for (const sector of sectors) {
      if (mothballedThisTurn >= 1) break;
      if (reopen && sector._id.equals(reopen._id)) continue;
      const id = sector._id.toString();
      if (sector.mothballed === true || newlyMothballedIds.has(id)) continue;
      if (inManualRestartGrace(sector, ctx.turn)) continue;
      if (
        ctx.groupSupplyNeeds &&
        evaluateGroupSupplySectorStatus(sector, ctx.groupSupplyNeeds, ctx.turn).hasDeficit
      )
        continue;
      const receipt = sector.producerSettlement;
      if (
        captive &&
        receipt != null &&
        (receipt.turn === ctx.turn - 1 || receipt.turn === ctx.turn) &&
        (ctx.fundedWorldEpoch == null || receipt.worldEpoch === ctx.fundedWorldEpoch) &&
        offtakeUnits({
          soldUnits: receipt.soldUnits,
          products: receipt.products ?? undefined,
        }) > 0
      )
        continue;
      if ((sector.producerZeroSalesTurns ?? 0) < AI_ZERO_SALES_MOTHBALL_TURNS) continue;
      sectorUpdates.push({
        filter: { _id: sector._id, mothballed: { $ne: true } },
        update: { $set: { mothballed: true, updatedAt: now } },
      });
      newlyMothballedIds.add(id);
      mothballedThisTurn += 1;
    }
  }
}
