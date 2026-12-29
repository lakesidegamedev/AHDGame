/**
 * Loads everything the studio and its write routes need in one place, so the
 * routes stay thin and agree on flags, eligibility and revenue figures.
 */
import { ObjectId, type Db } from "mongodb";
import { getGameStateCore } from "@/lib/gameState";
import { getCurrentTurn } from "@/lib/currentTurn";
import { loadValuationFxRates } from "@/lib/currency/corporationCapital";
import { getMarketSystemMode, marketAtLeast } from "@/lib/market/featureFlag";
import type { Corporation } from "@/lib/db/types/corporation";
import type { ProductVenture, VentureDomain } from "./types";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { productVenturesCollection } from "@/lib/db/repositories/productVentures";

export async function ventureDomainsEnabled(db: Db): Promise<Record<VentureDomain, boolean>> {
  const config = await gameConfigCollection(db).findOne(
    { _id: "default" },
    {
      projection: { marketSystemMode: 1, productLinesV2Enabled: 1, mediaProductSlatesEnabled: 1 },
    }
  );
  const mode = await getMarketSystemMode(config);
  return {
    media: config?.mediaProductSlatesEnabled === true,
    manufacturing: config?.productLinesV2Enabled === true && marketAtLeast(mode, "plants"),
  };
}

export async function loadVentureContext(db: Db, corporation: Corporation) {
  const [sectors, ventures, fxByCurrency, turn, gameState, enabled] = await Promise.all([
    corporateSectorsCollection(db).find({ corporationId: corporation._id }).toArray(),
    productVenturesCollection<ProductVenture>(db)
      .find({ corporationId: corporation._id.toString() })
      .sort({ startedTurn: -1 })
      .limit(40)
      .toArray(),
    loadValuationFxRates(db),
    getCurrentTurn(db),
    getGameStateCore(db),
    ventureDomainsEnabled(db),
  ]);
  const eligibility = {
    currentYear: gameState?.currentYear,
    techTreesEnabled: true,
    unlockedTechNodeIds: corporation.unlockedTechNodeIds,
    techDecadeLane: corporation.techDecadeLane,
  };
  return {
    sectors,
    ventures,
    fxByCurrency,
    turn,
    currentYear: gameState?.currentYear,
    eligibility,
    enabled,
  };
}

export function newVentureId(): string {
  return new ObjectId().toString();
}
