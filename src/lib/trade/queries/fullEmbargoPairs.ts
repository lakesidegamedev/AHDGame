import type { Db } from "mongodb";
import type { TradeEmbargo } from "@/lib/db/types/tradeEmbargo";
import { tradeEmbargoesCollection } from "@/lib/db/repositories/tradeEmbargoes";
import { fullEmbargoPairs, type FullEmbargoPair } from "@/lib/trade/rules/fullEmbargoPairs";

/** Country pairs under total two-way sanctions this turn. */
export async function loadFullEmbargoPairs(
  db: Db,
  currentTurn: number
): Promise<FullEmbargoPair[]> {
  const lanes = await tradeEmbargoesCollection<TradeEmbargo>(db)
    .find(
      {
        commodity: "all",
        mode: "block",
        $or: [{ expiresTurn: { $exists: false } }, { expiresTurn: { $gte: currentTurn } }],
      },
      {
        projection: {
          _id: 0,
          sourceCountry: 1,
          targetCountry: 1,
          commodity: 1,
          direction: 1,
          mode: 1,
          expiresTurn: 1,
          createdTurn: 1,
        },
      }
    )
    .toArray();
  return fullEmbargoPairs(lanes, currentTurn);
}

/** Why a bank may not lend across this border, or null when it may. */
export async function crossBorderLendingRefusal(
  db: Db,
  lenderCountryId: string | undefined,
  borrowerCountryId: string | undefined,
  currentTurn: number
): Promise<string | null> {
  if (!lenderCountryId || !borrowerCountryId || lenderCountryId === borrowerCountryId) return null;
  const blocked = (await loadFullEmbargoPairs(db, currentTurn)).some(
    ({ countries }) =>
      countries.includes(lenderCountryId) && countries.includes(borrowerCountryId)
  );
  return blocked
    ? "Full sanctions between the bank's country and the borrower's country block new loans"
    : null;
}
