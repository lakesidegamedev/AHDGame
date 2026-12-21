/**
 * Pure rules for the compact crisis rows on the board and the Actions page:
 * which severity band a score falls in, which section a crisis sits in, how a
 * list is ordered, and how the collapsed summary line reads.
 */
import { crisisSeverity, effectSeverityScore, type CrisisSeverity } from "@/lib/crises/severity";
import type { Crisis } from "@/lib/db/types/crisis";
import { SCRIPTED_REFERENCE_SEVERITY } from "@/lib/crises/v2/scriptedPacing";

/** A Crisis v2 severity at or above this is "Severe". */
export const HIGH_SEVERITY_SCORE = 70;
/** At or above this, below the high mark, is "Elevated". */
export const ELEVATED_SEVERITY_SCORE = 40;

export const SEVERITY_BAND_LABEL: Record<CrisisSeverity, string> = {
  high: "Severe",
  medium: "Elevated",
  low: "Watch",
};

/** Band for a 0..100 severity score. */
export function severityBandFromScore(score: number): CrisisSeverity {
  if (score >= HIGH_SEVERITY_SCORE) return "high";
  if (score >= ELEVATED_SEVERITY_SCORE) return "medium";
  return "low";
}

/** Stand-in score for a crisis with no v2 severity, taken from its effect-based band. */
const LEGACY_SCORE: Record<CrisisSeverity, number> = { high: 85, medium: 55, low: 20 };

/**
 * One comparable severity number. Crisis v2 carries a live 0..100 score; an
 * older crisis only has the band derived from its effects.
 */
export function crisisSeverityScore(input: {
  v2Severity: number | null | undefined;
  legacyBand: CrisisSeverity;
}): number {
  return input.v2Severity != null ? input.v2Severity : LEGACY_SCORE[input.legacyBand];
}

/**
 * The severity score to show for a crisis row. A scripted crisis holds a fixed
 * pacing reference (the same number for all of them) until someone eases it, so
 * its score is that reference's share applied to what its effects actually do.
 * Other v2 crises carry a live score and are shown as stored.
 */
export function crisisDisplayScore(input: {
  source: string | null | undefined;
  v2Severity: number | null | undefined;
  effectScore: number;
  legacyBand: CrisisSeverity;
  /** True for living-conflict response crises whose effects fire on resolution rather than opening. */
  isCampaignResponse?: boolean;
  /** Live 0..100 campaign severity/intensity for campaign-backed crises. */
  campaignSeverity?: number | null | undefined;
}): number {
  const campaignFloor =
    input.isCampaignResponse &&
    typeof input.campaignSeverity === "number" &&
    Number.isFinite(input.campaignSeverity)
      ? input.campaignSeverity
      : null;
  if (input.v2Severity == null) {
    const base = LEGACY_SCORE[input.legacyBand];
    if (campaignFloor != null) return Math.max(campaignFloor, base);
    if (input.isCampaignResponse && input.effectScore === 0) return Math.max(45, base);
    return base;
  }
  if (input.source !== "scripted") return input.v2Severity;
  if (input.effectScore === 0 && input.isCampaignResponse) {
    return campaignFloor != null ? Math.max(campaignFloor, input.v2Severity) : input.v2Severity;
  }
  const scaled = input.effectScore * Math.min(1, input.v2Severity / SCRIPTED_REFERENCE_SEVERITY);
  return campaignFloor != null ? Math.max(campaignFloor, scaled) : scaled;
}

/** `crisisDisplayScore` for a crisis document and its live v2 severity. */
export function crisisScoreFor(
  crisis: Pick<Crisis, "effects" | "v2" | "globalResponse" | "livingConflictEventId">,
  v2Severity: number | null | undefined,
  campaignSeverity?: number | null | undefined
): number {
  return crisisDisplayScore({
    source: crisis.v2?.source,
    v2Severity,
    effectScore: effectSeverityScore(crisis.effects),
    legacyBand: crisisSeverity(crisis),
    isCampaignResponse: !!(crisis.globalResponse || crisis.livingConflictEventId),
    campaignSeverity,
  });
}

