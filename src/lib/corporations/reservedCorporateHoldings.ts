import type { Db, ObjectId } from "mongodb";
import { viewerRunsCorporation } from "@/lib/corporations/ceoActor";
import type { Corporation, ShareOrder } from "@/lib/db/types/corporation";
import type { ShareListing } from "@/lib/db/types/shareListings";
import { getControllingCorporateParent } from "@/lib/corporations/corporateOwnership";
import { shouldRedactCorporation } from "@/lib/corporations/redaction";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { shareOrdersCollection } from "@/lib/db/repositories/shareOrders";
import { shareListingsCollection } from "@/lib/db/repositories/shareListings";

export interface ReservedCorporatePosition {
  corporationId: ObjectId;
  shares: number;
}

type OpenCorpSell = Pick<
  ShareOrder,
  "corporationId" | "type" | "status" | "placerCorporationId" | "sharesRemaining"
>;
type OpenCorpListing = Pick<
  ShareListing,
  "corporationId" | "status" | "sellerCorporationId" | "sharesRemaining"
>;

/**
 * Corp-placed sell orders and listings debit the holder at creation, so the
 * cap table no longer shows those shares. They are still unsold: add them back
 * when deciding who controls a corporation.
 */
export function reservedCorporatePositions(
  orders: OpenCorpSell[],
  listings: OpenCorpListing[],
  targetCorpId: ObjectId
): ReservedCorporatePosition[] {
  const byPlacer = new Map<string, ReservedCorporatePosition>();
  const add = (id: ObjectId, shares: number) => {
    if (shares <= 0) return;
    const key = id.toString();
    const prev = byPlacer.get(key);
    if (prev) prev.shares += shares;
    else byPlacer.set(key, { corporationId: id, shares });
  };

  for (const order of orders) {
    if (order.type !== "sell" || order.status !== "open" || !order.placerCorporationId) continue;
    if (order.corporationId.toString() !== targetCorpId.toString()) continue;
    add(order.placerCorporationId, order.sharesRemaining ?? 0);
  }
  for (const listing of listings) {
    if (listing.status !== "open" || !listing.sellerCorporationId) continue;
    if (listing.corporationId.toString() !== targetCorpId.toString()) continue;
    add(listing.sellerCorporationId, listing.sharesRemaining ?? 0);
  }
  return [...byPlacer.values()];
}

/** Clone `corporation.shareholders` with reserved corp-sell/listing shares added back. */
export function corporationWithReservedHoldings(
  corporation: Corporation,
  reserved: ReservedCorporatePosition[]
): Corporation {
  if (reserved.length === 0) return corporation;
  const shareholders = [...(corporation.shareholders ?? [])];
  for (const row of reserved) {
    const idx = shareholders.findIndex((sh) => sh.corporationId?.equals(row.corporationId));
    if (idx >= 0) {
      shareholders[idx] = {
        ...shareholders[idx],
        shares: (shareholders[idx].shares ?? 0) + row.shares,
      };
    } else {
      shareholders.push({ corporationId: row.corporationId, shares: row.shares });
    }
  }
  return { ...corporation, shareholders };
}

export async function loadReservedCorporatePositions(
  db: Db,
  targetCorpId: ObjectId
): Promise<ReservedCorporatePosition[]> {
  const [orders, listings] = await Promise.all([
    shareOrdersCollection(db)
      .find({
        corporationId: targetCorpId,
        type: "sell",
        status: "open",
        placerCorporationId: { $exists: true },
      })
      .toArray(),
    shareListingsCollection(db)
      .find({
        corporationId: targetCorpId,
        status: "open",
        sellerCorporationId: { $exists: true },
      })
      .toArray(),
  ]);
  return reservedCorporatePositions(orders, listings, targetCorpId);
}

