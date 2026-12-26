import { BOND_UNIT_FACE_VALUE, type Bond } from "@/lib/db/types/bond";
import { federalSurplus, type SurplusInputs } from "@/lib/budget/federalSurplus";

export const SOVEREIGN_ISSUANCE_INTERVAL_TURNS = 12;

export interface FundedTreasuries {
  treasuryCashLedgerEnabled?: boolean;
  resetTreasuryTargets?: ReadonlyMap<string, { cashLocal: number }>;
}

type CashBudget = {
  treasuryCashLocal?: number;
  bankSovereignClaims?: readonly { amountLocal?: number }[];
};

export function freeTreasuryCash(
  cash: number | undefined,
  claims: CashBudget["bankSovereignClaims"]
) {
  if (!cash || !Number.isFinite(cash) || cash < 0) return 0;
  let free = cash;
  for (const claim of claims ?? []) {
    if (
      claim.amountLocal === undefined ||
      !Number.isFinite(claim.amountLocal) ||
      claim.amountLocal < 0
    )
      return 0;
    free -= claim.amountLocal;
  }
  return Math.max(0, free);
}

/** Offset the combined funding need once. The cash stays in the treasury until settlement. */
export function netSovereignIssuance(
  grossFace: number,
  budget: CashBudget,
  countryId: string,
  accounting?: FundedTreasuries
): number {
  if (!accounting?.treasuryCashLedgerEnabled) return grossFace;
  const target = accounting.resetTreasuryTargets?.get(countryId);
  const free = freeTreasuryCash(
    target ? target.cashLocal : budget.treasuryCashLocal,
    budget.bankSovereignClaims
  );
  const coveredUnits = Math.floor(free / BOND_UNIT_FACE_VALUE);
  return Math.max(0, grossFace - coveredUnits * BOND_UNIT_FACE_VALUE);
}

/** Reserve full face for every series sharing the cash, even if a pool might renew some. */
export function upcomingSovereignFace(
  bonds: readonly Pick<
    Bond,
    "issuerType" | "countryId" | "defaulted" | "matured" | "maturityTurn" | "totalIssued"
  >[],
  endExclusive: number
): Map<string, number> {
  const due = new Map<string, number>();
  for (const bond of bonds) {
    if (
      !bond.countryId ||
      bond.issuerType !== "sovereign" ||
      bond.defaulted ||
      bond.matured ||
      bond.maturityTurn >= endExclusive
    )
      continue;
    const face =
      Number.isSafeInteger(bond.totalIssued) && bond.totalIssued >= 0 ? bond.totalIssued : Infinity;
    due.set(bond.countryId, (due.get(bond.countryId) ?? 0) + face);
  }
  return due;
}

export function canRedeemQuarter(
  budget: SurplusInputs & CashBudget,
  cash: number | undefined,
  due: number | undefined
): boolean {
  if (
    due === undefined ||
    !Number.isFinite(budget.revenue?.total) ||
    !Number.isFinite(budget.spending?.total)
  )
    return false;
  const deficit = Math.max(0, -federalSurplus(budget)) / 4;
  return freeTreasuryCash(cash, budget.bankSovereignClaims) >= due + deficit;
}
