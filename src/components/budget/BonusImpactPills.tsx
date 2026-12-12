"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import {
  type AggregateMetricImpact,
  type ProgramBonusUnit,
  type ScaledProgramBonus,
} from "@/lib/appropriations/rules/bonuses";
import { formatPercent, formatPerTurn, formatScore } from "@/lib/ui/numbers";

const SHORT_METRIC_LABELS: Record<string, string> = {
  "operations.agencyDelivery": "Agency Delivery",
  "economy.workerSecurity": "Worker Security",
  "economy.mobility": "Economic Mobility",
  "economy.householdIncome": "Household Income",
  "economy.stability": "Macro Stability",
  "economy.productivity": "Productivity",
  "economy.fiscal": "Fiscal Health",
  "economy.competition": "Competition",
  "education.universalSchooling": "Public Schooling",
  "education.teacherCorps": "Teacher Corps",
  "education.adultSkills": "Adult Skills",
  "education.attainment": "Literacy & Attainment",
  "education.research": "R&D & Science",
  "education.standards": "Academic Standards",
  "education.choice": "School Choice",
  "education.highSchoolGradRate": "HS Grad Rate",
  "education.testPerformance": "Test Scores",
  "education.literacyRate": "Literacy",
  "health.universalCare": "Health Coverage",
  "health.socialInsurance": "Social Insurance",
  "health.prevention": "Preventive Care",
  "health.outcomes": "Health Outcomes",
  "health.responsibility": "Cost Sharing",
  "health.providerChoice": "Provider Choice",
  "health.systemEfficiency": "Health Efficiency",
  "healthcare.affordabilityIndex": "Health Affordability",
  "healthcare.physicianRate": "Physicians",
  "infrastructure.publicHousing": "Public Housing",
  "infrastructure.transit": "Public Transit",
  "infrastructure.utilities": "Utilities & Telecom",
  "infrastructure.condition": "Infra Condition",
  "infrastructure.highways": "Highways & Freight",
  "infrastructure.ownership": "Homeownership",
  "infrastructure.development": "Development",
  "infrastructure.roadCondition": "Road Condition",
  "infrastructure.publicTransit": "Public Transit",
  "infrastructure.broadbandAccess": "Broadband",
  "infrastructure.infrastructureInvestmentGap": "Infra Gap",
  "order.dueProcess": "Due Process",
  "order.legalAid": "Legal Aid",
  "order.communityTrust": "Police Trust",
  "order.safety": "Public Safety",
  "order.courts": "Court Capacity",
  "order.policeStrength": "Police Strength",
  "order.deterrence": "Deterrence",
  "publicSafety.policePerCapita": "Police / 1k",
  "publicSafety.recidivismRate": "Recidivism",
  "environment.conservation": "Conservation",
  "environment.stewardship": "Land & Water",
  "environment.urbanAir": "Air Quality",
  "environment.energySecurity": "Energy Security",
  "environment.resourceDev": "Resource Dev",
  "environment.affordability": "Energy Affordability",
  "environment.extraction": "Extraction",
  "environment.energyTransitionProgress": "Energy Transition",
  "environment.carbonEmissions": "Carbon Emissions",
  "society.integration": "Civil Rights",
  "society.womensOpportunity": "Family Support",
  "society.socialMobility": "Social Mobility",
  "society.demography": "Demographics",
  "society.civicLife": "Civic Life",
  "society.familyStability": "Family Stability",
  "society.tradition": "Tradition",
  "social.incomeInequality": "Inequality",
  "social.childPoverty": "Child Poverty",
  "governance.participation": "Voting Access",
  "governance.openness": "Transparency",
  "governance.localAutonomy": "Federalism",
  "governance.integrity": "Anti-Corruption",
  "governance.administration": "Administration",
  "governance.decisiveness": "Executive Stability",
  "governance.centralAuthority": "Constitutional Order",
  "governance.militaryReadiness": "Military Readiness",
  "defense.diplomacy": "Diplomacy",
  "defense.institutions": "Foreign Aid",
  "defense.softPower": "Soft Power",
  "defense.security": "National Security",
  "defense.defenseIndustry": "Defense Industry",
  "defense.armedForces": "Armed Forces",
  "defense.projection": "Strategic Deterrence",
};

