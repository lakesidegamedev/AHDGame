import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { fenceEconomicTurn } from "@/lib/api/withAtomicEconomicCommand";
/**
 * Move CAMPAIGN FUNDS into the treasury of a union you lead.
 *
 * Dues are the only other inflow and require an existing membership, so a new
 * union otherwise cannot afford an organizing drive.
 *
 * Campaign funds rather than personal wealth, matching what founding costs:
 * backing a union is political spending. Personal wealth is deliberately
 * excluded so a rich character cannot bankroll labour out of pocket or launder
 * funds between their own balances.
 *
 * Head-only on purpose: letting any character push money into any union would
 * be a clean, untraceable channel between players, the shape of alt-funding
 * rings.
 */
import type { Db } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { getHomeCurrency } from "@/lib/currency/characterFunds";
import { resolveOwnedUnion } from "./unionActions";
import type { UnionActionResult } from "./unionActions";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { unionsCollection } from "@/lib/db/repositories/unions";

/**
 * Smallest contribution worth a write. Not a balance question: it stops a
 * fractional-amount request from spending a turn's rate limit on a treasury
 * movement that rounds to nothing.
 */
const MIN_UNION_CONTRIBUTION = 1;

/**
 * Fund the treasury of the union `character` leads.
 *
 * The debit is the same conditional single-document guard every other cash
 * spend uses, so two concurrent contributions can never both pass on a stale
 * balance. If the treasury credit then fails the cash is refunded, so the
 * failure mode is "nothing happened", never "charged for nothing".
 */
export async function fundUnionTreasury(
  db: Db,
  character: Character,
  unionId: string,
  amount: number
): Promise<UnionActionResult> {
  return withAtomicResult(db, (transactionDb) =>
    runInTransaction(transactionDb, character, unionId, amount)
  );
}

async function runInTransaction(
  db: Db,
  character: Character,
  unionId: string,
  amount: number
): Promise<UnionActionResult> {
  const turnBusy = await fenceEconomicTurn(db);
  if (turnBusy) return turnBusy;

  const resolved = await resolveOwnedUnion(db, character, unionId);
  if (!resolved.ok) return resolved;
  const { union } = resolved;

  if (!Number.isFinite(amount) || amount < MIN_UNION_CONTRIBUTION) {
    return {
      ok: false,
      status: 400,
      error: `Enter an amount of at least ${MIN_UNION_CONTRIBUTION}.`,
    };
  }
  // Whole units only: the treasury is displayed rounded, so a fractional
  // contribution would read as money that vanished.
  const contribution = Math.floor(amount);

  const forexEnabled = await isForexEnabled();
  const preset = await getGameStatePresetOrDefault(db);
  const homeCurrency = getHomeCurrency(character, preset);
  // Campaign funds live in `currencyBalances.campaign` post-forex and on the
  // legacy `funds` field before it, the same resolution `directAction` does.
  const useForexCampaignBalance =
    forexEnabled && typeof character.currencyBalances?.campaign === "number";
  const campaignFundsField = useForexCampaignBalance ? "currencyBalances.campaign" : "funds";

  // Conditional single-document debit: two concurrent contributions can never
  // both pass on a stale balance, and the balance can never go negative.
  const debited = await charactersCollection(db).findOneAndUpdate(
    { _id: character._id, [campaignFundsField]: { $gte: contribution } },
    { $inc: { [campaignFundsField]: -contribution }, $set: { updatedAt: new Date() } },
    { returnDocument: "after" }
  );
  if (!debited) {
    const available = useForexCampaignBalance
      ? (character.currencyBalances?.campaign ?? 0)
      : (character.funds ?? 0);
    return {
      ok: false,
      status: 402,
      error: `You do not have ${contribution.toLocaleString()} ${homeCurrency} in campaign funds (you have ${Math.floor(available).toLocaleString()}).`,
    };
  }

  const credited = await unionsCollection(db).updateOne(
    { _id: union._id },
    { $inc: { treasury: contribution }, $set: { updatedAt: new Date() } }
  );
  if (credited.matchedCount !== 1) throw new Error("Union treasury recipient is missing");

  return {
    ok: true,
    status: 200,
    contributed: contribution,
    currency: homeCurrency,
    treasury: (union.treasury ?? 0) + contribution,
  };
}