export type CrisisImportanceTier = "global" | "national" | "regional" | "opportunity";

/** Group active items by real geopolitical/economic reach so local alerts do not drown global flashpoints. */
export function crisisImportanceTier(input: {
  scope: "global" | "country" | "region";
  kind: string;
}): CrisisImportanceTier {
  if (input.kind === "opportunity") return "opportunity";
  if (input.scope === "global") return "global";
  if (input.scope === "country") return "national";
  return "regional";
}

const TIER_ORDER: readonly CrisisImportanceTier[] = [
  "global",
  "national",
  "regional",
  "opportunity",
];

export type CrisisSection = "ongoing" | "warning" | "aftermath";

export const SECTION_ORDER: readonly CrisisSection[] = ["ongoing", "warning", "aftermath"];

export const SECTION_META: Record<CrisisSection, { title: string; hint: string }> = {
  ongoing: { title: "Ongoing", hint: "Happening now, highest impact first." },
  warning: { title: "Early warning", hint: "Signs of trouble that have not hit yet." },
  aftermath: { title: "Resolved", hint: "Crises that have ended." },
};

/** Ongoing crises first, then early warnings, then resolved crises. */
export function crisisSection(input: {
  status: "active" | "resolved";
  stage: string | null | undefined;
}): CrisisSection {
  if (input.status === "resolved") return "aftermath";
  if (input.stage === "signal") return "warning";
  return "ongoing";
}

export interface SortableCrisisRow {
  id: string;
  section: CrisisSection;
  score: number;
  startTurn: number;
  tier?: CrisisImportanceTier;
}

/** Section order, then tier (when present), then highest severity, then newest, then id so the order is total. */
export function compareCrisisRows(a: SortableCrisisRow, b: SortableCrisisRow): number {
  const bySection = SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section);
  if (bySection !== 0) return bySection;
  if (a.tier && b.tier && a.section !== "aftermath") {
    const byTier = TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier);
    if (byTier !== 0) return byTier;
  }
  if (b.score !== a.score) return b.score - a.score;
  if (b.startTurn !== a.startTurn) return b.startTurn - a.startTurn;
  return a.id.localeCompare(b.id);
}

export interface CrisisSummaryInput {
  title: string;
  band: CrisisSeverity;
  canRespond: boolean;
}

export interface CrisisListSummary {
  count: number;
  high: number;
  respondable: number;
  /** Worst crisis in a list already sorted worst first. */
  worst: string | null;
  /** "8 active crises, 2 severe". */
  headline: string;
}

/** Collapsed-row summary for a list already sorted by `compareCrisisRows`. */
export function summarizeCrises(rows: readonly CrisisSummaryInput[]): CrisisListSummary {
  const high = rows.filter((r) => r.band === "high").length;
  const respondable = rows.filter((r) => r.canRespond).length;
  const noun = rows.length === 1 ? "active crisis" : "active crises";
  const headline =
    rows.length === 0
      ? "No active crises"
      : high > 0
        ? `${rows.length} ${noun}, ${high} severe`
        : `${rows.length} ${noun}`;
  return { count: rows.length, high, respondable, worst: rows[0]?.title ?? null, headline };
}

export interface CrisisPlaceInput {
  scope: "global" | "country" | "region";
  countryIds: readonly string[];
  regionIds: readonly string[];
}

/** "Worldwide", the named countries, or the named regions, shortened past three. */
export function crisisPlaceLabel(
  crisis: CrisisPlaceInput,
  names: {
    country: (id: string) => string;
    region: (id: string) => string;
  }
): string {
  const list = (ids: readonly string[], name: (id: string) => string): string => {
    const labels = ids.map(name);
    return labels.length <= 3
      ? labels.join(", ")
      : `${labels.slice(0, 3).join(", ")} and ${labels.length - 3} more`;
  };
  const regionIds = crisis.regionIds ?? [];
  const countryIds = crisis.countryIds ?? [];
  if (crisis.scope === "region" && regionIds.length > 0) return list(regionIds, names.region);
  if (countryIds.length > 0) return list(countryIds, names.country);
  return crisis.scope === "global" ? "Worldwide" : "Unspecified area";
}
