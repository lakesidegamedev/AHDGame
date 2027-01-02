import type { CountryId } from "@/lib/constants/countries";
import type { NationalizationProvisionDetail } from "@/lib/nationalization/billTargetPreview";
import type { ProvisionEffectChip } from "@/lib/legislature/provisionEffects";

/**
 * A policy option's display text, kept structured.
 *
 * Never pre-combined into "Name: explanation". The old combiner dropped
 * `option.name` whenever the explanation already contained ": ", which made the
 * rendered title a fragment of the explanation for 33 of the 2502 seeded
 * options. Keeping the two fields apart removes the failure mode.
 */
export interface ProvisionLabel {
  name: string;
  explanation?: string;
}

export interface ProvisionFiscal {
  currencyCode: string;
  proposed?: { cost: number; revenue: number; net: number };
  current?: { cost: number; revenue: number; net: number };
  netDelta?: number;
  /** One-time accrued transition claim, separate from annual spending. */
  transitionCost?: number;
  /** One-time or multi-turn temporary outlay (e.g. stimulus checks), separate from annual spending. */
  temporaryTotalCost?: number;
  temporaryPerTurnCost?: number;
  temporaryDurationTurns?: number;
  temporaryGdpPercent?: number;
  currentRate?: number;
  proposedRate?: number;
  revenueDelta?: number;
}

export interface ProvisionMetricEffect {
  metric: string;
  /** Proposed minus current favorable modeled pressure. */
  favorableNormalizedDelta: number;
}

/**
 * Which budget and fiscal base a provision resolves against.
 *
 * `countryId` is the broad `CountryId`, not `LawCountryId`: regional
 * legislatures exist for countries outside the political-legislation roster, and
 * the current-law lookup applies to all of them. Fiscal resolution narrows to
 * the four law countries itself, via `COST_INCOME_ANCHORS`.
 */
export type FiscalScope =
  | { scope: "national"; countryId: CountryId }
  | { scope: "region"; countryId: CountryId; regionId: string };

/**
 * One bill provision, resolved for display.
 *
 * Emitted identically by the national adapter (`congress/billEnrichment`) and
 * the regional adapter (`legislature/queries/stateBillQueries`) so both feed the
 * same `BillProvisionCard`.
 */
export interface ProvisionDisplay {
  legislationTypeId?: string;
  legislationTypeName: string;
  policyOptionId?: string;

  proposed: ProvisionLabel;
  /** Absent for subsidy / end_subsidy provisions, which have no current law. */
  current?: ProvisionLabel;
  proposedPolicyIndex?: number;
  currentPolicyIndex?: number;

  effectDirection: number;
  directionLabel: "Left" | "Center" | "Right";
  positionLabel?: string;
  effectTargetLabel?: string;
  effectTargetsWeighted?: { metricCategoryId: string; metricId: string; weight: number }[];
  effects?: ProvisionEffectChip[];

  bucketApprovals?: Record<string, number>;
  policyDomain?: string;
  policyOptionScores?: number[];
  economic?: number;
  social?: number;

  fiscal?: ProvisionFiscal;
  /** Reviewed-law proposal-time metric comparison. */
  metricEffects?: ProvisionMetricEffect[];
  /** Direct game-rule lever note for reviewed laws (freight, monopoly, wage floor, readiness, L54). */
  leverNote?: string;
  annualCostPerCapita?: number | null;
  gdpPerCapitaMultiplier?: number | null;

  // Adapter-owned extras.
  type?: "subsidy" | "end_subsidy";
  scopeType?: "economy_wide" | "sector";
  targetSectorType?: string | null;
  nationalizationDetail?: NationalizationProvisionDetail;
}
