import { fundingResponse } from "@/lib/metricEngine/spendingChannel";
import { appropriationEffectStrength } from "./effectStrength";

export type ProgramBonusKind = "politicalPoints" | "spendingChannel" | "policyMetric";
export type ProgramBonusUnit = "pts" | "per1k" | "pct" | "perTurn";

export interface ProgramBonusSpec {
  metricId: string;
  metricLabel: string;
  domain: string;
  kind: ProgramBonusKind;
  /** Enacted effect at 100% funding (or channel impact at 100% spend). */
  baseValue: number;
  /** Per-capita annual spend at 100% funding, for spending-channel metrics. */
  channelPerCapitaAt100?: number;
  /** Half-saturation constant matching the metric engine's spending channel. */
  channelHalfSat?: number;
  /** Linear coefficient applied to fundingResponse(0..100). */
  channelCoeff?: number;
  unit: ProgramBonusUnit;
  higherIsBetter: boolean;
  note?: string;
}

export interface ScaledProgramBonus {
  metricId: string;
  metricLabel: string;
  domain: string;
  kind: ProgramBonusKind;
  unit: ProgramBonusUnit;
  higherIsBetter: boolean;
  baselineValue: number;
  currentValue: number;
  proposedValue: number;
  deltaFromBaseline: number;
  deltaFromCurrent: number;
  sentiment: "positive" | "negative" | "neutral";
  note?: string;
}

export interface AggregateMetricImpact {
  metricId: string;
  metricLabel: string;
  domain: string;
  unit: ProgramBonusUnit;
  higherIsBetter: boolean;
  totalDeltaFromCurrent: number;
  totalDeltaFromBaseline: number;
  sentiment: "positive" | "negative" | "neutral";
  programCount: number;
}

export interface BonusImpactLineLike {
  programId: string | null;
  fixed: boolean;
  currentPercent: number | null;
  proposedPercent: number | null;
  bonuses?: readonly ProgramBonusSpec[];
}

interface ChannelMetricDef {
  metricId: string;
  metricLabel: string;
  domain: string;
  halfSat: number;
  coeff: number;
  unit: ProgramBonusUnit;
  higherIsBetter: boolean;
}

// Coefficients match src/lib/metricEngine/registry/*.ts spending-channel formulas.
const CHANNEL_METRICS: Record<string, readonly ChannelMetricDef[]> = {
  education: [
    {
      metricId: "education.highSchoolGradRate",
      metricLabel: "High School Graduation Rate",
      domain: "Education",
      halfSat: 1300,
      coeff: 0.4,
      unit: "pts",
      higherIsBetter: true,
    },
    {
      metricId: "education.testPerformance",
      metricLabel: "Test Performance Index",
      domain: "Education",
      halfSat: 1300,
      coeff: 0.25,
      unit: "pts",
      higherIsBetter: true,
    },
    {
      metricId: "education.literacyRate",
      metricLabel: "Literacy Rate",
      domain: "Education",
      halfSat: 1300,
      coeff: 0.08,
      unit: "pts",
      higherIsBetter: true,
    },
  ],
  infrastructure: [
    {
      metricId: "infrastructure.roadCondition",
      metricLabel: "Road Condition",
      domain: "Infrastructure",
      halfSat: 1200,
      coeff: 0.6,
      unit: "pts",
      higherIsBetter: true,
    },
    {
      metricId: "infrastructure.publicTransit",
      metricLabel: "Public Transit",
      domain: "Infrastructure",
      halfSat: 1200,
      coeff: 0.85,
      unit: "pts",
      higherIsBetter: true,
    },
    {
      metricId: "infrastructure.broadbandAccess",
      metricLabel: "Broadband Access",
      domain: "Infrastructure",
      halfSat: 1200,
      coeff: 0.55,
      unit: "pts",
      higherIsBetter: true,
    },
    {
      metricId: "infrastructure.infrastructureInvestmentGap",
      metricLabel: "Infrastructure Investment Gap",
      domain: "Infrastructure",
      halfSat: 1200,
      coeff: -0.45,
      unit: "pts",
      higherIsBetter: false,
    },
  ],
  healthcare: [
    {
      metricId: "healthcare.affordabilityIndex",
      metricLabel: "Healthcare Affordability",
      domain: "Healthcare",
      halfSat: 4000,
      coeff: 0.3,
      unit: "pts",
      higherIsBetter: true,
    },
    {
      metricId: "healthcare.physicianRate",
      metricLabel: "Physicians per 1,000",
      domain: "Healthcare",
      halfSat: 4000,
      coeff: 0.045,
      unit: "per1k",
      higherIsBetter: true,
    },
  ],
  defense: [
    {
      metricId: "governance.militaryReadiness",
      metricLabel: "Military Readiness",
      domain: "Defense",
      halfSat: 2,
      coeff: 0.45,
      unit: "pts",
      higherIsBetter: true,
    },
  ],
  social: [
    {
      metricId: "social.incomeInequality",
      metricLabel: "Income Inequality (Gini)",
      domain: "Social Protection",
      halfSat: 2700,
      coeff: -0.04,
      unit: "pts",
      higherIsBetter: false,
    },
    {
      metricId: "social.childPoverty",
      metricLabel: "Child Poverty",
      domain: "Social Protection",
      halfSat: 2700,
      coeff: -0.04,
      unit: "pts",
      higherIsBetter: false,
    },
    {
      metricId: "publicSafety.recidivismRate",
      metricLabel: "Recidivism Rate",
      domain: "Public Order",
      halfSat: 2700,
      coeff: -0.06,
      unit: "pts",
      higherIsBetter: false,
    },
  ],
  environment: [
    {
      metricId: "environment.energyTransitionProgress",
      metricLabel: "Energy Transition Progress",
      domain: "Environment",
      halfSat: 200,
      coeff: 0.08,
      unit: "pts",
      higherIsBetter: true,
    },
    {
      metricId: "environment.carbonEmissions",
      metricLabel: "Carbon Emissions",
      domain: "Environment",
      halfSat: 200,
      coeff: -0.02,
      unit: "pts",
      higherIsBetter: false,
    },
  ],
  publicSafety: [
    {
      metricId: "publicSafety.policePerCapita",
      metricLabel: "Police per 1,000",
      domain: "Public Order",
      halfSat: 900,
      coeff: 0.035,
      unit: "per1k",
      higherIsBetter: true,
    },
  ],
};

