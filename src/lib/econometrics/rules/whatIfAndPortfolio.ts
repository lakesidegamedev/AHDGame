/**
 * Pure What-If spending parameter tuner, multi-law Policy Bundle stress
 * tester, and CI balance regression gate.
 */

import { fiscalApprovalModifiers } from "@/lib/approval/rules/performance";
import { appropriationEffectStrength } from "@/lib/appropriations/rules/effectStrength";
import { eraRevenueCapKneePercent } from "@/lib/budget/rules/revenueCap";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import { computeStateMetricMarginTotals } from "@/lib/corporations/sectorMetricMarginProfiles";
import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import {
  LIFE_EXPECTANCY_MID,
  PREVENTABLE_MORTALITY_MID,
  healthcareMortalityModifier,
} from "@/lib/demographics/flows/mortality";
import { fundingResponse } from "@/lib/metricEngine/spendingChannel";
import { baselineLevelFor, getCatalog } from "@/lib/politicalLegislation/catalog";
import { computeLawCost, type FiscalBase } from "@/lib/politicalLegislation/costEngine";
import { lawTargets } from "@/lib/politicalLegislation/dynamics";
import { buildPoliticalBaseModifiers } from "@/lib/politicalLegislation/marginAdapter";
import {
  APPROVAL_AFFINITY_WEIGHT,
  APPROVAL_OBJECTIVE_WEIGHT,
  APPROVAL_POINTS_PER_SCORE,
  affinityScore,
  objectiveScore,
} from "@/lib/politicalLegislation/rules/approval";
import type { LawCountryId } from "@/lib/politicalLegislation/types";
import { POLITICAL_METRIC_FAMILIES } from "@/lib/politicalMetrics/families";
import type { PoliticalMetricId } from "@/lib/politicalMetrics/types";
import { computeEraIncomeBandIndex } from "./catalogAudit";
import type { EconomistSuiteReport } from "./comparativeEffectiveness";
import { SPENDING_CHANNEL_CONFIGS, type SpendingChannelName } from "./spendingElasticity";
import { saturationRatio } from "./statistics";

const US_REFERENCE_GDP_PER_CAPITA = 24_000;

const SECTORS: readonly OperatingSectorType[] = [
  "technology",
  "energy",
  "manufacturing",
  "financial",
  "healthcare",
  "retail",
  "defense",
  "agriculture",
  "media",
  "telecommunications",
  "real_estate",
  "logistics",
  "construction",
  "extraction",
  "chemical_industries",
];

export interface WhatIfSpendingInput {
  channel: SpendingChannelName;
  proposedHalfSat: number;
  proposedBaselinePerCapita?: number;
  multipliers?: readonly number[];
}

export interface WhatIfSpendingRow {
  multiplier: number;
  perCapitaSpend: number;
  pctGdp: number;
  currentSaturation: number;
  proposedSaturation: number;
  currentResponse: number;
  proposedResponse: number;
  responseDelta: number;
  currentMortalityMod?: number;
  proposedMortalityMod?: number;
}

export interface WhatIfSpendingResult {
  channel: SpendingChannelName;
  currentHalfSat: number;
  proposedHalfSat: number;
  baselinePerCapita: number;
  rows: WhatIfSpendingRow[];
  summary: string;
}

function healthcareSnapshot(spendPerCapita: number, halfSat: number) {
  const resp = fundingResponse(spendPerCapita, halfSat, 100);
  const physicians = 1 + (resp / 100) * 4.5;
  const affordability = 60 + resp * 0.3 - 10 * 1.2;
  const preventable = 300 - (physicians - 2.5) * 40 + 10 * 6;
  const lifeExp =
    LIFE_EXPECTANCY_MID +
    (physicians - 2.5) * 0.6 -
    (preventable - PREVENTABLE_MORTALITY_MID) * 0.012 +
    (affordability - 50) * 0.03;
  return healthcareMortalityModifier({
    lifeExpectancy: lifeExp,
    preventableMortality: preventable,
  });
}