/** Batch loader for turn cleanup: reserved positions keyed by target corp id. */
export async function loadReservedCorporatePositionsByTarget(
  db: Db,
  targetCorpIds?: readonly ObjectId[]
): Promise<Map<string, ReservedCorporatePosition[]>> {
  if (targetCorpIds?.length === 0) return new Map();
  const targetFilter = targetCorpIds ? { corporationId: { $in: [...targetCorpIds] } } : {};
  const [orders, listings] = await Promise.all([
    shareOrdersCollection(db)
      .find({
        ...targetFilter,
        type: "sell",
        status: "open",
        placerCorporationId: { $exists: true },
      })
      .project<OpenCorpSell>({
        corporationId: 1,
        type: 1,
        status: 1,
        placerCorporationId: 1,
        sharesRemaining: 1,
      })
      .toArray(),
    shareListingsCollection(db)
      .find({
        ...targetFilter,
        status: "open",
        sellerCorporationId: { $exists: true },
      })
      .project<OpenCorpListing>({
        corporationId: 1,
        status: 1,
        sellerCorporationId: 1,
        sharesRemaining: 1,
      })
      .toArray(),
  ]);

  const grouped = new Map<
    string,
    { targetId: ObjectId; orders: OpenCorpSell[]; listings: OpenCorpListing[] }
  >();
  const rowsFor = (targetId: ObjectId) => {
    const key = targetId.toString();
    let rows = grouped.get(key);
    if (!rows) {
      rows = { targetId, orders: [], listings: [] };
      grouped.set(key, rows);
    }
    return rows;
  };
  for (const order of orders) rowsFor(order.corporationId).orders.push(order);
  for (const listing of listings) rowsFor(listing.corporationId).listings.push(listing);

  const map = new Map<string, ReservedCorporatePosition[]>();
  for (const [id, rows] of grouped) {
    map.set(id, reservedCorporatePositions(rows.orders, rows.listings, rows.targetId));
  }
  return map;
}

/**
 * Open corp-placed sell reservations this holder has against OTHER corps.
 * Used so a parent portfolio still shows a subsidiary it has listed for sale.
 */
export async function loadReservedPositionsPlacedBy(
  db: Db,
  placerCorpId: ObjectId
): Promise<Array<{ targetCorpId: ObjectId; shares: number }>> {
  const [orders, listings] = await Promise.all([
    shareOrdersCollection(db)
      .find({
        placerCorporationId: placerCorpId,
        type: "sell",
        status: "open",
      })
      .toArray(),
    shareListingsCollection(db)
      .find({
        sellerCorporationId: placerCorpId,
        status: "open",
      })
      .toArray(),
  ]);

  const byTarget = new Map<string, { targetCorpId: ObjectId; shares: number }>();
  const add = (targetCorpId: ObjectId, shares: number) => {
    if (shares <= 0) return;
    const key = targetCorpId.toString();
    const prev = byTarget.get(key);
    if (prev) prev.shares += shares;
    else byTarget.set(key, { targetCorpId, shares });
  };
  for (const order of orders) add(order.corporationId, order.sharesRemaining ?? 0);
  for (const listing of listings) add(listing.corporationId, listing.sharesRemaining ?? 0);
  return [...byTarget.values()];
}

/** Controlling parent, counting unsold shares still reserved on the order book. */
export async function resolveControllingCorporateParent(
  db: Db,
  corporation: Corporation
): Promise<ReturnType<typeof getControllingCorporateParent>> {
  const reserved = await loadReservedCorporatePositions(db, corporation._id);
  return getControllingCorporateParent(corporationWithReservedHoldings(corporation, reserved));
}

/**
 * True iff `viewerUserId` is the sitting CEO of the corporation that currently
 * controls `corporation` (>50% voting power, reserved corp sells counted).
 *
 * Private-corp redaction treats this viewer as an insider: a spin-off subsidiary
 * is run by an NPP (or another player), so the parent CEO is not `corp.userId`
 * and would otherwise get the outsider payload. The corporation detail GET
 * already special-cases this; satellite routes (bonds, history, …) must too.
 */
export async function isSittingCeoOfControllingParent(
  db: Db,
  corporation: Corporation,
  viewerUserId: string | undefined | null,
  viewerCharacterId?: string | null
): Promise<boolean> {
  if (!viewerUserId) return false;
  const controllingParent = await resolveControllingCorporateParent(db, corporation);
  if (!controllingParent) return false;
  const parent = await corporationsCollection(db).findOne(
    { _id: controllingParent.corporationId },
    { projection: { userId: 1, ceoId: 1, ceoType: 1, caretakerCeo: 1, ceoVacant: 1 } }
  );
  return parent != null && viewerRunsCorporation(parent, viewerUserId, viewerCharacterId);
}

/**
 * Private-corp redaction for satellite routes, applying the same insider rule
 * as GET /api/corporations/[id]: the corp's own CEO, admins, moderators in mod
 * view, and the sitting CEO of the controlling parent corporation all see the
 * books. Read access only; management actions keep their own CEO checks.
 */
export async function shouldRedactCorporationForViewer(
  db: Db,
  corporation: Corporation,
  viewerUserId: string | undefined | null,
  viewerIsAdmin: boolean,
  viewerHasModeratorOverride = false,
  viewerCharacterId?: string | null
): Promise<boolean> {
  if (
    !shouldRedactCorporation(
      corporation,
      viewerUserId ?? undefined,
      viewerIsAdmin,
      viewerHasModeratorOverride,
      viewerCharacterId
    )
  ) {
    return false;
  }
  return !(await isSittingCeoOfControllingParent(db, corporation, viewerUserId, viewerCharacterId));
}