const CHANNEL_ALIAS: Record<string, string> = {
  education: "education",
  infrastructure: "infrastructure",
  transport: "infrastructure",
  healthcare: "healthcare",
  health: "healthcare",
  defense: "defense",
  defence: "defense",
  military: "defense",
  social: "social",
  socialSecurity: "social",
  welfare: "social",
  environment: "environment",
  energy: "environment",
  publicSafety: "publicSafety",
  justice: "publicSafety",
  policing: "publicSafety",
};

export function spendingChannelBonusSpecs(
  programId: string,
  baselineAnnual: number | null,
  population: number | null
): ProgramBonusSpec[] {
  if (programId === "other" || programId === "programmes" || programId === "regionalOperations") {
    return [
      {
        metricId: "operations.agencyDelivery",
        metricLabel: "Agency Operations Delivery",
        domain: "Federal Operations",
        kind: "policyMetric",
        baseValue: 100,
        unit: "pct",
        higherIsBetter: true,
        note: "Diminishing-returns operational output",
      },
    ];
  }
  const channel = CHANNEL_ALIAS[programId];
  if (!channel) return [];
  const defs = CHANNEL_METRICS[channel];
  if (!defs?.length) return [];
  const validPop = typeof population === "number" && Number.isFinite(population) && population > 0;
  const validSpend =
    typeof baselineAnnual === "number" && Number.isFinite(baselineAnnual) && baselineAnnual > 0;
  const perCapitaAt100 = validPop && validSpend ? baselineAnnual / population : 0;
  return defs.map((def) => {
    const baseResponse =
      perCapitaAt100 > 0 ? fundingResponse(perCapitaAt100, def.halfSat, 100) : 50;
    return {
      metricId: def.metricId,
      metricLabel: def.metricLabel,
      domain: def.domain,
      kind: "spendingChannel",
      baseValue: def.coeff * baseResponse,
      ...(perCapitaAt100 > 0
        ? {
            channelPerCapitaAt100: perCapitaAt100,
            channelHalfSat: def.halfSat,
            channelCoeff: def.coeff,
          }
        : {}),
      unit: def.unit,
      higherIsBetter: def.higherIsBetter,
      note: `${def.domain} spending channel`,
    };
  });
}

