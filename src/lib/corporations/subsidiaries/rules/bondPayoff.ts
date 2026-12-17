/**
 * Portable rules for parent-initiated payoff of a subsidiary's outstanding
 * bonds prior to a group merger or takeover.
 */
export type BondPayoffFundingSource = "parent" | "subsidiary_first";

interface ParentBondPayoffPlan {
  fundingSource: BondPayoffFundingSource;
  totalPayoffAnchor: number;
  subsidiaryContributionAnchor: number;
  parentContributionAnchor: number;
  canAfford: boolean;
  shortfallAnchor: number;
}

function nonNegative(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Default funding source when opening the merge modal. Prefer parent cash when
 * the parent can cover the full payoff so the subsidiary keeps its working
 * capital intact across the merge window; fall back to subsidiary-first when
 * both cash pools are needed together.
 */
export function defaultBondPayoffFundingSource(input: {
  externalFaceAnchor: number;
  parentCashAnchor: number;
  subsidiaryCashAnchor: number;
}): BondPayoffFundingSource {
  const total = nonNegative(input.externalFaceAnchor);
  const parentCash = nonNegative(input.parentCashAnchor);
  const subCash = nonNegative(input.subsidiaryCashAnchor);
  if (parentCash >= total) return "parent";
  if (subCash > 0 && parentCash + subCash >= total) return "subsidiary_first";
  return "parent";
}

/**
 * Plan how a subsidiary's net external bond face value is funded across parent
 * and subsidiary cash. Subsidiary cash is never driven negative, and
 * subsidiaryContributionAnchor + parentContributionAnchor === totalPayoffAnchor.
 */
export function planParentBondPayoff(input: {
  externalFaceAnchor: number;
  parentCashAnchor: number;
  subsidiaryCashAnchor: number;
  fundingSource: BondPayoffFundingSource;
}): ParentBondPayoffPlan {
  const total = nonNegative(input.externalFaceAnchor);
  const parentCash = nonNegative(input.parentCashAnchor);
  const subCash = nonNegative(input.subsidiaryCashAnchor);

  const subsidiaryContributionAnchor =
    input.fundingSource === "subsidiary_first" ? Math.min(subCash, total) : 0;
  const parentContributionAnchor = Math.max(0, total - subsidiaryContributionAnchor);
  const shortfallAnchor = Math.max(0, parentContributionAnchor - parentCash);

  return {
    fundingSource: input.fundingSource,
    totalPayoffAnchor: total,
    subsidiaryContributionAnchor,
    parentContributionAnchor,
    canAfford: shortfallAnchor <= 1e-6,
    shortfallAnchor,
  };
}

/**
 * Specific pre-merge financial blocker for the absorbed subsidiary, keeping
 * bonds, IMF facilities, and negative cash distinct so the player sees the
 * exact settlement step needed.
 */
export function groupMergeDebtBlockMessage(input: {
  corpName: string;
  bondCount: number;
  bondDebtAnchor: number;
  imfDebtAnchor: number;
  liquidCapital: number;
}): string | null {
  if (input.bondCount > 0 || input.bondDebtAnchor > 0) {
    return `${input.corpName} has outstanding bonds. Pay them off before merging.`;
  }
  if (input.imfDebtAnchor > 0) {
    return `${input.corpName} has an outstanding IMF facility. Repay it before merging.`;
  }
  if (input.liquidCapital < 0) {
    return `${input.corpName} has negative cash. Clear the deficit before merging.`;
  }
  return null;
}
