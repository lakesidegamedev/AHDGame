/**
 * Portable rules helper powering the redesigned Sector People tab across both
 * CEO and Union Leader views. Reuses the authoritative labour and union rules
 * so every projected cash delta, unionization drift target, staffing fill,
 * union-busting outcome and raid contest matches the turn engine exactly.
 *
 * Pure: plain data in, plain data out.
 */
import { clampWageLevel } from "@/lib/labour/laborCost";
import { staffingFactorFromTightness } from "@/lib/labour/labourMarket";
import {
  STRIKE_CONCESSION_GAP_THRESHOLD,
  STRIKE_EXPECTATION_GAP_THRESHOLD,
  STRIKE_UNIONIZATION_THRESHOLD,
  lawAdjustedUnionizationThreshold,
} from "@/lib/labour/strikes";
import {
  BUSTING_BACKFIRE_UNIONIZATION_SPIKE,
  BUSTING_SUCCESS_UNIONIZATION_DROP,
  applyUnionBustingOutcome,
  calculateUnionBustingSuccessChance,
} from "@/lib/labour/unionBusting";
import { realWageIndex, unionPremium, unionizationDriftTarget } from "@/lib/labour/unionization";
import { estimateWageChange } from "@/lib/corporations/rules/bulkWagePreview";
import {
  RAID_APPROVAL_EDGE_REQUIRED,
  organizeSectorTreasuryCost,
  sectorUnionizationGain,
} from "@/lib/unions/organizeSectorEconomy";

export interface PeopleWagePreviewInput {
  activeWageLevel: number;
  draftWageLevel: number;
  wageFloor?: number;
  labourCostPerTurn: number | null;
  sectorProfitPerTurn: number | null;
  costOfLivingIndex?: number | null;
  unemploymentRate?: number | null;
  minWageKaitzRatio?: number | null;
  unionLawBias?: number | null;
  representingUnionApproval?: number | null;
  workerExpectationIndex?: number | null;
  unionWageDemand?: number | null;
  poolTightness?: number | null;
  stateWageIndex?: number | null;
}

export interface PeopleWagePreview {
  currentBillPerTurn: number | null;
  projectedBillPerTurn: number | null;
  cashDeltaPerTurn: number | null;
  projectedProfitPerTurn: number | null;
  currentUnionTarget: number;
  projectedUnionTarget: number;
  tracksRepresentingUnion: boolean;
  currentStaffingTarget: number;
  projectedStaffingTarget: number;
  poolIsTight: boolean;
  projectedExpectationGap: number | null;
  meetsUnionDemand: boolean | null;
  endsStrikeAtDraft: boolean;
  strikeRiskAtDraft: boolean;
}

export function buildPeopleWagePreview(input: PeopleWagePreviewInput): PeopleWagePreview {
  const active = clampWageLevel(input.activeWageLevel);
  const draft = clampWageLevel(input.draftWageLevel);
  const floor = Math.max(0, input.wageFloor ?? 0);

  const wageChange =
    input.labourCostPerTurn != null
      ? estimateWageChange(input.labourCostPerTurn, active, draft, floor)
      : null;
  const currentBillPerTurn = wageChange?.current ?? null;
  const projectedBillPerTurn = wageChange?.projected ?? null;
  const cashDeltaPerTurn =
    currentBillPerTurn != null && projectedBillPerTurn != null
      ? projectedBillPerTurn - currentBillPerTurn
      : null;
  const projectedProfitPerTurn =
    input.sectorProfitPerTurn != null && cashDeltaPerTurn != null
      ? input.sectorProfitPerTurn - cashDeltaPerTurn
      : null;

  const repApproval =
    typeof input.representingUnionApproval === "number" &&
    Number.isFinite(input.representingUnionApproval)
      ? input.representingUnionApproval
      : undefined;

  const baseDrift = {
    costOfLivingIndex: input.costOfLivingIndex ?? undefined,
    unemploymentRate: input.unemploymentRate ?? undefined,
    minWageKaitzRatio: input.minWageKaitzRatio ?? undefined,
    unionLawBias: input.unionLawBias ?? undefined,
    representingUnionApproval: repApproval,
  };
  const currentUnionTarget = unionizationDriftTarget({ ...baseDrift, wageLevel: active });
  const projectedUnionTarget = unionizationDriftTarget({ ...baseDrift, wageLevel: draft });

  const tightness = input.poolTightness ?? null;
  const stateWage = input.stateWageIndex ?? 1;
  const poolIsTight = typeof tightness === "number" && Number.isFinite(tightness) && tightness > 1;
  const currentStaffingTarget = staffingFactorFromTightness(tightness, active, stateWage);
  const projectedStaffingTarget = staffingFactorFromTightness(tightness, draft, stateWage);

  const draftRealWage = realWageIndex(draft, input.costOfLivingIndex ?? undefined);
  const projectedExpectationGap =
    typeof input.workerExpectationIndex === "number" &&
    Number.isFinite(input.workerExpectationIndex)
      ? input.workerExpectationIndex - draftRealWage
      : null;

  const meetsUnionDemand =
    typeof input.unionWageDemand === "number" && Number.isFinite(input.unionWageDemand)
      ? draft >= input.unionWageDemand
      : null;

  return {
    currentBillPerTurn,
    projectedBillPerTurn,
    cashDeltaPerTurn,
    projectedProfitPerTurn,
    currentUnionTarget,
    projectedUnionTarget,
    tracksRepresentingUnion: repApproval !== undefined,
    currentStaffingTarget,
    projectedStaffingTarget,
    poolIsTight,
    projectedExpectationGap,
    meetsUnionDemand,
    endsStrikeAtDraft:
      projectedExpectationGap != null && projectedExpectationGap <= STRIKE_CONCESSION_GAP_THRESHOLD,
    strikeRiskAtDraft:
      projectedExpectationGap != null && projectedExpectationGap > STRIKE_EXPECTATION_GAP_THRESHOLD,
  };
}

