import type { TransitionLeg } from "@/lib/banking/rules/boundary";
import { cashDeltaIsRepresented } from "@/lib/banking/rules/representedCashDelta";

type PoolCash = { cashLocal: number; cashRemainderLocal?: number };

export function splitEquityPoolCashLeg(leg: TransitionLeg, pool: PoolCash): TransitionLeg[] {
  const signed = leg.kind === "debit" ? -leg.amount : leg.amount;
  const { cashLocal, cashRemainderLocal = 0 } = pool;
  if (cashRemainderLocal === 0 && cashDeltaIsRepresented(cashLocal, signed)) return [leg];
  if (signed < 0 && -signed - cashLocal > cashRemainderLocal) return [leg];

  const closingCash = cashLocal + signed + cashRemainderLocal;
  const magnitude = Math.max(1, cashLocal, closingCash);
  const increment = 2 ** (Math.floor(Math.log2(magnitude)) - 52);
  const mainDelta = Math.floor((signed + cashRemainderLocal) / increment) * increment;
  if (!cashDeltaIsRepresented(cashLocal, mainDelta)) return [leg];
  const remainderDelta = signed - mainDelta;

  // Keep the rounded-off cash on the pool, with both pieces in the frozen move.
  return [
    ...(mainDelta !== 0
      ? [
          {
            ...leg,
            kind: mainDelta < 0 ? ("debit" as const) : ("credit" as const),
            amount: Math.abs(mainDelta),
          },
        ]
      : []),
    ...(remainderDelta !== 0
      ? [
          {
            ...leg,
            kind: remainderDelta < 0 ? ("debit" as const) : ("credit" as const),
            amount: Math.abs(remainderDelta),
            path: "cashRemainderLocal",
            note: "Equity pool cash below its balance increment",
          },
        ]
      : []),
  ];
}
