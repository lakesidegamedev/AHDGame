import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { DefenceBoardOffer } from "@/lib/db/types/defenceBoardOffer";

/**
 * The ministry's posted requirements.
 *
 * Reads are always scoped by country and state: the board is national, and a company may
 * only see the country it can legally supply.
 */
export function defenceBoardOffersCollection(db: Db) {
  return db.collection<DefenceBoardOffer>("defenceBoardOffers");
}

/** Every open requirement a country is currently posting. */
export async function listOpenBoardOffers(db: Db, countryId: string): Promise<DefenceBoardOffer[]> {
  return defenceBoardOffersCollection(db)
    .find({ countryId: countryId as CountryId, status: "open" })
    .sort({ postedTurn: -1 })
    .toArray();
}

/**
 * Postings that have left the board: signed by a corporation, or withdrawn unsigned.
 *
 * Sorted by posting turn rather than closing turn: every posting lives the same fixed
 * number of turns, so the newest posting is the newest outcome on either path.
 */
export async function listClosedBoardOffers(
  db: Db,
  countryId: string,
  limit: number
): Promise<DefenceBoardOffer[]> {
  return defenceBoardOffersCollection(db)
    .find({ countryId: countryId as CountryId, status: { $in: ["taken", "expired"] } })
    .sort({ postedTurn: -1 })
    .limit(Math.max(1, Math.floor(limit)))
    .toArray();
}

/** Open requirements across many countries, for one board build. */
export async function listOpenBoardOffersForCountries(
  db: Db,
  countryIds: readonly string[]
): Promise<DefenceBoardOffer[]> {
  if (countryIds.length === 0) return [];
  return defenceBoardOffersCollection(db)
    .find({ countryId: { $in: countryIds as CountryId[] }, status: "open" })
    .toArray();
}

/** Withdraw every offer whose life ran out. One write, whatever the country count. */
export async function expireBoardOffers(db: Db, turn: number): Promise<number> {
  const res = await defenceBoardOffersCollection(db).updateMany(
    { status: "open", expiresTurn: { $lte: turn } },
    { $set: { status: "expired" } }
  );
  return res.modifiedCount;
}

/**
 * Take an offer off the board, atomically.
 *
 * Guarded on `open` and on the expiry so two companies clicking the same posting, or a
 * click landing after the sweep withdrew it, resolve to exactly one winner.
 */
export async function claimBoardOffer(
  db: Db,
  offerId: ObjectId,
  corporationId: ObjectId,
  turn: number
): Promise<DefenceBoardOffer | null> {
  const res = await defenceBoardOffersCollection(db).findOneAndUpdate(
    { _id: offerId, status: "open", expiresTurn: { $gt: turn } },
    { $set: { status: "taken", takenBy: corporationId, takenTurn: turn } },
    { returnDocument: "after" }
  );
  return res ?? null;
}

/** Attach the contract a signed offer became. */
export async function attachBoardOfferContract(
  db: Db,
  offerId: ObjectId,
  contractId: ObjectId
): Promise<void> {
  await defenceBoardOffersCollection(db).updateOne({ _id: offerId }, { $set: { contractId } });
}

/** Put an offer back on the board when signing failed after it was claimed. */
export async function reopenBoardOffer(db: Db, offerId: ObjectId): Promise<void> {
  await defenceBoardOffersCollection(db).updateOne(
    { _id: offerId, status: "taken", contractId: { $exists: false } },
    { $set: { status: "open" }, $unset: { takenBy: "", takenTurn: "" } }
  );
}

/** One requirement by id, for a signing request. */
export async function getBoardOffer(db: Db, offerId: ObjectId): Promise<DefenceBoardOffer | null> {
  return defenceBoardOffersCollection(db).findOne({ _id: offerId });
}