export function simulateWhatIfSpending(input: WhatIfSpendingInput): WhatIfSpendingResult {
  const cfg = SPENDING_CHANNEL_CONFIGS[input.channel];
  const proposedHalfSat = Math.max(1, input.proposedHalfSat);
  const baselinePerCapita = Math.max(1, input.proposedBaselinePerCapita ?? cfg.baselinePerCapita);
  const multipliers = input.multipliers ?? [0.25, 0.5, 1, 1.5, 2, 4];

  const rows: WhatIfSpendingRow[] = multipliers.map((mult) => {
    const spend = baselinePerCapita * mult;
    const currentResp = fundingResponse(spend, cfg.halfSat, 100);
    const proposedResp = fundingResponse(spend, proposedHalfSat, 100);
    const row: WhatIfSpendingRow = {
      multiplier: mult,
      perCapitaSpend: spend,
      pctGdp: (spend / US_REFERENCE_GDP_PER_CAPITA) * 100,
      currentSaturation: saturationRatio(spend, cfg.halfSat),
      proposedSaturation: saturationRatio(spend, proposedHalfSat),
      currentResponse: currentResp,
      proposedResponse: proposedResp,
      responseDelta: proposedResp - currentResp,
    };
    if (input.channel === "healthcare") {
      row.currentMortalityMod = healthcareSnapshot(spend, cfg.halfSat);
      row.proposedMortalityMod = healthcareSnapshot(spend, proposedHalfSat);
    }
    return row;
  });

  const at1 = rows.find((r) => r.multiplier === 1) ?? rows[0];
  const at4 = rows.find((r) => r.multiplier === 4) ?? rows[rows.length - 1];
  const summary = `Changing "${input.channel}" halfSat from $${cfg.halfSat} to $${proposedHalfSat} moves 1x saturation from ${(at1.currentSaturation * 100).toFixed(1)}% to ${(at1.proposedSaturation * 100).toFixed(1)}% and 4x saturation from ${(at4.currentSaturation * 100).toFixed(1)}% to ${(at4.proposedSaturation * 100).toFixed(1)}%.`;

  return {
    channel: input.channel,
    currentHalfSat: cfg.halfSat,
    proposedHalfSat,
    baselinePerCapita,
    rows,
    summary,
  };
}

export type PolicyBundlePresetId = "welfare_expansion" | "fiscal_austerity" | "defense_buildup";

interface BundleLawEntry {
  lawId: string;
  level: 0 | 1 | 2 | 3 | 4;
  fundingRatio?: number;
}

export interface PolicyBundleInput {
  countryId: LawCountryId;
  base: FiscalBase;
  year: number;
  presetName?: PolicyBundlePresetId;
  laws?: readonly BundleLawEntry[];
}

export interface PolicyBundleResult {
  countryId: LawCountryId;
  year: number;
  bundleLabel: string;
  lawsChanged: number;
  baselineCostPctGdp: number;
  bundleCostPctGdp: number;
  deltaCostPctGdp: number;
  lafferKneePct: number;
  exceedsLafferKnee: boolean;
  approvalDeltaLeft: number;
  approvalDeltaCenter: number;
  approvalDeltaRight: number;
  fiscalDeficitPenalty: number;
  netApprovalCenter: number;
  topSectorImpacts: Array<{ sector: OperatingSectorType; deltaPp: number }>;
  summary: string;
}

function buildPresetLaws(
  countryId: LawCountryId,
  year: number,
  preset: PolicyBundlePresetId
): BundleLawEntry[] {
  const catalog = getCatalog(countryId, year).filter((l) => l.kind !== "tax" && Boolean(l.levels));
  const out: BundleLawEntry[] = [];
  for (const law of catalog) {
    const baseLvl = baselineLevelFor(law, year);
    if (
      preset === "welfare_expansion" &&
      (law.category === "health" || law.category === "society")
    ) {
      out.push({
        lawId: law.id,
        level: Math.min(4, baseLvl + 1) as 0 | 1 | 2 | 3 | 4,
        fundingRatio: 1,
      });
    } else if (preset === "fiscal_austerity" && baseLvl > 0 && law.category !== "order") {
      out.push({
        lawId: law.id,
        level: Math.max(0, baseLvl - 1) as 0 | 1 | 2 | 3 | 4,
        fundingRatio: 1,
      });
    } else if (preset === "defense_buildup" && law.category === "defense") {
      out.push({
        lawId: law.id,
        level: Math.min(4, baseLvl + 2) as 0 | 1 | 2 | 3 | 4,
        fundingRatio: 1,
      });
    }
  }
  return out;
}

function neutralBoard(): Record<PoliticalMetricId, number> {
  const board = {} as Record<PoliticalMetricId, number>;
  for (const f of POLITICAL_METRIC_FAMILIES) board[f.id] = 50;
  return board;
}

