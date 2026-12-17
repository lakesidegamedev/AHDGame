export function nextActionBudget(current: number, regen: number, cap: number): number {
  const base = Number.isFinite(current) ? Math.max(0, current) : 0;
  const add = Number.isFinite(regen) ? Math.max(0, regen) : 0;
  const ceiling = Number.isFinite(cap) ? Math.max(0, cap) : 0;
  return Math.min(ceiling, base + add);
}

export function canSpendActionBudget(current: number, cost: number): boolean {
  return Number.isFinite(current) && Number.isFinite(cost) && cost >= 0 && current >= cost;
}

export function canSpendWithinCap(currentSpent: number, additional: number, cap: number): boolean {
  if (!Number.isFinite(cap) || cap <= 0) return false;
  const spent = Number.isFinite(currentSpent) ? Math.max(0, currentSpent) : 0;
  return Number.isFinite(additional) && additional > 0 && spent + additional <= cap;
}

export function corporateTargetDonation(input: {
  liquidCapital: number;
  mode: "fixed" | "percent";
  amount: number;
  percent: number;
  percentCap: number;
  maxLocal: number;
}): number {
  const capital = Number.isFinite(input.liquidCapital) ? Math.floor(input.liquidCapital) : 0;
  if (capital <= 0) return 0;
  const cap = Number.isFinite(input.maxLocal) ? Math.max(0, Math.floor(input.maxLocal)) : 0;
  if (input.mode === "percent") {
    const pct = Math.max(
      0,
      Math.min(
        Number.isFinite(input.percentCap) ? input.percentCap : 0,
        Number.isFinite(input.percent) ? input.percent : 0
      )
    );
    const raw = Math.floor(capital * pct);
    return Math.max(0, Math.min(raw, capital, cap));
  }
  const raw = Number.isFinite(input.amount) ? Math.floor(input.amount) : 0;
  return Math.max(0, Math.min(raw, capital, cap));
}