export function shortMetricLabel(metricId: string, fullLabel: string): string {
  return SHORT_METRIC_LABELS[metricId] ?? fullLabel;
}

export function formatBonusMagnitude(value: number, unit: ProgramBonusUnit, signed = true): string {
  const prefix = signed && value > 0.0005 ? "+" : "";
  switch (unit) {
    case "pct":
      return `${prefix}${formatPercent(value, 1)}`;
    case "per1k":
      return `${prefix}${formatScore(value, 2)}/1k`;
    case "perTurn":
      return formatPerTurn(`${prefix}${formatScore(value, 3)}`);
    case "pts":
    default:
      return `${prefix}${formatScore(value, 1)} pts`;
  }
}

export function formatBonusDelta(delta: number, unit: ProgramBonusUnit): string {
  if (Math.abs(delta) < 0.0005) return "0";
  const prefix = delta > 0 ? "+" : "";
  switch (unit) {
    case "pct":
      return `${prefix}${formatPercent(delta, 1)}`;
    case "per1k":
      return `${prefix}${formatScore(delta, 2)}`;
    case "perTurn":
      return `${prefix}${formatScore(delta, 3)}/t`;
    case "pts":
    default:
      return `${prefix}${formatScore(delta, 1)}`;
  }
}

function pillTone(sentiment: "positive" | "negative" | "neutral"): string {
  if (sentiment === "positive") return "border-success/35 bg-success/10 text-success";
  if (sentiment === "negative") return "border-error/35 bg-error/10 text-error";
  return "border-card-border bg-card-muted/60 text-muted";
}

export function BonusImpactPills({
  bonuses,
  compact = false,
  useFullLabels = false,
}: {
  bonuses: readonly ScaledProgramBonus[];
  compact?: boolean;
  useFullLabels?: boolean;
}) {
  const t = useTranslations("appropriations.bonuses");
  if (!bonuses.length) return null;
  return (
    <div
      className={`flex flex-wrap items-center gap-1 ${compact ? "mt-1" : "mt-1.5"}`}
      aria-label={t("lineBonusesAria")}
    >
      {bonuses.map((bonus) => {
        const changed = Math.abs(bonus.deltaFromCurrent) >= 0.005;
        const label = useFullLabels
          ? bonus.metricLabel
          : shortMetricLabel(bonus.metricId, bonus.metricLabel);
        return (
          <span
            key={`${bonus.metricId}:${bonus.unit}`}
            title={bonus.note ? `${bonus.metricLabel} (${bonus.note})` : bonus.metricLabel}
            className={`inline-flex max-w-full items-center gap-1 rounded border px-1.5 py-0.5 text-body-sm leading-tight transition-colors ${pillTone(
              changed ? bonus.sentiment : "neutral"
            )}`}
          >
            <span className="truncate font-medium text-foreground/85">{label}</span>
            <span className="shrink-0 font-mono font-semibold tabular-nums">
              {changed ? (
                <>
                  {formatBonusMagnitude(bonus.proposedValue, bonus.unit, bonus.unit !== "pct")}{" "}
                  <span className="opacity-85">
                    ({formatBonusDelta(bonus.deltaFromCurrent, bonus.unit)})
                  </span>
                </>
              ) : (
                formatBonusMagnitude(bonus.proposedValue, bonus.unit, bonus.unit !== "pct")
              )}
            </span>
          </span>
        );
      })}
    </div>
  );
}

