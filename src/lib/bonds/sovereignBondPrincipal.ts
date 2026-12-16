import type { Bond } from "@/lib/db/types/bond";

export type SovereignPrincipalBond = Pick<
  Bond,
  "issuerType" | "matured" | "defaulted" | "totalIssued" | "restructureHaircutPercent"
>;

/** Whether this bond is part of the outstanding sovereign stock. */
export function isOutstandingSovereignBond(
  bond: Pick<Bond, "issuerType" | "matured" | "defaulted">
): boolean {
  return bond.issuerType === "sovereign" && !bond.matured && !bond.defaulted;
}

/**
 * One bond's contribution to outstanding principal: face minus any restructure
 * haircut. A haircut outside [0, 1) is treated as no haircut (defensive: the
 * field is a fraction like 0.4, never a percent).
 */
export function sovereignBondOutstanding(bond: SovereignPrincipalBond): number {
  if (!isOutstandingSovereignBond(bond)) return 0;
  const face = bond.totalIssued ?? 0;
  if (!(face > 0)) return 0;
  const haircut = bond.restructureHaircutPercent ?? 0;
  const fraction = typeof haircut === "number" && haircut > 0 && haircut < 1 ? haircut : 0;
  return Math.max(0, face * (1 - fraction));
}

/** The end-of-turn debt principal equals this sum, independent of treasury cash. */
export function sumOutstandingSovereignPrincipal(bonds: SovereignPrincipalBond[]): number {
  let sum = 0;
  for (const bond of bonds) sum += sovereignBondOutstanding(bond);
  return sum;
}
