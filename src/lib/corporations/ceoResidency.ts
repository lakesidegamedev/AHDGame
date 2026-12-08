import type { Db, ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { closeCeoTenure } from "./ceoHistory";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

export function doesCeoResideAtHeadquarters(
  homeState: string | null | undefined,
  headquartersState: string | null | undefined
): boolean {
  return !!homeState && !!headquartersState && homeState === headquartersState;
}

export async function vacateCorporationCeo(
  db: Db,
  corporationId: ObjectId,
  now: Date = new Date()
) {
  // Capture the outgoing CEO before unsetting so we can close their tenure.
  const existing = await corporationsCollection(db).findOne(
    { _id: corporationId },
    { projection: { ceoId: 1 } }
  );
  await corporationsCollection(db).updateOne(
    { _id: corporationId },
    {
      $set: { ceoVacant: true, updatedAt: now },
      $unset: { ceoId: "", userId: "" },
    }
  );
  if (existing?.ceoId) {
    await closeCeoTenure(db, corporationId, {
      holderId: existing.ceoId,
      turn: await getCurrentTurn(db),
    });
  }
}

export async function findActiveResidentCeoCorporation(
  db: Db,
  ceoId: ObjectId,
  homeState: string
): Promise<Corporation | null> {
  const corporation = await corporationsCollection(db).findOne({
    ceoId,
    ceoVacant: { $ne: true },
  });
  if (!corporation) return null;

  // National Corporations have RELAXED country-level residency: their CEO need not
  // reside in the HQ state. They are also not eligible for combined relocation,
  // so report null without vacating.
  if (isStateOwned(corporation)) return null;

  if (doesCeoResideAtHeadquarters(homeState, corporation.headquartersState)) {
    return corporation;
  }

  // CEO no longer resides at HQ, so not eligible for combined relocation. We do
  // NOT vacate here: this runs in GET (preview) and POST (action) contexts, and
  // mutating on a read would strip CEO status on page load. Vacating is handled
  // by the routes performing the actual move (performRelocation,
  // relocateHeadquarters, admin HQ route).
  return null;
}
