import type { Corporation } from "@/lib/db/types/corporation";
import { lifecycleStage } from "@/lib/banking/rules/lifecycle";

type EscrowMap = Corporation["bankTreasuryEscrows"] | Corporation["bankSovereignEscrows"];

/** An escrow entry still holds value until its amount is exactly zero. */
function hasUnsettledEscrow(escrows: EscrowMap): boolean {
  return Object.values(escrows ?? {}).some(
    (escrow) => !Number.isFinite(escrow.amountLocal) || escrow.amountLocal !== 0
  );
}

/**
 * A bank charter only blocks a wind-down while the bank still operates or its
 * resolution is unfinished. A revoked charter, or a failed bank whose
 * depositors were resolved and whose escrows are empty or zero, leaves nothing
 * to settle: the residual subdocument must not strand a wind-down forever.
 */
function hasOpenBankingEstate(corporation: Corporation): boolean {
  const stage = lifecycleStage(corporation.bankCharter);
  if (stage !== "unchartered" && stage !== "revoked" && stage !== "resolved") return true;
  return (
    hasUnsettledEscrow(corporation.bankTreasuryEscrows) ||
    hasUnsettledEscrow(corporation.bankSovereignEscrows)
  );
}

/** A wind-down cannot distribute property that still backs another claim. */
export function dissolutionClaimBlock(corporation: Corporation): string | null {
  const positive = (value: number | undefined) =>
    value !== undefined && (!Number.isFinite(value) || value > 0);
  if (hasOpenBankingEstate(corporation))
    return "Resolve banking operations and escrows before dissolving this corporation.";
  if (corporation.producerPayables?.claims.some((claim) => positive(claim.amount)))
    return "Settle supplier payables before dissolving this corporation.";
  if (Object.values(corporation.operatingCashArrearsByCurrency ?? {}).some(positive))
    return "Settle operating arrears before dissolving this corporation.";
  if (Object.values(corporation.federalTaxArrearsAnchorByCountry ?? {}).some(positive))
    return "Settle tax arrears before dissolving this corporation.";
  if (Object.keys(corporation.pendingCompensationRecoveries ?? {}).length)
    return "Finish compensation settlements before dissolving this corporation.";
  if (positive(corporation.pendingOperatingCash))
    return "Finish the pending operating settlement before dissolving this corporation.";
  return null;
}
