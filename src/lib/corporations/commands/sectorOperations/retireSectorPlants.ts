import { NextResponse } from "next/server";
import type { Db } from "mongodb";
import { errorResponse } from "@/lib/api/errors";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { seedPlantLedger } from "@/lib/corporations/plantLedger";
import {
  plantRetirementEffect,
  plantRetirementQuote,
} from "@/lib/corporations/rules/plantRetirement";
import {
  hasProtectedConstructionProperty,
  unprotectedConstructionPropertyFilter,
} from "@/lib/corporations/securedConstructionProperty";
import { logEconomicAction } from "@/lib/corporations/economicActionLog";
import { invalidateSectorSnapshotCache } from "@/lib/corporations/sectorSnapshotCache";

export async function retireSectorPlants(
  db: Db,
  corporation: Corporation,
  sector: CorporateSector,
  request: { plants: number; snapshot: string },
  currentTurn: number,
  now: Date,
  userId: string
) {
  if (hasProtectedConstructionProperty(sector)) {
    return errorResponse(409, "Release the construction financing before retiring these plants.");
  }
  const quote = plantRetirementQuote(sector);
  if (!quote || quote.snapshot !== request.snapshot) {
    return errorResponse(
      409,
      "These plants have changed. Refresh the site and review the retirement again."
    );
  }
  const effect = plantRetirementEffect(quote, request.plants);
  if (!effect) return errorResponse(400, "Keep at least one completed plant at this site.");

  const ledger = seedPlantLedger(sector, effect.remainingUnits);
  const changed = await corporateSectorsCollection(db).updateOne(
    {
      _id: sector._id,
      corporationId: corporation._id,
      forSale: null,
      capitalStock: quote.installedUnits,
      capacityBookAnchor: sector.capacityBookAnchor ?? { $exists: false },
      strategyId: sector.strategyId ?? { $exists: false },
      updatedAt: sector.updatedAt ?? { $exists: false },
      ...unprotectedConstructionPropertyFilter(),
    },
    {
      $set: {
        capitalStock: effect.remainingUnits,
        plantCount: ledger.plantCount,
        plantUnitRemainder: sector.plantUnitRemainder ?? ledger.plantUnitRemainder,
        ...(sector.operatingCapacityUnits != null && {
          operatingCapacityUnits: Math.min(sector.operatingCapacityUnits, effect.remainingUnits),
        }),
        ...(quote.bookValueAnchor != null &&
          effect.removedBookValueAnchor != null && {
            capacityBookAnchor: quote.bookValueAnchor - effect.removedBookValueAnchor,
          }),
        updatedAt: now,
      },
    }
  );
  if (changed.matchedCount !== 1) {
    return errorResponse(
      409,
      "These plants have changed. Refresh the site and review the retirement again."
    );
  }
  const message = `Retired ${request.plants} ${request.plants === 1 ? "plant" : "plants"} at this site.`;
  void logEconomicAction(db, {
    characterId: corporation.ceoId,
    userId,
    actionType: "retireSectorPlants",
    targetState: sector.stateId,
    turn: currentTurn,
    characterName: corporation.name,
    countryId: sector.countryId ?? corporation.countryId,
    result: { success: true, message },
  }).catch(() => {});
  invalidateSectorSnapshotCache(db);
  return NextResponse.json({ success: true, ...effect, message });
}
