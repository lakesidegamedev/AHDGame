import type { Corporation, ShareOrder } from "@/lib/db/types/corporation";
import type { ShareListing } from "@/lib/db/types/shareListings";

type ShareLedgerCorporation = Pick<Corporation, "_id" | "shareholders" | "publicFloat">;
type ShareLedgerListing = Pick<ShareListing, "corporationId" | "status" | "sharesRemaining">;
type ShareLedgerSellOrder = Pick<
  ShareOrder,
  | "corporationId"
  | "type"
  | "status"
  | "sharesRemaining"
  | "placerCorporationId"
  | "sharesDebitedAtCreation"
>;

/**
 * Compute the number of shares accounted for in a corporation's books.
 *
 * Invariant: `corporation.totalShares === computeAccountedShares(corp, openListings, openSellOrders)`
 * at all times. Any drift indicates a bug in a share-mutation path or residual
 * data corruption from a past bug.
 *
 * Components:
 * - `shareholders.shares`: live positions (listings and debited sell orders already
 *   debited these at creation)
 * - `publicFloat`: unowned shares available on the public market
 * - open shareListings' `sharesRemaining`: shares debited from holders and
 *   reserved for private sale
 * - open shareOrders' `sharesRemaining`: shares debited from holders and
 *   reserved for limit sell (corporate orders or `sharesDebitedAtCreation: true`)
 *
 * Legacy character sell orders without `sharesDebitedAtCreation: true` keep
 * their shares in the shareholder entry and must not be counted twice.
 * Corporate sell reservations count even when the legacy row has no flag.
 */
export function computeAccountedShares(
  corp: ShareLedgerCorporation,
  openListings: ShareLedgerListing[],
  openSellOrders: ShareLedgerSellOrder[]
): number {
  return shareLedgerBreakdown(corp, openListings, openSellOrders).accountedShares;
}

export function shareLedgerBreakdown(
  corp: ShareLedgerCorporation,
  openListings: ShareLedgerListing[],
  openSellOrders: ShareLedgerSellOrder[]
) {
  const corpIdStr = corp._id.toString();

  const registeredShares = (corp.shareholders ?? []).reduce((s, sh) => s + (sh.shares ?? 0), 0);
  const publicFloat = corp.publicFloat ?? 0;

  const listedShares = openListings
    .filter((l) => l.corporationId.toString() === corpIdStr && l.status === "open")
    .reduce((s, l) => s + (l.sharesRemaining ?? 0), 0);

  const reservedSellShares = openSellOrders
    .filter(
      (o) =>
        o.corporationId.toString() === corpIdStr &&
        o.type === "sell" &&
        o.status === "open" &&
        (!!o.placerCorporationId || o.sharesDebitedAtCreation === true)
    )
    .reduce((s, o) => s + (o.sharesRemaining ?? 0), 0);

  return {
    registeredShares,
    listedShares,
    reservedSellShares,
    accountedShares: registeredShares + publicFloat + listedShares + reservedSellShares,
  };
}
