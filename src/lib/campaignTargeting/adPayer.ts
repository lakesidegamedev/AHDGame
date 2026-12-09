import type { Db, ObjectId } from "mongodb";
import { conflict, notFound } from "@/lib/api/errors";
import { charactersCollection } from "@/lib/db/repositories/characters";

/** Price the debit against the payer in the purchase transaction. Managers can pay for another character. */
export async function currentAdPayerActions(
  db: Db,
  payerId: ObjectId,
  actions: number,
  funds: number,
  forex: boolean
) {
  const payer = await charactersCollection(db).findOne(
    { _id: payerId },
    { projection: { actions: 1, funds: 1, "currencyBalances.campaign": 1 } }
  );
  if (!payer) throw notFound("Paying character not found");
  const available = payer.actions ?? 0;
  if (available < actions)
    throw conflict(
      `This purchase needs ${actions} action${actions === 1 ? "" : "s"}. You have ${available}.`
    );
  const balance = forex ? payer.currencyBalances?.campaign : payer.funds;
  if ((balance ?? 0) < funds)
    throw conflict("Your character needs more campaign cash for this purchase.");
  return available;
}
