/**
 * Pure audits for voter approval ROI (including deficit-financing backlash),
 * corporate sector margin shockwaves across all 9 political categories x 15
 * operating sectors, and funded vs. underfunded appropriations delivery.
 */

import { fiscalApprovalModifiers } from "@/lib/approval/rules/performance";
import { appropriationEffectStrength } from "@/lib/appropriations/rules/effectStrength";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import { computeStateMetricMarginTotals } from "@/lib/corporations/sectorMetricMarginProfiles";
import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import { settleImplementation } from "@/lib/governmentFinance/rules/implementation";
import { getCatalog } from "@/lib/politicalLegislation/catalog";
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
import {
  POLITICAL_METRIC_CATEGORIES,
  type PoliticalMetricCategoryId,
  type PoliticalMetricId,
} from "@/lib/politicalMetrics/types";
import { computeEraIncomeBandIndex } from "./catalogAudit";
import type { BalanceFlag } from "./redFlags";

const OPERATING_SECTORS: readonly OperatingSectorType[] = [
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

function neutralBoard(value = 50): Record<PoliticalMetricId, number> {
  const board = {} as Record<PoliticalMetricId, number>;
  for (const family of POLITICAL_METRIC_FAMILIES) board[family.id] = value;
  return board;
}

function approvalDelta(
  before: Record<PoliticalMetricId, number>,
  after: Record<PoliticalMetricId, number>,
  electorate: number
): number {
  const objDiff = (objectiveScore(after) - objectiveScore(before)) * APPROVAL_POINTS_PER_SCORE;
  const affDiff =
    (affinityScore(after, electorate) - affinityScore(before, electorate)) *
    APPROVAL_POINTS_PER_SCORE;
  return APPROVAL_OBJECTIVE_WEIGHT * objDiff + APPROVAL_AFFINITY_WEIGHT * affDiff;
}

export interface ApprovalRoiRow {
  countryId: LawCountryId;
  lawId: string;
  title: string;
  category: PoliticalMetricCategoryId;
  fullCostPctGdp: number;
  approvalGainLeft: number;
  approvalGainCenter: number;
  approvalGainRight: number;
  approvalPerPctGdpCenter: number | null;
  fiscalDeficitPenalty: number;
  netApprovalIfDeficitFinanced: number;
}

export interface VoterApprovalRoiReport {
  year: number;
  lawsEvaluated: number;
  topApprovalRoi: ApprovalRoiRow[];
  worstApprovalRoi: ApprovalRoiRow[];
  deficitTrapLaws: ApprovalRoiRow[];
  flags: BalanceFlag[];
}

export function runVoterApprovalRoiAudit(
  countries: readonly { countryId: LawCountryId; base: FiscalBase }[],
  year = 2027
): VoterApprovalRoiReport {
  const baseBoard = neutralBoard(50);
  const rows: ApprovalRoiRow[] = [];
  const flags: BalanceFlag[] = [];

  for (const { countryId, base } of countries) {
    const bandIndex = computeEraIncomeBandIndex(countryId, base);
    const catalog = getCatalog(countryId, year);
    for (const law of catalog) {
      if (law.kind === "tax" || !law.levels) continue;
      const f0 = computeLawCost(law.levels[0], base, countryId, bandIndex, 1);
      const f4 = computeLawCost(law.levels[4], base, countryId, bandIndex, 1);
      const fullCostPctGdp = base.gdp > 0 ? (f4.cost - f0.cost) / base.gdp : 0;

      const pts = lawTargets(countryId, new Map([[law.id, 4]]));
      const afterBoard = { ...baseBoard };
      for (const family of POLITICAL_METRIC_FAMILIES) {
        afterBoard[family.id] = Math.max(
          0,
          Math.min(100, baseBoard[family.id] + (pts[family.id] ?? 0))
        );
      }

      const approvalGainLeft = approvalDelta(baseBoard, afterBoard, -3);
      const approvalGainCenter = approvalDelta(baseBoard, afterBoard, 0);
      const approvalGainRight = approvalDelta(baseBoard, afterBoard, 3);
      const approvalPerPctGdpCenter =
        fullCostPctGdp > 1e-6 ? approvalGainCenter / (fullCostPctGdp * 100) : null;

      const deficitMods = fiscalApprovalModifiers(80, -(fullCostPctGdp * 100), false);
      const fiscalDeficitPenalty = deficitMods.reduce((sum, m) => sum + m.effect, 0);
      const netApprovalIfDeficitFinanced = approvalGainCenter + fiscalDeficitPenalty;

      const row: ApprovalRoiRow = {
        countryId,
        lawId: law.id,
        title: law.title,
        category: law.category,
        fullCostPctGdp,
        approvalGainLeft,
        approvalGainCenter,
        approvalGainRight,
        approvalPerPctGdpCenter,
        fiscalDeficitPenalty,
        netApprovalIfDeficitFinanced,
      };
      rows.push(row);

      if (fiscalDeficitPenalty < 0 && netApprovalIfDeficitFinanced < 0) {
        flags.push({
          severity: netApprovalIfDeficitFinanced <= -1 ? "critical" : "warn",
          code: "TERRIBLE_MARGINAL_ROI",
          subject: `${countryId}:${law.id} (deficit-financed approval)`,
          countryId,
          summary: `Deficit backlash (${fiscalDeficitPenalty.toFixed(1)} pts) outweighs L0->L4 approval gain (+${approvalGainCenter.toFixed(2)} pts) for net ${netApprovalIfDeficitFinanced.toFixed(2)} pts.`,
          details: {
            fullCostPctGdp,
            approvalGainCenter,
            fiscalDeficitPenalty,
            netApprovalIfDeficitFinanced,
          },
        });
      }
    }
  }

  const withCost = rows.filter(
    (r) => r.approvalPerPctGdpCenter !== null && r.approvalPerPctGdpCenter > 0
  );
  const topApprovalRoi = [...withCost]
    .sort((a, b) => (b.approvalPerPctGdpCenter ?? 0) - (a.approvalPerPctGdpCenter ?? 0))
    .slice(0, 12);
  const worstApprovalRoi = [...withCost]
    .sort((a, b) => (a.approvalPerPctGdpCenter ?? 0) - (b.approvalPerPctGdpCenter ?? 0))
    .slice(0, 12);
  const deficitTrapLaws = rows
    .filter((r) => r.netApprovalIfDeficitFinanced < 0)
    .sort((a, b) => a.netApprovalIfDeficitFinanced - b.netApprovalIfDeficitFinanced)
    .slice(0, 20);

  return {
    year,
    lawsEvaluated: rows.length,
    topApprovalRoi,
    worstApprovalRoi,
    deficitTrapLaws,
    flags,
  };
}

function makeNeutralStateMetrics(): StateMetrics {
  const m = (value: number): StateMetricValue => ({ value });
  return {
    _id: "audit-neutral",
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

export interface CorporateMarginCategoryRow {
  category: PoliticalMetricCategoryId;
  shiftPoints: number;
  bySector: Record<OperatingSectorType, number>;
  topSector: OperatingSectorType;
  topDeltaPp: number;
  maxAbsDeltaPp: number;
}

export interface CorporateMarginShockReport {
  year: number;
  sectors: OperatingSectorType[];
  categories: CorporateMarginCategoryRow[];
  flags: BalanceFlag[];
}

export function runCorporateMarginShockAudit(year = 2027): CorporateMarginShockReport {
  const shiftPoints = 30;
  const sm = makeNeutralStateMetrics();
  const baseBoard = neutralBoard(50);
  const baseMods = buildPoliticalBaseModifiers(baseBoard);

  const baseTotals = new Map<OperatingSectorType, number>();
  for (const sectorType of OPERATING_SECTORS) {
    baseTotals.set(
      sectorType,
      computeStateMetricMarginTotals({
        sectorType,
        stateMetrics: sm,
        countryId: "US",
        year,
        politicalBaseModifiers: baseMods,
      }).cappedTotal
    );
  }

  const categories: CorporateMarginCategoryRow[] = [];
  const flags: BalanceFlag[] = [];

  for (const catDef of POLITICAL_METRIC_CATEGORIES) {
    const category = catDef.id;
    const shifted = { ...baseBoard };
    for (const family of POLITICAL_METRIC_FAMILIES) {
      if (family.categoryId === category) shifted[family.id] = 50 + shiftPoints;
    }
    const shiftedMods = buildPoliticalBaseModifiers(shifted);
    const bySector = {} as Record<OperatingSectorType, number>;
    let topSector: OperatingSectorType = OPERATING_SECTORS[0];
    let topDeltaPp = 0;
    let maxAbsDeltaPp = 0;

    for (const sectorType of OPERATING_SECTORS) {
      const next = computeStateMetricMarginTotals({
        sectorType,
        stateMetrics: sm,
        countryId: "US",
        year,
        politicalBaseModifiers: shiftedMods,
      }).cappedTotal;
      const delta = next - (baseTotals.get(sectorType) ?? 0);
      bySector[sectorType] = delta;
      if (Math.abs(delta) > maxAbsDeltaPp) {
        maxAbsDeltaPp = Math.abs(delta);
        topSector = sectorType;
        topDeltaPp = delta;
      }
    }

    categories.push({
      category,
      shiftPoints,
      bySector,
      topSector,
      topDeltaPp,
      maxAbsDeltaPp,
    });

    if (maxAbsDeltaPp < 1e-4) {
      flags.push({
        severity: "info",
        code: "DEAD_LEVER",
        subject: `corp-margins:${category}`,
        summary: `Shifting "${category}" +${shiftPoints} pts has zero corporate sector margin spillover.`,
        details: { category, shiftPoints, maxAbsDeltaPp },
      });
    }
  }

  return {
    year,
    sectors: [...OPERATING_SECTORS],
    categories,
    flags,
  };
}

export interface AppropriationsCurvePoint {
  fundingRatio: number;
  effectStrength: number;
  efficiencyPerDollar: number | null;
  marginalStrengthPerExtraDollar: number | null;
}

export interface BottleneckScenarioRow {
  scenario: string;
  fundingRatio: number;
  capacityRatio: number;
  coverageRatio: number;
  rampFactor: number;
  implementationFactor: number;
  bindingConstraint: string;
}

export interface AppropriationsDeliveryReport {
  curve: AppropriationsCurvePoint[];
  bottlenecks: BottleneckScenarioRow[];
  flags: BalanceFlag[];
}

const FUNDING_RATIOS = [0, 0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0] as const;

export function runAppropriationsDeliveryAudit(): AppropriationsDeliveryReport {
  const curve: AppropriationsCurvePoint[] = [];
  const flags: BalanceFlag[] = [];

  for (let i = 0; i < FUNDING_RATIOS.length; i++) {
    const ratio = FUNDING_RATIOS[i];
    const strength = appropriationEffectStrength(ratio);
    const efficiencyPerDollar = ratio > 0 ? strength / ratio : null;
    const prev = i > 0 ? curve[i - 1] : null;
    const marginalStrengthPerExtraDollar =
      prev !== null && ratio > prev.fundingRatio
        ? (strength - prev.effectStrength) / (ratio - prev.fundingRatio)
        : null;

    curve.push({
      fundingRatio: ratio,
      effectStrength: strength,
      efficiencyPerDollar,
      marginalStrengthPerExtraDollar,
    });

    if (
      ratio >= 1.5 &&
      marginalStrengthPerExtraDollar !== null &&
      marginalStrengthPerExtraDollar < 0.25
    ) {
      flags.push({
        severity: "warn",
        code: "TERRIBLE_MARGINAL_ROI",
        subject: `appropriations:${ratio}x`,
        summary: `Overfunding to ${(ratio * 100).toFixed(0)}% only adds ${marginalStrengthPerExtraDollar.toFixed(3)} strength per extra 100% dollar.`,
        details: { fundingRatio: ratio, effectStrength: strength, marginalStrengthPerExtraDollar },
      });
    }
  }

  const scenarios = [
    {
      scenario: "fully_funded",
      fundingRatio: 1,
      capacityRatio: 1,
      coverageRatio: 1,
      rampFactor: 1,
    },
    {
      scenario: "underfunded_50",
      fundingRatio: 0.5,
      capacityRatio: 1,
      coverageRatio: 1,
      rampFactor: 1,
    },
    {
      scenario: "low_capacity_50",
      fundingRatio: 1,
      capacityRatio: 0.5,
      coverageRatio: 1,
      rampFactor: 1,
    },
    {
      scenario: "dual_bottleneck_50_50",
      fundingRatio: 0.5,
      capacityRatio: 0.5,
      coverageRatio: 1,
      rampFactor: 1,
    },
  ];

  const bottlenecks: BottleneckScenarioRow[] = scenarios.map((s) => {
    const settled = settleImplementation({
      fundingRatio: s.fundingRatio,
      capacityRatio: s.capacityRatio,
      coverageRatio: s.coverageRatio,
      rampFactor: s.rampFactor,
    });
    return {
      scenario: s.scenario,
      fundingRatio: settled.fundingRatio,
      capacityRatio: settled.capacityRatio,
      coverageRatio: settled.coverageRatio,
      rampFactor: settled.rampFactor,
      implementationFactor: settled.implementationFactor,
      bindingConstraint: settled.bindingConstraint,
    };
  });

  return { curve, bottlenecks, flags };
}
