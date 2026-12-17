import type { ObjectId } from "mongodb";

export type AcquisitionOfferStatus =
  "pending" | "accepted" | "rejected" | "withdrawn" | "expired" | "failed";

/**
 * Terminal money-safe state: execution moved money and then hit a failure it
 * cannot resume past (e.g. a payout recipient that no longer exists). The
 * settlement compensated what it could (refund of the undelivered remainder)
 * and the offer must NOT return to `pending`: a retry would re-debit and
 * re-pay. CEOs open a new offer instead.
 */

/**
 * What happens to the target when an offer settles. `merge` (the default for
 * every offer written before this field existed) folds the target's sectors and
 * cash into the acquirer and deletes the shell. `subsidiary` keeps the target as
 * a distinct corporation: the acquirer becomes its sole shareholder and the
 * existing subsidiary machinery (derived >50% control plus the formalization
 * marker) takes over.
 */
export type AcquisitionOutcome = "merge" | "subsidiary";

/** Who opened the offer. Absent on legacy offers, which are buyer-initiated. */
export type AcquisitionOfferInitiator = "acquirer" | "seller";

/**
 * An agreed corp-to-corp acquisition offer: either buyer-initiated (the acquirer's
 * CEO offers to buy the target, and the target's CEO accepts or rejects) or
 * seller-initiated (a parent CEO offers to sell one of its formalized subsidiaries
 * to a player-run buyer corporation, and the buyer's CEO chooses subsidiary or merge
 * on accept). Stored in the `acquisitionOffers` collection.
 */
export interface AcquisitionOffer {
  _id: ObjectId;
  acquirerCorporationId: ObjectId;
  targetCorporationId: ObjectId;
  /** Present on seller-initiated subsidiary sales: the controlling parent corporation. */
  sellerCorporationId?: ObjectId;
  /** Absent on legacy buyer-initiated offers. */
  initiatedBy?: AcquisitionOfferInitiator;
  /** The proposing CEO character at propose time (acquirer CEO or selling parent CEO). */
  proposedByCharacterId: ObjectId;
  /** The proposing user (for authorization checks on withdraw). */
  proposedByUserId?: ObjectId;
  /**
   * Absent on legacy buyer-initiated offers (which merge) and on pending
   * seller-initiated offers until the buyer chooses an outcome on accept.
   */
  outcome?: AcquisitionOutcome;
  /** Immutable site admission captured before a merger may move money. */
  foreignOperationAdmission?: {
    version: 1;
    acquirerCorporationId: ObjectId;
    targetCorporationId: ObjectId;
    subsidiary?: true;
    sites: Array<{ siteId: ObjectId; stateId: string; countryId: string; sectorType: string }>;
  };
  /** Agreed all-in price for the whole target, in ₳ (anchor units). */
  priceAnchor: number;
  /** Canonical target valuation captured at propose time (₳) — display + fair-value floor. */
  targetValuationAnchor: number;
  status: AcquisitionOfferStatus;
  createdAtTurn: number;
  expiresAtTurn: number;
  resolvedAtTurn?: number;
  createdAt: Date;
  updatedAt: Date;
}
