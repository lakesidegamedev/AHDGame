import { NextResponse } from "next/server";
import type { AnyBulkWriteOperation, Db } from "mongodb";
import type { z } from "zod";
import { errorResponse } from "@/lib/api/errors";
import type { CeoActor } from "@/lib/api/corporations/resolveQuery";
import type { companyControlsSchema } from "@/lib/api/schemas/corporations";
import type { CorporateSector, Corporation } from "@/lib/db/types/corporation";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { getMarketSystemMode, isMarketSystemMode, marketAtLeast } from "@/lib/market/featureFlag";
import { capacityLocked } from "@/lib/corporations/rules/capacityLocked";
import { siteControlsUpdate } from "@/lib/corporations/rules/companyControls";
import { outputCommodities } from "@/lib/corporations/rules/primaryOutput";
import { ownerRestartFields } from "@/lib/corporations/commands/sectorOperations/ownerRestart";
import { logEconomicAction } from "@/lib/corporations/economicActionLog";
import { getCurrentTurn } from "@/lib/turn/currentTurn";

/** Applies what the CEO moved on the control panel to every site it reaches. Budgets and the dividend keep their own endpoints. */
export async function setCompanyControls(
  db: Db,
  corporation: Corporation,
  user: CeoActor,
  controls: z.infer<typeof companyControlsSchema>
) {
  const { expansion, ...change } = controls;
  const mode = await getMarketSystemMode();
  if (!isMarketSystemMode(mode) || !marketAtLeast(mode, "plants"))
    return errorResponse(400, "These controls are not available in this world");

  const now = new Date();
  const turn = await getCurrentTurn(db);
  let changedSites = 0;
  if (change.pricing || change.production || change.wage !== undefined) {
    const sites = await corporateSectorsCollection(db)
      .find(
        { corporationId: corporation._id },
        {
          projection: {
            sectorType: 1,
            strategyId: 1,
            pricingPosture: 1,
            priceFloorMarkup: 1,
            priceHoldTurns: 1,
            inputBuying: 1,
            goodPricing: 1,
            productionPolicy: 1,
            activeCapacityPercent: 1,
            mothballed: 1,
            wageLevel: 1,
            forSale: 1,
            constructionPropertyTransition: 1,
            constructionFinancing: 1,
          },
        }
      )
      .toArray();
    const writes: AnyBulkWriteOperation<CorporateSector>[] = [];
    for (const site of sites) {
      const update = siteControlsUpdate({ site, goods: outputCommodities(site) }, change, {
        now,
        capacityLocked: capacityLocked(site),
        restartFields: ownerRestartFields(turn),
      });
      if (update)
        writes.push({
          updateOne: { filter: { _id: site._id, corporationId: corporation._id }, update },
        });
    }
    if (writes.length > 0) await corporateSectorsCollection(db).bulkWrite(writes);
    changedSites = writes.length;
  }
  if (expansion) {
    await corporationsCollection(db).updateOne(
      { _id: corporation._id },
      expansion.sharePct > 0
        ? {
            $set: {
              "expansion.sharePct": expansion.sharePct,
              "expansion.focus": expansion.focus,
              updatedAt: now,
            },
          }
        : // The savings were only ever a claim on company cash, so switching it off frees them.
          { $unset: { expansion: "" }, $set: { updatedAt: now } }
    );
  }

  void logEconomicAction(db, {
    characterId: corporation.ceoId,
    userId: user.userId,
    actionType: "growSector",
    turn,
    characterName: corporation.name,
    countryId: corporation.countryId,
    result: {
      success: true,
      message: `Company controls set (${Object.keys(controls).join(", ")}) across ${changedSites} sites`,
    },
  }).catch(() => {});
  return NextResponse.json({ success: true, changedSites });
}
