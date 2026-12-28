import type { Bill } from "@/lib/db/types/legislation";

export interface BillEarmarkRider {
  id: string;
  stateId: string;
  category: string;
  amountLocal: number;
  addedByCharacterId: string;
  addedByPartyId: string;
  addedAtTurn: number;
}

export interface EarmarkRiderCandidate {
  stateId: string;
  category: string;
  amountLocal: number;
}

export type EarmarkValidationErrorCode =
  | "INVALID_STATE"
  | "INVALID_CATEGORY"
  | "INVALID_AMOUNT"
  | "INVALID_BILL_TOTAL"
  | "MAX_RIDERS_EXCEEDED"
  | "DUPLICATE_STATE"
  | "CAP_EXCEEDED";

export type EarmarkValidationResult =
  | {
      ok: true;
      normalizedStateId: string;
      normalizedCategory: string;
      projectedTotalLocal: number;
      capLocal: number;
    }
  | {
      ok: false;
      code: EarmarkValidationErrorCode;
      error: string;
    };

export const MAX_EARMARK_RIDERS_PER_BILL = 3;
export const MAX_EARMARK_SHARE_OF_BILL = 0.05;

/** Bounded NPP cross-pressure score bonus (on the [-100, +100] force scale). */
export const EARMARK_VOTE_SWAY_SCORE = 12;
/** Normalized weight equivalent of the regional earmark vote-sway bonus. */
export const EARMARK_VOTE_SWAY_WEIGHT = 0.12;
/** Maximum disapproval delta from fiscal hawks when earmarks hit the 5% cap. */
export const MAX_EARMARK_FISCAL_HAWK_PENALTY = 10;

export const EARMARK_ALLOWED_CATEGORIES = [
  "infrastructure",
  "defense",
  "healthcare",
  "education",
  "agriculture",
  "energy",
  "transit",
  "water",
] as const;

/** Sum finite positive earmark rider amounts cleanly. */
export function earmarkTotalLocal(
  riders: ReadonlyArray<Pick<BillEarmarkRider, "amountLocal">> | null | undefined
): number {
  if (!riders || riders.length === 0) return 0;
  let total = 0;
  for (const rider of riders) {
    if (
      typeof rider.amountLocal === "number" &&
      Number.isFinite(rider.amountLocal) &&
      rider.amountLocal > 0
    ) {
      total += rider.amountLocal;
    }
  }
  return total;
}

