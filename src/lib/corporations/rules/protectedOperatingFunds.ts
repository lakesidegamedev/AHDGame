export interface OperatingReserveBalances {
  liquid: number;
  reserve: number;
}

/** Use the corporation's native units for both balances. */
export function operatingReserveTransfer(
  balances: OperatingReserveBalances,
  input: { direction: "fund" | "release"; amount: number; allowPartial?: boolean }
): (OperatingReserveBalances & { moved: number }) | null {
  const { liquid, reserve } = balances;
  if (
    !Number.isFinite(liquid) ||
    !Number.isFinite(reserve) ||
    reserve < 0 ||
    !Number.isFinite(input.amount) ||
    input.amount <= 0
  ) {
    return null;
  }
  const available = input.direction === "fund" ? Math.max(liquid, 0) : reserve;
  if (input.amount > available && !input.allowPartial) return null;
  const moved = Math.min(input.amount, available);
  const funding = input.direction === "fund" ? moved : -moved;
  const next = { liquid: liquid - funding, reserve: reserve + funding, moved };
  return Number.isFinite(next.liquid) && Number.isFinite(next.reserve) ? next : null;
}

/** Draw the reserve only for unpaid, identified current operating costs. */
export function allocateOperatingExpense(
  input: OperatingReserveBalances & {
    eligibleCost: number;
  }
) {
  const { liquid, reserve, eligibleCost } = input;
  if (![liquid, reserve, eligibleCost].every(Number.isFinite) || reserve < 0 || eligibleCost < 0) {
    throw new Error("Invalid corporate operating expense");
  }
  const liquidPaid = Math.min(Math.max(0, liquid), eligibleCost);
  const reservePaid = Math.min(reserve, eligibleCost - liquidPaid);
  return { liquidPaid, reservePaid, unpaid: eligibleCost - liquidPaid - reservePaid };
}