function bonusValueAtPercent(spec: ProgramBonusSpec, percent: number): number {
  const ratio = Number.isFinite(percent) ? Math.max(0, percent) / 100 : 1;
  if (
    spec.kind === "spendingChannel" &&
    spec.channelPerCapitaAt100 !== undefined &&
    spec.channelHalfSat !== undefined &&
    spec.channelCoeff !== undefined
  ) {
    const perCapita = spec.channelPerCapitaAt100 * ratio;
    return spec.channelCoeff * fundingResponse(perCapita, spec.channelHalfSat, 100);
  }
  return spec.baseValue * appropriationEffectStrength(ratio);
}

function sentimentForDelta(
  delta: number,
  higherIsBetter: boolean
): "positive" | "negative" | "neutral" {
  if (Math.abs(delta) < 1e-4) return "neutral";
  const improved = higherIsBetter ? delta > 0 : delta < 0;
  return improved ? "positive" : "negative";
}

export function scaleProgramBonus(
  spec: ProgramBonusSpec,
  currentPercent: number,
  proposedPercent: number
): ScaledProgramBonus {
  const baselineValue = bonusValueAtPercent(spec, 100);
  const currentValue = bonusValueAtPercent(spec, currentPercent);
  const proposedValue = bonusValueAtPercent(spec, proposedPercent);
  const deltaFromBaseline = proposedValue - baselineValue;
  const deltaFromCurrent = proposedValue - currentValue;
  return {
    metricId: spec.metricId,
    metricLabel: spec.metricLabel,
    domain: spec.domain,
    kind: spec.kind,
    unit: spec.unit,
    higherIsBetter: spec.higherIsBetter,
    baselineValue,
    currentValue,
    proposedValue,
    deltaFromBaseline,
    deltaFromCurrent,
    sentiment: sentimentForDelta(deltaFromCurrent, spec.higherIsBetter),
    ...(spec.note ? { note: spec.note } : {}),
  };
}

export function scaleLineBonuses(line: BonusImpactLineLike): ScaledProgramBonus[] {
  if (!line.bonuses?.length) return [];
  const current = line.fixed ? 100 : (line.currentPercent ?? 100);
  const proposed = line.fixed ? 100 : (line.proposedPercent ?? current);
  return line.bonuses.map((spec) => scaleProgramBonus(spec, current, proposed));
}

export function summarizeNationalBonusImpacts(
  lines: readonly BonusImpactLineLike[]
): AggregateMetricImpact[] {
  const byKey = new Map<
    string,
    {
      metricId: string;
      metricLabel: string;
      domain: string;
      unit: ProgramBonusUnit;
      higherIsBetter: boolean;
      totalDeltaFromCurrent: number;
      totalDeltaFromBaseline: number;
      programIds: Set<string>;
    }
  >();

  for (const line of lines) {
    if (!line.bonuses?.length) continue;
    const scaled = scaleLineBonuses(line);
    for (const item of scaled) {
      if (Math.abs(item.deltaFromCurrent) < 1e-4) continue;
      const key = `${item.metricId}:${item.unit}`;
      const existing = byKey.get(key);
      const id = line.programId ?? item.metricId;
      if (existing) {
        existing.totalDeltaFromCurrent += item.deltaFromCurrent;
        existing.totalDeltaFromBaseline += item.deltaFromBaseline;
        existing.programIds.add(id);
      } else {
        byKey.set(key, {
          metricId: item.metricId,
          metricLabel: item.metricLabel,
          domain: item.domain,
          unit: item.unit,
          higherIsBetter: item.higherIsBetter,
          totalDeltaFromCurrent: item.deltaFromCurrent,
          totalDeltaFromBaseline: item.deltaFromBaseline,
          programIds: new Set([id]),
        });
      }
    }
  }

  return Array.from(byKey.values())
    .filter((entry) => Math.abs(entry.totalDeltaFromCurrent) >= 0.005)
    .map((entry): AggregateMetricImpact => ({
      metricId: entry.metricId,
      metricLabel: entry.metricLabel,
      domain: entry.domain,
      unit: entry.unit,
      higherIsBetter: entry.higherIsBetter,
      totalDeltaFromCurrent: entry.totalDeltaFromCurrent,
      totalDeltaFromBaseline: entry.totalDeltaFromBaseline,
      sentiment: sentimentForDelta(entry.totalDeltaFromCurrent, entry.higherIsBetter),
      programCount: entry.programIds.size,
    }))
    .sort((a, b) => Math.abs(b.totalDeltaFromCurrent) - Math.abs(a.totalDeltaFromCurrent));
}