export interface UnionStatusSummary {
  unionization: number;
  strikeThreshold: number;
  standingPremiumPct: number;
  standingPremiumCostPerTurn: number | null;
  bustSuccessChance: number;
  bustBackfireChance: number;
  bustSuccessUnionization: number;
  bustBackfireUnionization: number;
  bustSuccessDrop: number;
  bustBackfireSpike: number;
  bustSuccessSavingsPerTurn: number | null;
  bustBackfireExtraCostPerTurn: number | null;
}

export function buildUnionStatusSummary(input: {
  unionization: number;
  unionLawBias?: number | null;
  labourCostPerTurn?: number | null;
}): UnionStatusSummary {
  const u = Math.max(
    0,
    Math.min(100, Number.isFinite(input.unionization) ? input.unionization : 0)
  );
  const strikeThreshold =
    input.unionLawBias != null
      ? lawAdjustedUnionizationThreshold(input.unionLawBias)
      : STRIKE_UNIONIZATION_THRESHOLD;
  const standingPremiumPct = unionPremium(u);
  const bust = calculateUnionBustingSuccessChance(u);
  const bustSuccessUnionization = applyUnionBustingOutcome(u, true);
  const bustBackfireUnionization = applyUnionBustingOutcome(u, false);

  const baseWageWithoutPrem =
    input.labourCostPerTurn != null && Number.isFinite(input.labourCostPerTurn)
      ? input.labourCostPerTurn / (1 + standingPremiumPct / 100)
      : null;
  const standingPremiumCostPerTurn =
    baseWageWithoutPrem != null ? input.labourCostPerTurn! - baseWageWithoutPrem : null;
  const bustSuccessSavingsPerTurn =
    baseWageWithoutPrem != null
      ? baseWageWithoutPrem * ((standingPremiumPct - unionPremium(bustSuccessUnionization)) / 100)
      : null;
  const bustBackfireExtraCostPerTurn =
    baseWageWithoutPrem != null
      ? baseWageWithoutPrem * ((unionPremium(bustBackfireUnionization) - standingPremiumPct) / 100)
      : null;

  return {
    unionization: u,
    strikeThreshold,
    standingPremiumPct,
    standingPremiumCostPerTurn,
    bustSuccessChance: bust.finalChance,
    bustBackfireChance: 100 - bust.finalChance,
    bustSuccessUnionization,
    bustBackfireUnionization,
    bustSuccessDrop: BUSTING_SUCCESS_UNIONIZATION_DROP,
    bustBackfireSpike: BUSTING_BACKFIRE_UNIONIZATION_SPIKE,
    bustSuccessSavingsPerTurn,
    bustBackfireExtraCostPerTurn,
  };
}

export interface OrganizePreviewSummary {
  mode: "claim" | "reinforce" | "raid";
  treasuryCost: number;
  unionizationGain: number;
  projectedUnionization: number;
  approvalEdge: number | null;
  raidRequiredEdge: number;
  raidWillSucceed: boolean | null;
}

export function buildOrganizePreview(input: {
  workers?: number;
  unionization?: number;
  representingUnionId?: string | null;
  representingUnionApproval?: number | null;
  myUnionId: string;
  myUnionApproval: number;
}): OrganizePreviewSummary {
  const u = Math.max(
    0,
    Math.min(100, Number.isFinite(input.unionization) ? input.unionization! : 0)
  );
  const isOwn = input.representingUnionId != null && input.representingUnionId === input.myUnionId;
  const isRaid = input.representingUnionId != null && !isOwn;
  const mode: OrganizePreviewSummary["mode"] = isRaid ? "raid" : isOwn ? "reinforce" : "claim";
  const treasuryCost = organizeSectorTreasuryCost({
    workers: input.workers,
    unionization: u,
    isOwnSector: isOwn,
  });
  const unionizationGain = Math.round(sectorUnionizationGain(input.myUnionApproval) * 10) / 10;
  const projectedUnionization = Math.min(100, Math.round((u + unionizationGain) * 10) / 10);

  let approvalEdge: number | null = null;
  let raidWillSucceed: boolean | null = null;
  if (
    isRaid &&
    typeof input.representingUnionApproval === "number" &&
    Number.isFinite(input.representingUnionApproval)
  ) {
    approvalEdge = Math.round((input.myUnionApproval - input.representingUnionApproval) * 10) / 10;
    raidWillSucceed = approvalEdge >= RAID_APPROVAL_EDGE_REQUIRED;
  }

  return {
    mode,
    treasuryCost,
    unionizationGain,
    projectedUnionization,
    approvalEdge,
    raidRequiredEdge: RAID_APPROVAL_EDGE_REQUIRED,
    raidWillSucceed,
  };
}
