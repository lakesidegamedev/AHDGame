import type { DeltaReason } from "@/components/ui";
import { currencySymbolSep } from "@/lib/currency/symbolSep";
import type { GovernanceStyleScore } from "@/lib/governanceStyle/score";
import type { MetricLawState } from "@/lib/resetLegislation/rules/metricPolicyStatus";
import type { PrimaryMetricDefinition } from "@/lib/resetMetrics/catalog";
import type { OpeningMetricObservation } from "@/lib/resetMetrics/rules/openingObservation";
import type { MetricPolicyPressure } from "@/lib/resetMetrics/rules/policyPressure";
import type { ResetV2Country } from "@/lib/resetVersions/rules";
import { getCurrencyPrefix } from "@/lib/utils/budgetCalculations";
import type { ResetMetricDetailResponse } from "@/components/metrics/ResetMetricHistoryChart";

export type ResetMetricCountry = ResetV2Country;

export type ResetMetricRow = PrimaryMetricDefinition & {
  observation: OpeningMetricObservation;
  conditionScore: number | null;
  policyPressure?: MetricPolicyPressure | null;
  temporaryActionEffect: {
    favorableNormalizedPoints: number;
    contributingActions: string[];
  } | null;
  legislativeEffect: {
    favorableNormalizedPoints: number;
    contributingPrograms: string[];
  } | null;
  standingLaws: {
    familyId: string;
    familyTitle: string;
    currentLawTitle: string;
    policyLevelTitle: string;
    state: MetricLawState;
    favorableNormalizedPoints: number | null;
    nextFundingTurn?: number | null;
  }[];
};

export type ResetMetricBoardResponse = {
  version: "v2";
  countryId: ResetMetricCountry;
  scope: "national" | "regional";
  regionId: string | null;
  asOfTurn: number;
  governanceStyle: GovernanceStyleScore | null;
  metrics: ResetMetricRow[];
};

export type MetricCategory = {
  id: string;
  name: string;
  metrics: ResetMetricRow[];
  provisional: number;
  influenced: number;
  conditionScore: number | null;
  scoredMetrics: number;
};

export const CATEGORY_ICONS: Record<string, string> = {
  economic: "currency",
  social: "users",
  governance: "library",
  education: "cap",
  healthcare: "heart",
  infrastructure: "building",
  publicSafety: "scales",
  environment: "globe",
  mediaInformation: "library",
  population: "users",
  security: "shield",
};

export function readableCategory(category: string): string {
  return category
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/^./, (letter) => letter.toUpperCase());
}

export function valueLabel(
  row: ResetMetricRow,
  countryId: ResetMetricCountry,
  preset?: string | null
): string {
  const value = row.observation.value;
  if (value === null) return "Unavailable";
  if (row.id === "02") {
    const symbol = getCurrencyPrefix(countryId, undefined, preset);
    const formatted = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(value);
    return `${symbol}${currencySymbolSep(symbol)}${formatted}`;
  }
  const precision = Math.abs(value) < 10 ? 2 : 1;
  const formatted = new Intl.NumberFormat("en-US", {
    maximumFractionDigits: precision,
  }).format(value);
  return `${formatted}${row.unit.startsWith("%") ? "" : " "}${row.unit}`;
}

export function interpretationLabel(
  interpretation: PrimaryMetricDefinition["interpretation"]
): string {
  switch (interpretation) {
    case "higher":
      return "Higher is generally better";
    case "lower":
      return "Lower is generally better";
    case "band":
      return "A balanced range is preferred";
    case "context":
      return "Direction depends on context";
  }
}

export function interpretationShort(
  interpretation: PrimaryMetricDefinition["interpretation"]
): string {
  switch (interpretation) {
    case "higher":
      return "Higher";
    case "lower":
      return "Lower";
    case "band":
      return "Band";
    case "context":
      return "Context";
  }
}

export function interpretationTone(
  interpretation: PrimaryMetricDefinition["interpretation"]
): string {
  switch (interpretation) {
    case "higher":
      return "border-success/40 bg-success/10 text-success";
    case "lower":
      return "border-warning/40 bg-warning/10 text-warning";
    case "band":
      return "border-primary/40 bg-primary/10 text-primary";
    case "context":
      return "border-card-border bg-card-muted text-muted";
  }
}

export function regionalDifferenceLabel(
  metric: ResetMetricRow,
  countryId: ResetMetricCountry,
  delta: number,
  preset?: string | null
): { text: string; className: string } {
  if (Math.abs(delta) < 0.005) {
    return { text: "Matches the national figure", className: "text-muted" };
  }
  const absolute = Math.abs(delta);
  const formatted = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(absolute);
  let amount: string;
  if (metric.id === "02") {
    const symbol = getCurrencyPrefix(countryId, undefined, preset);
    amount = `${symbol}${currencySymbolSep(symbol)}${new Intl.NumberFormat("en-US", {
      maximumFractionDigits: 0,
    }).format(absolute)}`;
  } else if (metric.unit.startsWith("%")) {
    amount = `${formatted} percentage ${absolute === 1 ? "point" : "points"}`;
  } else if (metric.unit.includes("index") || metric.unit.includes("Gini points")) {
    amount = `${formatted} ${absolute === 1 ? "point" : "points"}`;
  } else if (metric.unit.includes("years")) {
    amount = `${formatted} ${absolute === 1 ? "year" : "years"}`;
  } else {
    amount = `${formatted} ${metric.unit}`;
  }

  if (metric.interpretation === "higher" || metric.interpretation === "lower") {
    const favorable =
      (metric.interpretation === "higher" && delta > 0) ||
      (metric.interpretation === "lower" && delta < 0);
    return {
      text: `${amount} ${favorable ? "better" : "worse"} than national`,
      className: favorable ? "text-success" : "text-error",
    };
  }
  return {
    text: `${amount} ${delta > 0 ? "above" : "below"} national`,
    className: "text-muted",
  };
}