function approvalDelta(
  before: Record<PoliticalMetricId, number>,
  after: Record<PoliticalMetricId, number>,
  electorate: number
): number {
  return (
    APPROVAL_OBJECTIVE_WEIGHT *
      (objectiveScore(after) - objectiveScore(before)) *
      APPROVAL_POINTS_PER_SCORE +
    APPROVAL_AFFINITY_WEIGHT *
      (affinityScore(after, electorate) - affinityScore(before, electorate)) *
      APPROVAL_POINTS_PER_SCORE
  );
}

function minimalStateMetrics(): StateMetrics {
  const m = (value: number): StateMetricValue => ({ value });
  return {
    _id: "bundle-neutral",
    countryId: "US",
    lastUpdated: new Date(0),
    economic: {
      unemploymentRate: m(5),
      medianIncome: m(60_000),
      gdpGrowth: m(2.5),
      povertyRate: m(12),
      costOfLiving: m(100),
      smallBusinessFormation: m(8),
    },
    education: {
      testPerformance: m(50),
      educationSpending: m(50),
      literacyRate: m(95),
      workforceSkill: m(50),
    },
    healthcare: {
      physicianRate: m(2.5),
      lifeExpectancy: m(77.5),
      preventableMortality: m(310),
      publicHealthPreparedness: m(50),
    },
    infrastructure: {
      roadCondition: m(50),
      broadbandAccess: m(50),
      publicTransit: m(50),
      waterQuality: m(50),
      powerGridReliability: m(90),
      infrastructureInvestmentGap: m(50),
    },
    publicSafety: {
      crimeRate: m(4500),
      violentCrimeRate: m(250),
      policePerCapita: m(2.5),
      incarcerationRate: m(450),
      recidivismRate: m(43),
      publicSafetyConfidence: m(58),
    },
    environment: {
      airQuality: m(44),
      renewableEnergy: m(25),
      carbonEmissions: m(12),
      recyclingRate: m(35),
      climateResilience: m(60),
      protectedLand: m(20),
    },
    social: {
      socialMobility: m(55),
      incomeInequality: m(42),
      homelessnessRate: m(13),
      foodInsecurity: m(11),
      civicParticipation: m(55),
      socialCohesion: m(52),
    },
    governance: {
      governmentTransparency: m(55),
      budgetBalance: m(0),
      corruptionIndex: m(40),
      voterTurnout: m(60),
      publicTrust: m(50),
    },
    population: {
      populationGrowth: m(0.5),
      urbanizationRate: m(80),
      medianAge: m(38),
      migrationRate: m(0.3),
    },
    mediaInformation: {
      mediaPolarization: m(50),
      disinformationRisk: m(50),
      pressFreedom: m(69),
      socialMediaSentiment: m(50),
      newsTrust: m(50),
    },
  };
}

