import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { POSTURE_EFFECTS, POSTURE_META, type AlertPosture } from "@/lib/constants/orgPosture";
import {
  selectTreatyDefenders,
  type MutualDefenceContext,
  type TreatyDefender,
} from "@/lib/military/treatyDefence";
import {
  evaluateInvestmentSanctions,
  type InvestmentSanctionsEmbargoFact,
} from "@/lib/trade/rules/investmentSanctions";

export type DiplomacyPreviewAction = "declare_war" | "impose_embargo" | "set_posture";

export interface WarDeclarationPreview {
  action: "declare_war";
  actorCountryId: CountryId;
  targetCountryId: CountryId;
  /** Allies pulled in automatically via standing charter or Article 5 posture. */
  triggeredDefenders: TreatyDefender[];
  /** True when at least one binding alliance fires for the target. */
  triggersCollectiveDefence: boolean;
  /** Estimated approval rally/initial shift (matches war exhaustion opening step). */
  estimatedApprovalNote: string;
  /** Qualitative world-tension impact shown prior to confirming. */
  tensionNote: string;
  /** Additional risk warnings (existing investment lockouts, coalition size, etc.). */
  warnings: string[];
}

export interface EmbargoPreview {
  action: "impose_embargo";
  actorCountryId: CountryId;
  targetCountryId: CountryId;
  commodity: string;
  comprehensive: boolean;
  blocksCrossBorderInvestment: boolean;
  investmentBlockReason: string | null;
  warnings: string[];
  estimatedImpactNote: string;
}

export interface PosturePreview {
  action: "set_posture";
  organizationId: string;
  posture: AlertPosture;
  label: string;
  commitsMutualDefence: boolean;
  metricDeltas: Record<string, number>;
  summary: string;
}

export type DiplomacyPreviewResult = WarDeclarationPreview | EmbargoPreview | PosturePreview;

export function buildWarDeclarationPreview(params: {
  actorCountryId: CountryId;
  targetCountryId: CountryId;
  defenceContext: Pick<MutualDefenceContext, "pacts" | "blocs" | "enabled">;
  currentTurn: number;
  currentYear?: number;
  preset?: string | null;
  pairEmbargoes?: readonly InvestmentSanctionsEmbargoFact[];
  hasActiveWarBetweenPair?: boolean;
  hasActiveTruce?: boolean;
}): WarDeclarationPreview {
  const { actorCountryId, targetCountryId, defenceContext } = params;
  const triggeredDefenders = selectTreatyDefenders({
    context: defenceContext,
    defender: targetCountryId,
    attackers: [actorCountryId],
    attackedOnTurn: params.currentTurn,
  });

  const actorName = COUNTRY_CONFIGS[actorCountryId]?.name ?? actorCountryId;
  const targetName = COUNTRY_CONFIGS[targetCountryId]?.name ?? targetCountryId;
  const warnings: string[] = [];

  if (params.hasActiveWarBetweenPair) {
    warnings.push(`${actorName} and ${targetName} are already in a live war.`);
  }
  if (params.hasActiveTruce) {
    warnings.push(`An active truce currently blocks a new declaration between these countries.`);
  }
  if (triggeredDefenders.length > 0) {
    const names = triggeredDefenders
      .map((d) => COUNTRY_CONFIGS[d.countryId]?.name ?? d.countryId)
      .join(", ");
    warnings.push(`Mutual defence activates for ${targetName}: ${names} will enter automatically.`);
  }
  const sanctions = evaluateInvestmentSanctions({
    originCountryId: actorCountryId,
    targetCountryId,
    currentTurn: params.currentTurn,
    currentYear: params.currentYear,
    preset: params.preset,
    pairEmbargoes: params.pairEmbargoes ?? [],
  });
  if (sanctions.blocked) {
    warnings.push(sanctions.message);
  }

  return {
    action: "declare_war",
    actorCountryId,
    targetCountryId,
    triggeredDefenders,
    triggersCollectiveDefence: triggeredDefenders.length > 0,
    estimatedApprovalNote:
      "Opening rally up to +1.0 approval from peace, then war exhaustion drifts down -1.0 per in-game year (floor -25).",
    tensionNote:
      triggeredDefenders.length > 0
        ? "High world-tension spike expected (major coalition escalation)."
        : "Significant world-tension increase upon declaration.",
    warnings,
  };
}

export function buildEmbargoPreview(params: {
  actorCountryId: CountryId;
  targetCountryId: CountryId;
  commodity?: string;
  currentTurn: number;
  currentYear?: number;
  preset?: string | null;
  pairEmbargoes?: readonly InvestmentSanctionsEmbargoFact[];
}): EmbargoPreview {
  const commodity = params.commodity ?? "all";
  const comprehensive = commodity === "all";
  const projectedEmbargoes: InvestmentSanctionsEmbargoFact[] = comprehensive
    ? [
        ...(params.pairEmbargoes ?? []),
        {
          sourceCountry: params.actorCountryId,
          targetCountry: params.targetCountryId,
          commodity: "all",
          mode: "block",
          expiresTurn: params.currentTurn + 24,
        },
      ]
    : [...(params.pairEmbargoes ?? [])];

  const sanctions = evaluateInvestmentSanctions({
    originCountryId: params.actorCountryId,
    targetCountryId: params.targetCountryId,
    currentTurn: params.currentTurn,
    currentYear: params.currentYear,
    preset: params.preset,
    pairEmbargoes: projectedEmbargoes,
  });

  const warnings: string[] = [];
  if (comprehensive) {
    warnings.push(
      "Comprehensive embargo freezes new cross-border corporate openings and expansions between these nations."
    );
  }
  if (sanctions.blocked && !comprehensive) {
    warnings.push(sanctions.message);
  }

  return {
    action: "impose_embargo",
    actorCountryId: params.actorCountryId,
    targetCountryId: params.targetCountryId,
    commodity,
    comprehensive,
    blocksCrossBorderInvestment: sanctions.blocked,
    investmentBlockReason: sanctions.blocked ? sanctions.message : null,
    warnings,
    estimatedImpactNote: comprehensive
      ? "Blocks bilateral flows across all commodities and halts new bilateral corporate investment."
      : `Blocks bilateral ${commodity.replace(/_/g, " ")} shipments between both countries.`,
  };
}

export function buildPosturePreview(params: {
  organizationId: string;
  posture: AlertPosture;
}): PosturePreview {
  const meta = POSTURE_META[params.posture];
  return {
    action: "set_posture",
    organizationId: params.organizationId,
    posture: params.posture,
    label: meta.label,
    commitsMutualDefence: meta.commitsMembers,
    metricDeltas: { ...(POSTURE_EFFECTS[params.posture] ?? {}) },
    summary: meta.blurb,
  };
}
