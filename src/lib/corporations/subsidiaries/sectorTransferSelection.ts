import type { Db, ObjectId } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { shareOrdersCollection } from "@/lib/db/repositories/shareOrders";
import { shareListingsCollection } from "@/lib/db/repositories/shareListings";
import { fail, type SubsidiaryCommandResult } from "./commandTypes";

export async function selectTransferSectors(
  db: Db,
  input: {
    parentId: ObjectId;
    sectorType: OperatingSectorType;
    sectorTypes?: OperatingSectorType[];
    sectorIds?: string[];
  }
): Promise<SubsidiaryCommandResult<{ sectors: CorporateSector[] }>> {
  const types = input.sectorTypes ?? [input.sectorType];
  if (
    types.length === 0 ||
    !types.includes(input.sectorType) ||
    new Set(types).size !== types.length
  )
    return fail("Choose distinct sector types including the primary type.");
  const available = await corporateSectorsCollection(db)
    .find({ corporationId: input.parentId, sectorType: { $in: types } })
    .toArray();
  if (available.length === 0) return fail("The parent does not operate any sector of that type.");
  const ids = input.sectorIds;
  if (ids && (ids.length === 0 || new Set(ids).size !== ids.length))
    return fail("Choose at least one location without duplicates.");
  const wanted = ids && new Set(ids);
  const sectors = wanted
    ? available.filter((sector) => wanted.has(sector._id.toString()))
    : available;
  if (ids && sectors.length !== ids.length)
    return fail("One or more selected locations are unavailable for this sector.");
  return { ok: true, sectors };
}

/** Complete issued share ownership, including escrowed sales and unplaced float. */
export async function whollyOwnedBy(
  db: Db,
  child: Corporation,
  parentId: ObjectId
): Promise<boolean> {
  const total = child.totalShares;
  if (!Number.isSafeInteger(total) || total <= 0 || (child.publicFloat ?? 0) !== 0) return false;
  const [orders, listings] = await Promise.all([
    shareOrdersCollection(db)
      .find(
        { corporationId: child._id, type: "sell", status: "open" },
        { projection: { placerCorporationId: 1, sharesRemaining: 1, sharesDebitedAtCreation: 1 } }
      )
      .toArray(),
    shareListingsCollection(db)
      .find(
        { corporationId: child._id, status: "open" },
        { projection: { sellerCorporationId: 1, sharesRemaining: 1 } }
      )
      .toArray(),
  ]);
  let held = 0;
  const add = (shares: number, owner: ObjectId | null | undefined): boolean => {
    if (!Number.isSafeInteger(shares) || shares < 0) return false;
    if (shares === 0) return true;
    if (!owner?.equals(parentId)) return false;
    held += shares;
    return Number.isSafeInteger(held);
  };
  for (const row of child.shareholders ?? []) if (!add(row.shares, row.corporationId)) return false;
  const tableHeld = held;
  let legacyReserved = 0;
  for (const row of orders) {
    if (!Number.isSafeInteger(row.sharesRemaining) || row.sharesRemaining < 0) return false;
    if (row.sharesRemaining && !row.placerCorporationId?.equals(parentId)) return false;
    if (row.sharesDebitedAtCreation) {
      if (!add(row.sharesRemaining, row.placerCorporationId)) return false;
    } else {
      legacyReserved += row.sharesRemaining;
      if (!Number.isSafeInteger(legacyReserved) || legacyReserved > tableHeld) return false;
    }
  }
  for (const row of listings) if (!add(row.sharesRemaining, row.sellerCorporationId)) return false;
  return held === total;
}