export function simulatePolicyBundle(input: PolicyBundleInput): PolicyBundleResult {
  const catalog = getCatalog(input.countryId, input.year).filter(
    (l) => l.kind !== "tax" && Boolean(l.levels)
  );
  const bandIndex = computeEraIncomeBandIndex(input.countryId, input.base);
  const overrides = input.laws?.length
    ? [...input.laws]
    : buildPresetLaws(input.countryId, input.year, input.presetName ?? "welfare_expansion");
  const overrideMap = new Map(overrides.map((o) => [o.lawId, o]));

  const baseLevels = new Map<string, number>();
  const bundleLevels = new Map<string, number>();
  const bundleStrengths = new Map<string, number>();

  let baseCost = 0;
  let bundleCost = 0;
  let lawsChanged = 0;

  for (const law of catalog) {
    if (!law.levels) continue;
    const baseLvl = baselineLevelFor(law, input.year);
    const ov = overrideMap.get(law.id);
    const nextLvl = ov ? ov.level : baseLvl;
    const ratio = ov?.fundingRatio ?? 1;

    baseLevels.set(law.id, baseLvl);
    bundleLevels.set(law.id, nextLvl);
    if (ov) bundleStrengths.set(law.id, appropriationEffectStrength(ratio));
    if (nextLvl !== baseLvl) lawsChanged++;

    baseCost += computeLawCost(law.levels[baseLvl], input.base, input.countryId, bandIndex, 1).cost;
    bundleCost +=
      computeLawCost(law.levels[nextLvl], input.base, input.countryId, bandIndex, 1).cost * ratio;
  }

  const gdp = input.base.gdp || 1;
  const baselineCostPctGdp = (baseCost / gdp) * 100;
  const bundleCostPctGdp = (bundleCost / gdp) * 100;
  const deltaCostPctGdp = bundleCostPctGdp - baselineCostPctGdp;
  const lafferKneePct = eraRevenueCapKneePercent(input.countryId);
  const exceedsLafferKnee = bundleCostPctGdp > lafferKneePct;

  const basePts = lawTargets(input.countryId, baseLevels);
  const bundlePts = lawTargets(input.countryId, bundleLevels, bundleStrengths);
  const neutral = neutralBoard();
  const baseBoard = { ...neutral };
  const afterBoard = { ...neutral };
  for (const f of POLITICAL_METRIC_FAMILIES) {
    baseBoard[f.id] = Math.max(0, Math.min(100, 50 + (basePts[f.id] ?? 0)));
    afterBoard[f.id] = Math.max(0, Math.min(100, 50 + (bundlePts[f.id] ?? 0)));
  }

  const approvalDeltaLeft = approvalDelta(baseBoard, afterBoard, -3);
  const approvalDeltaCenter = approvalDelta(baseBoard, afterBoard, 0);
  const approvalDeltaRight = approvalDelta(baseBoard, afterBoard, 3);
  const deficitMods = fiscalApprovalModifiers(80, -deltaCostPctGdp, false);
  const fiscalDeficitPenalty = deficitMods.reduce((sum, m) => sum + m.effect, 0);
  const netApprovalCenter = approvalDeltaCenter + fiscalDeficitPenalty;

  const sm = minimalStateMetrics();
  const baseMods = buildPoliticalBaseModifiers(baseBoard);
  const afterMods = buildPoliticalBaseModifiers(afterBoard);
  const topSectorImpacts = SECTORS.map((sectorType) => {
    const before = computeStateMetricMarginTotals({
      sectorType,
      stateMetrics: sm,
      countryId: input.countryId,
      year: input.year,
      politicalBaseModifiers: baseMods,
    }).cappedTotal;
    const after = computeStateMetricMarginTotals({
      sectorType,
      stateMetrics: sm,
      countryId: input.countryId,
      year: input.year,
      politicalBaseModifiers: afterMods,
    }).cappedTotal;
    return { sector: sectorType, deltaPp: after - before };
  }).sort((a, b) => Math.abs(b.deltaPp) - Math.abs(a.deltaPp));

  const bundleLabel = input.presetName ?? "custom_bundle";
  const summary = `${input.countryId} "${bundleLabel}" changes ${lawsChanged} law(s): cost ${deltaCostPctGdp >= 0 ? "+" : ""}${deltaCostPctGdp.toFixed(2)}% GDP (${bundleCostPctGdp.toFixed(1)}% total vs ${lafferKneePct}% Laffer knee), net center approval ${netApprovalCenter >= 0 ? "+" : ""}${netApprovalCenter.toFixed(2)} pts.`;

  return {
    countryId: input.countryId,
    year: input.year,
    bundleLabel,
    lawsChanged,
    baselineCostPctGdp,
    bundleCostPctGdp,
    deltaCostPctGdp,
    lafferKneePct,
    exceedsLafferKnee,
    approvalDeltaLeft,
    approvalDeltaCenter,
    approvalDeltaRight,
    fiscalDeficitPenalty,
    netApprovalCenter,
    topSectorImpacts: topSectorImpacts.slice(0, 6),
    summary,
  };
}

export interface BalanceGateResult {
  passed: boolean;
  failCount: number;
  directDeadLeverCount: number;
  reasons: string[];
}

export function evaluateBalanceGate(
  suiteReport: EconomistSuiteReport,
  options: { maxFails?: number; maxDirectDeadLevers?: number } = {}
): BalanceGateResult {
  const maxFails = options.maxFails ?? 0;
  const maxDirectDeadLevers = options.maxDirectDeadLevers ?? 0;
  const failCount = suiteReport.counts.fail;
  const directDeadLeverCount = suiteReport.allFlags.filter(
    (f) => f.code === "DEAD_LEVER" && !f.subject.startsWith("corp-margins:")
  ).length;

  const reasons: string[] = [];
  if (failCount > maxFails) {
    const failedIds = suiteReport.scorecard
      .filter((q) => q.status === "FAIL")
      .map((q) => q.id)
      .join(", ");
    reasons.push(
      `Economist scorecard has ${failCount} FAIL(s) (${failedIds}), max allowed ${maxFails}.`
    );
  }
  if (directDeadLeverCount > maxDirectDeadLevers) {
    reasons.push(
      `Found ${directDeadLeverCount} direct/same-category DEAD_LEVER flag(s), max allowed ${maxDirectDeadLevers}.`
    );
  }

  return {
    passed: reasons.length === 0,
    failCount,
    directDeadLeverCount,
    reasons,
  };
}
