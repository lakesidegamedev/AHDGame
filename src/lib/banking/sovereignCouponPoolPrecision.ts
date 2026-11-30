import type { Db } from "mongodb";
import { bondMarketPoolsCollection } from "@/lib/db/repositories/bondMarketPools";
import type { BankingTransition, TransitionLeg } from "./rules/boundary";
import { cashDeltaIsRepresented } from "./rules/representedCashDelta";
import type { CouponCashWitnessContext } from "./fundedCouponPayeeWitness";

/** Keep the whole frozen coupon credit when the pool cannot add it as one double. */
export async function preserveSovereignCouponPoolCash(
  db: Db,
  transition: BankingTransition,
  balances: CouponCashWitnessContext["bondPoolBalances"]
): Promise<BankingTransition> {
  const credit = transition.legs.find(
    (leg) => leg.kind === "credit" && leg.collection === "bondMarketPools"
  );
  const poolId = credit?.filter?._id;
  if (!credit || typeof poolId !== "string") return transition;
  const opening = balances.get(poolId);
  const openingCash = opening?.cashLocal ?? 0;
  // Ordinary balances use the cohort read. A pool near the precision boundary
  // may have moved in a different Treasury's lane since that read.
  if (
    !opening?.cashRemainderLocal &&
    openingCash + credit.amount < 2 ** 45 &&
    cashDeltaIsRepresented(openingCash, credit.amount)
  )
    return transition;
  const pool = await bondMarketPoolsCollection<{
    _id: string;
    cashLocal?: number;
    cashRemainderLocal?: number;
  }>(db).findOne({ _id: poolId }, { projection: { cashLocal: 1, cashRemainderLocal: 1 } });
  if (!pool) return transition;
  const cash = pool.cashLocal ?? 0;
  const openingRemainder = pool.cashRemainderLocal ?? 0;
  if (openingRemainder === 0 && cashDeltaIsRepresented(cash, credit.amount)) return transition;

  const available = credit.amount + openingRemainder;
  const increment = 2 ** (Math.floor(Math.log2(Math.max(1, cash + available))) - 52);
  const mainCredit = Math.floor(available / increment) * increment;
  if (!cashDeltaIsRepresented(cash, mainCredit)) return transition;
  const remainderDelta = credit.amount - mainCredit;
  const legs: TransitionLeg[] = [];
  if (remainderDelta < 0)
    legs.push({
      ...credit,
      kind: "debit",
      amount: -remainderDelta,
      path: "cashRemainderLocal",
      filter: { _id: poolId, cashRemainderLocal: { $gte: -remainderDelta } },
      note: "Release funded coupon cash carried below the pool increment",
    });
  if (mainCredit > 0) legs.push({ ...credit, amount: mainCredit });
  if (remainderDelta > 0)
    legs.push({
      ...credit,
      amount: remainderDelta,
      path: "cashRemainderLocal",
      note: "Hold funded coupon cash below the pool increment",
    });
  return { ...transition, legs: transition.legs.flatMap((leg) => (leg === credit ? legs : [leg])) };
}
