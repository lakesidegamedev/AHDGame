import type { Db } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

export async function retirePaidOffPersonalCredit(
  db: Db,
  borrowers: readonly Pick<Character, "lineOfCredit">[]
): Promise<boolean> {
  for (const { lineOfCredit } of borrowers) {
    for (const amounts of [lineOfCredit?.balances, lineOfCredit?.arrears]) {
      if (Object.values(amounts ?? {}).some((amount) => amount !== 0)) return false;
    }
  }

  const onlyId = { projection: { _id: 1 } };
  const pending = await Promise.all([
    bankMoneyMovesCollection(db).findOne({ kind: "line_of_credit", status: "partial" }, onlyId),
    charactersCollection(db).findOne({ "pendingLocSettlement.key": { $exists: true } }, onlyId),
    centralBanksCollection(db).findOne(
      {
        $or: [
          { pendingLocBookMutationId: { $exists: true } },
          { pendingLocReserveCredit: { $exists: true } },
        ],
      },
      onlyId
    ),
  ]);
  if (pending.some(Boolean)) return false;

  const result = await gameConfigCollection(db).updateOne(
    { _id: "default", personalLocClosed: true, lineOfCreditEnabled: { $ne: false } },
    { $set: { lineOfCreditEnabled: false } }
  );
  return result.modifiedCount === 1;
}