export function ordinal(value: number): string {
  const remainder100 = value % 100;
  if (remainder100 >= 11 && remainder100 <= 13) return `${value}th`;
  switch (value % 10) {
    case 1:
      return `${value}st`;
    case 2:
      return `${value}nd`;
    case 3:
      return `${value}rd`;
    default:
      return `${value}th`;
  }
}

export function regionalRankLabel(
  metric: ResetMetricRow,
  regions: ResetMetricDetailResponse["regions"],
  regionId: string | null,
  value: number
): string | null {
  const observations = regions.filter((region) => Number.isFinite(region.value));
  if (observations.length === 0) return null;
  const includesCurrent = observations.some((region) => region.regionId === regionId);
  const total = observations.length + (includesCurrent ? 0 : 1);
  const outranking = observations.filter((region) =>
    metric.interpretation === "lower" ? region.value < value : region.value > value
  ).length;
  const rank = outranking + 1;
  if (metric.interpretation === "higher" || metric.interpretation === "lower") {
    return `${ordinal(rank)} of ${total} nationally`;
  }
  return `Value rank: ${ordinal(rank)} highest of ${total} nationally`;
}

export function lawStatePresentation(
  state: MetricLawState,
  interpretation: PrimaryMetricDefinition["interpretation"],
  turnsUntilFunding?: number | null
): { label: string; className: string; explanation: string } {
  if (state === "equilibrium") {
    return {
      label: "At equilibrium",
      className: "text-success",
      explanation: "Already reflected in the current score, so this law adds no new movement.",
    };
  }
  if (state === "awaiting_first_funding") {
    const due =
      turnsUntilFunding && turnsUntilFunding > 0
        ? ` Next funding round in ${turnsUntilFunding} ${turnsUntilFunding === 1 ? "turn" : "turns"}.`
        : "";
    return {
      label: "Awaiting first funding",
      className: "text-muted",
      explanation: `In force, waiting for its first annual budget round before taking effect.${due}`,
    };
  }
  if (state === "implementation_stalled") {
    return {
      label: "Implementation stalled",
      className: "text-warning",
      explanation: "In force, but the responsible agency lacks funded capacity to deliver it.",
    };
  }

  const favorable = state === "pushing_favorable";
  let label: string;
  if (interpretation === "higher") {
    label = favorable ? "Pushing upward" : "Pulling downward";
  } else if (interpretation === "lower") {
    label = favorable ? "Pulling downward" : "Pushing upward";
  } else {
    label = favorable
      ? "Moving toward the preferred range"
      : "Moving away from the preferred range";
  }
  return {
    label,
    className: favorable ? "text-success" : "text-error",
    explanation: favorable
      ? "Funded and actively improving this measure."
      : "Funded and currently pulling this measure down.",
  };
}

export function buildPolicyDrivers(metric: ResetMetricRow): {
  totalDelta: number;
  summary: string;
  reasons: DeltaReason[];
} | null {
  const pressure = metric.policyPressure ?? null;
  if (!pressure && !metric.temporaryActionEffect && !metric.legislativeEffect) return null;

  const reasons: DeltaReason[] = [];
  const activeLaws = metric.standingLaws.filter(
    (law) =>
      law.favorableNormalizedPoints !== null &&
      Math.abs(law.favorableNormalizedPoints) >= 0.005 &&
      law.state !== "implementation_stalled" &&
      law.state !== "awaiting_first_funding"
  );

  for (const law of activeLaws) {
    reasons.push({
      label: law.currentLawTitle,
      delta: law.favorableNormalizedPoints ?? 0,
      detail: `${law.familyTitle}: ${law.policyLevelTitle}.`,
    });
  }

  const netLaw = pressure?.netLaw ?? metric.legislativeEffect?.favorableNormalizedPoints ?? 0;
  if (activeLaws.length === 0 && Math.abs(netLaw) >= 0.005) {
    const programs = metric.legislativeEffect?.contributingPrograms ?? [];
    reasons.push({
      label: "Standing law changes",
      delta: netLaw,
      detail:
        programs.length > 0
          ? programs.join(", ")
          : "Net law pressure compared with starting policy.",
    });
  } else if (activeLaws.length > 0 && pressure && Math.abs(pressure.openingLaw) >= 0.005) {
    reasons.push({
      label: "Starting law baseline",
      delta: -pressure.openingLaw,
      detail: "Baseline effect already built into the starting score.",
    });
  }

  const cabinet = pressure?.cabinet ?? metric.temporaryActionEffect?.favorableNormalizedPoints ?? 0;
  if (Math.abs(cabinet) >= 0.005) {
    const actions = metric.temporaryActionEffect?.contributingActions ?? [];
    reasons.push({
      label: "Cabinet actions",
      delta: cabinet,
      detail:
        actions.length > 0
          ? actions.join(", ")
          : "Temporary executive actions affecting this measure.",
    });
  }

  const totalDelta = pressure ? pressure.combined : netLaw + cabinet;
  const summary =
    totalDelta > 0.005
      ? "Active laws and Cabinet actions are pushing this measure in a favorable direction."
      : totalDelta < -0.005
        ? "Active laws and Cabinet actions are pulling this measure down."
        : "Policy drivers are balanced right now. Market and world conditions still move this measure.";

  return { totalDelta, summary, reasons };
}