function normalizeKey(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/**
 * Validate adding a single regional earmark rider to a bill.
 * Pure and regex-free.
 */
export function validateEarmarkRiderAddition(
  existingRiders: ReadonlyArray<BillEarmarkRider> | null | undefined,
  candidate: EarmarkRiderCandidate,
  billTotalSpendingLocal: number
): EarmarkValidationResult {
  const existing = existingRiders ?? [];
  const normalizedStateId = typeof candidate.stateId === "string" ? candidate.stateId.trim() : "";
  const normalizedCategory =
    typeof candidate.category === "string" ? candidate.category.trim() : "";

  if (!normalizedStateId) {
    return {
      ok: false,
      code: "INVALID_STATE",
      error: "A target state or region is required for an earmark rider.",
    };
  }
  if (
    !normalizedCategory ||
    !(EARMARK_ALLOWED_CATEGORIES as readonly string[]).includes(normalizedCategory.toLowerCase())
  ) {
    return {
      ok: false,
      code: "INVALID_CATEGORY",
      error: `Earmark category must be one of: ${EARMARK_ALLOWED_CATEGORIES.join(", ")}.`,
    };
  }
  if (
    typeof candidate.amountLocal !== "number" ||
    !Number.isFinite(candidate.amountLocal) ||
    candidate.amountLocal <= 0
  ) {
    return {
      ok: false,
      code: "INVALID_AMOUNT",
      error: "Earmark amount must be a finite positive number.",
    };
  }
  if (
    typeof billTotalSpendingLocal !== "number" ||
    !Number.isFinite(billTotalSpendingLocal) ||
    billTotalSpendingLocal <= 0
  ) {
    return {
      ok: false,
      code: "INVALID_BILL_TOTAL",
      error: "Bill total spending must be positive to attach an earmark rider.",
    };
  }
  if (existing.length >= MAX_EARMARK_RIDERS_PER_BILL) {
    return {
      ok: false,
      code: "MAX_RIDERS_EXCEEDED",
      error: `A bill may carry at most ${MAX_EARMARK_RIDERS_PER_BILL} regional earmark riders.`,
    };
  }

  const candidateStateKey = normalizeKey(normalizedStateId);
  const hasDuplicateState = existing.some(
    (rider) => normalizeKey(rider.stateId) === candidateStateKey
  );
  if (hasDuplicateState) {
    return {
      ok: false,
      code: "DUPLICATE_STATE",
      error: `Region "${normalizedStateId}" already has an earmark rider on this bill.`,
    };
  }

  const capLocal = billTotalSpendingLocal * MAX_EARMARK_SHARE_OF_BILL;
  const projectedTotalLocal = earmarkTotalLocal(existing) + candidate.amountLocal;
  // Tiny floating-point tolerance (1e-6) so exact 5% riders are not rejected by IEEE-754 rounding.
  if (projectedTotalLocal > capLocal + 1e-6) {
    return {
      ok: false,
      code: "CAP_EXCEEDED",
      error: `Total earmark riders cannot exceed 5% of bill spending (cap ${Math.floor(capLocal).toLocaleString("en-US")}).`,
    };
  }

  return {
    ok: true,
    normalizedStateId,
    normalizedCategory,
    projectedTotalLocal,
    capLocal,
  };
}

/**
 * Bounded regional vote-sway bonus for a legislator whose home state/region
 * receives an earmark rider on the bill. Returns +12 on the NPP force scale
 * (0 when empty or unmatched).
 */
export function earmarkVoteSwayBonus(
  riders: ReadonlyArray<Pick<BillEarmarkRider, "stateId">> | null | undefined,
  legislatorStateId: string | null | undefined
): number {
  if (!riders || riders.length === 0) return 0;
  const target = normalizeKey(legislatorStateId);
  if (!target) return 0;
  const matched = riders.some((rider) => normalizeKey(rider.stateId) === target);
  return matched ? EARMARK_VOTE_SWAY_SCORE : 0;
}

/**
 * Bounded fiscal-hawk disapproval delta proportional to the bill's earmark
 * spending share. Returns 0 when no earmarks exist or the bill total is invalid.
 */
export function earmarkFiscalHawkPenalty(
  riders: ReadonlyArray<Pick<BillEarmarkRider, "amountLocal">> | null | undefined,
  billTotalSpendingLocal: number
): number {
  if (!riders || riders.length === 0) return 0;
  if (
    typeof billTotalSpendingLocal !== "number" ||
    !Number.isFinite(billTotalSpendingLocal) ||
    billTotalSpendingLocal <= 0
  ) {
    return 0;
  }
  const total = earmarkTotalLocal(riders);
  if (total <= 0) return 0;
  const share = total / billTotalSpendingLocal;
  const ratio = Math.min(1, Math.max(0, share / MAX_EARMARK_SHARE_OF_BILL));
  return Math.round(ratio * MAX_EARMARK_FISCAL_HAWK_PENALTY * 100) / 100;
}

/**
 * Resolve the bill's persisted annual spending basis for capping earmark riders.
 * Prefers the appropriations supplyStatement totals, falling back to
 * budgetValidation.costAmount when recorded.
 */
export function resolveBillSpendingBasisLocal(
  bill: Pick<Bill, "supplyStatement" | "budgetValidation"> | null | undefined
): number {
  if (!bill) return 0;
  const candidates = [
    bill.supplyStatement?.proposedTotal,
    bill.supplyStatement?.currentTotal,
    bill.supplyStatement?.baselineTotal,
    bill.budgetValidation?.costAmount,
  ];
  for (const value of candidates) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      return value;
    }
  }
  return 0;
}
