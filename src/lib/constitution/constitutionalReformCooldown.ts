/**
 * Cooling-off period after a defeated constitutional reform bill.
 *
 * A constitutional reform changes the country's form of government and needs a
 * supermajority in every chamber. Once a reform bill is defeated, the country
 * waits out a cooling-off period before any new constitutional reform can be
 * proposed, so the same (or another) reform cannot be tabled again next turn.
 */
import type { Db, Filter } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { TURNS_PER_YEAR } from "@/lib/constants/calendar";
import { buildNationalBillCountryScopeFilter } from "@/lib/legislature/nationalBillScope";
import { billsCollection } from "@/lib/db/repositories/bills";
import type { Bill } from "@/lib/db/types/legislation";
import { CONSTITUTIONAL_REFORM_COOLDOWN_YEARS } from "./constitutionalReformRules";

/** Turns a country must wait after a defeated constitutional reform bill. */
export const CONSTITUTIONAL_REFORM_COOLDOWN_TURNS: number =
  TURNS_PER_YEAR * CONSTITUTIONAL_REFORM_COOLDOWN_YEARS;

export interface ConstitutionalReformCooldownBlock {
  error: string;
  failedOnTurn: number;
  availableOnTurn: number;
}

type FailedBillShape = Pick<
  Bill,
  "lifecycleReceipts" | "voteSnapshot" | "otherChamberVoteSnapshot"
>;

/**
 * Game-clock turn a failed bill was defeated on. The lifecycle receipt records
 * the transition; the frozen vote snapshot is the fallback for bills resolved
 * before receipts were written.
 */
export function billFailedOnTurn(bill: FailedBillShape): number | null {
  const receipts = bill.lifecycleReceipts ?? [];
  for (let index = receipts.length - 1; index >= 0; index--) {
    const receipt = receipts[index];
    if (receipt?.toStatus === "failed" && typeof receipt.turn === "number") return receipt.turn;
  }
  const resolved =
    bill.voteSnapshot?.resolvedAtTurn ?? bill.otherChamberVoteSnapshot?.resolvedAtTurn;
  return typeof resolved === "number" ? resolved : null;
}

/**
 * Returns a block when the country has a defeated constitutional reform bill
 * still inside its cooling-off period; null when a reform can be proposed.
 */
export async function checkConstitutionalReformCooldown(
  db: Db,
  countryId: CountryId,
  currentTurn: number
): Promise<ConstitutionalReformCooldownBlock | null> {
  const failedBills = await billsCollection(db)
    .find(
      {
        ...buildNationalBillCountryScopeFilter(countryId),
        status: "failed",
        "provisions.type": "constitutional_reform",
      } as Filter<Bill>,
      {
        projection: {
          lifecycleReceipts: 1,
          voteSnapshot: { resolvedAtTurn: 1 },
          otherChamberVoteSnapshot: { resolvedAtTurn: 1 },
        },
      }
    )
    .toArray();

  let failedOnTurn: number | null = null;
  for (const bill of failedBills) {
    const turn = billFailedOnTurn(bill);
    if (turn !== null && (failedOnTurn === null || turn > failedOnTurn)) failedOnTurn = turn;
  }
  if (failedOnTurn === null) return null;

  const availableOnTurn = failedOnTurn + CONSTITUTIONAL_REFORM_COOLDOWN_TURNS;
  if (currentTurn >= availableOnTurn) return null;

  const years = CONSTITUTIONAL_REFORM_COOLDOWN_YEARS;
  return {
    error:
      `A constitutional reform bill was defeated on turn ${failedOnTurn}. ` +
      `A ${years}-game-year cooling-off period applies, so no new constitutional reform ` +
      `can be proposed until turn ${availableOnTurn}.`,
    failedOnTurn,
    availableOnTurn,
  };
}