export function EffectStrengthMeter({
  fundingPercent,
  effectStrength,
  compact = false,
}: {
  fundingPercent: number;
  effectStrength: number;
  compact?: boolean;
}) {
  const t = useTranslations("appropriations.bonuses");
  const effectPct = Math.round(effectStrength * 100);
  const textTone =
    fundingPercent < 50
      ? "text-error"
      : fundingPercent < 100
        ? "text-warning"
        : fundingPercent > 100
          ? "text-success"
          : "text-muted";

  if (compact) {
    return (
      <span
        className={`font-mono text-body-sm font-medium tabular-nums ${textTone}`}
        title={t("effectTooltip", { fundingPct: fundingPercent, effectPct })}
      >
        {t("effectCompact", { pct: effectPct })}
      </span>
    );
  }

  const barWidth = Math.max(0, Math.min(100, (effectPct / 134) * 100));
  const baselineTickLeft = (100 / 134) * 100;
  const fillColor =
    fundingPercent < 50
      ? "bg-error"
      : fundingPercent < 100
        ? "bg-warning"
        : fundingPercent > 100
          ? "bg-success"
          : "bg-primary";

  return (
    <div className="space-y-1">
      <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-card-muted">
        <div
          className={`h-full rounded-full transition-all duration-150 ${fillColor}`}
          style={{ width: `${barWidth}%` }}
        />
        <span
          aria-hidden
          className="absolute top-0 bottom-0 w-px bg-foreground/45"
          style={{ left: `${baselineTickLeft}%` }}
        />
      </div>
      <div className="flex items-center justify-between gap-2 text-body-sm tabular-nums">
        <span className="text-muted">{fundingPercent}%</span>
        <span className={`font-mono font-semibold ${textTone}`}>
          {t("effectCompact", { pct: effectPct })}
        </span>
      </div>
    </div>
  );
}

export function NationalMetricImpactPanel({
  impacts,
  title,
}: {
  impacts: readonly AggregateMetricImpact[];
  title?: string;
}) {
  const t = useTranslations("appropriations.bonuses");
  const [expanded, setExpanded] = useState(false);
  if (!impacts.length) return null;
  const resolvedTitle = title ?? t("projectedTitle");
  const limit = 6;
  const visible = expanded ? impacts : impacts.slice(0, limit);
  const improvedCount = impacts.filter((item) => item.sentiment === "positive").length;
  const reducedCount = impacts.filter((item) => item.sentiment === "negative").length;

  return (
    <section
      aria-label={resolvedTitle}
      className="rounded-xl border border-card-border bg-card px-4 py-3 shadow-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span aria-hidden className="h-3.5 w-[3px] shrink-0 rounded-full bg-primary" />
          <h2 className="text-body-sm font-semibold uppercase tracking-wide text-foreground">
            {resolvedTitle}
          </h2>
          <span className="font-mono text-body-sm text-muted tabular-nums">
            {t("impactSummary", {
              count: impacts.length,
              upPart: improvedCount > 0 ? t("upCount", { count: improvedCount }) : "",
              downPart: reducedCount > 0 ? t("downCount", { count: reducedCount }) : "",
            })}
          </span>
        </div>
        {impacts.length > limit && (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="text-body-sm font-medium text-primary-ink hover:underline"
          >
            {expanded ? t("collapse") : t("more", { count: impacts.length - limit })}
          </button>
        )}
      </div>

      <div className="mt-2 flex flex-wrap gap-1.5">
        {visible.map((impact) => (
          <span
            key={`${impact.metricId}:${impact.unit}`}
            title={t("impactTooltip", {
              label: impact.metricLabel,
              domain: impact.domain,
              count: impact.programCount,
            })}
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-body-sm ${pillTone(
              impact.sentiment
            )}`}
          >
            <span className="font-medium text-foreground">
              {shortMetricLabel(impact.metricId, impact.metricLabel)}
            </span>
            <span className="font-mono font-bold tabular-nums">
              {formatBonusMagnitude(impact.totalDeltaFromCurrent, impact.unit, true)}
            </span>
          </span>
        ))}
      </div>
    </section>
  );
}
