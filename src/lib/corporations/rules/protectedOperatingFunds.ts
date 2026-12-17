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
    wages: number;
    operatingInputs: number;
    upkeep: number;
  }
) {
  const { liquid, reserve, wages, operatingInputs, upkeep } = input;
  if (
    ![liquid, reserve, wages, operatingInputs, upkeep].every(Number.isFinite) ||
    reserve < 0 ||
    wages < 0 ||
    operatingInputs < 0 ||
    upkeep < 0
  ) {
    throw new Error("Invalid corporate operating expense");
  }
  const eligible = wages + operatingInputs + upkeep;
  if (!Number.isFinite(eligible)) throw new Error("Corporate operating expenses overflow");
  const liquidPaid = Math.min(Math.max(0, liquid), eligible);
  const reservePaid = Math.min(reserve, eligible - liquidPaid);
  return { liquidPaid, reservePaid, unpaid: eligible - liquidPaid - reservePaid };
}
