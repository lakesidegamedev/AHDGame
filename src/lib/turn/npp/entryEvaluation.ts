// src/lib/turn/npp/entryEvaluation.ts
/**
 * Pre-pricing entry-gate evaluation for one NPP corporation (step 5 of makeNppCorpDecision).
 *
 * Selects the entry candidate, applies expectational and pacing gates (profitability, margin band, logistics, cohort eligibility, shortage credit, glut, nominal cash surplus), scores shortage pressure, and builds the funnel diagnostic naming the first binding gate. The frontier-entry overlay consumes this: the diagnostic reason selects relaxable rejections and gate values are re-verified there.
 *
 * Pure over decision-local inputs: no db, clock, randomness, environment, network, or async. Gate order mirrors capacityDecisionTelemetry so the diagnostic names the gate that actually bound.
 */
import {
  ESSENTIAL_SHORTAGE_SCORE,
  expansionFrontierStates,
  findBestMarketCandidate,
  sectorPeakShortageScore,
  type CommodityPriceRatioFn,
  type PlacementSignals,
} from "@/lib/turn/npp/marketSignals";
import { resolveFragileEntryTreatment } from "@/lib/turn/npp/fragileMarketSupply";
import {
  blankNppCandidateExclusions,
  buildNppMarketEntryDiagnostic,
} from "@/lib/turn/npp/entryDiagnostics";
import { bucketKey } from "@/lib/market/marketBuckets";
import { isPhysicallyShort } from "@/lib/turn/npp/rules/marketSaturation";
import { ORDINARY_ENTRY_MIN_SHORTAGE } from "@/lib/turn/npp/nppCorporationTuning";
import type { Corporation, CorporateSector } from "@/lib/db/types";
import type { MarketCandidate } from "@/lib/turn/npp/marketCandidates";
import type { NppMarketEntryDiagnostic } from "@/lib/db/types/marketFormation";
import type { CorporationType } from "@/lib/constants/corporations";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";
import { foundingRecipeFor, type FoundingRecipeWorld } from "@/lib/turn/npp/foundingRecipeChoice";
import { recipePeakOutputRatio } from "@/lib/turn/npp/rules/foundingRecipe";
import { groupNeedForLane, type GroupSupplyNeeds } from "@/lib/corporations/groups/supplyNeeds";

export interface NppEntryEvaluationInput {
  corp: Corporation;
  sectors: CorporateSector[];
  candidatesByCountry: Map<string, MarketCandidate[]>;
  stateControlled: ReadonlySet<string>;
  priceRatioOf: CommodityPriceRatioFn;
  placementSignals: PlacementSignals | undefined;
  plantsEnabled: boolean;
  eraUnitScale: number;
  /** Net-of-overhead profitability gating expansion. */
  profitable: boolean;
  marginPct: number;
  marginFloorPct: number;
  /** Post-floor liquid capital less the nominal founding surplus. */
  surplusCash: number;
  minCash: number;
  sectorCount: number;
  logisticsSupportedSectors: number;
  allowExpansion: boolean;
  /** False when owner policy or parent mandate explicitly forbids founding. */
  policyAllowsFounding?: boolean;
  ordinaryEntryEligible?: boolean;
  shortageEntryEligible?: boolean;
  /**
   * Widened cohort slots that apply only to a logistics target in a critical
   * shortage. Absent falls back to the ordinary slots.
   */
  criticalLogisticsEntryEligible?: boolean;
  criticalLogisticsShortageEligible?: boolean;
  retailExpansionPaused?: boolean;
  /** Per-turn founding cap already reached before this decision. */
  entryCapReached: boolean;
  /**
   * Funded producer market only: the entrant builds the recipe whose outputs
   * are short (rules/foundingRecipe). Absent keeps the standard recipe.
   */
  fundedRecipeWorld?: FoundingRecipeWorld;
  /** Group input needs by commodity; present only for a supply-directed subsidiary. */
  groupSupplyNeeds?: GroupSupplyNeeds;
  turn?: number;
}

export interface NppEntryEvaluation {
  entryCandidate: MarketCandidate | null;
  expansion: MarketCandidate | null;
  hasLogisticsCapacity: boolean;
  marketEntryEligible: boolean;
  /** The candidate's shortage is critical, so the profit and margin screens are bypassed. */
  criticalShortage: boolean;
  /** Strategy lever as applied: relaxed for a critical logistics target. */
  allowExpansion: boolean;
  /** False when owner policy or parent mandate explicitly forbids founding. */
  policyAllowsFounding?: boolean;
  exceptionalShortageEntry: boolean;
  ordinaryEntryTargetGlutted: boolean;
  ordinaryEntry: boolean;
  foundingStrategyId: string | undefined;
  diagnostic: NppMarketEntryDiagnostic;
}

export function evaluateNppEntry(input: NppEntryEvaluationInput): NppEntryEvaluation {
  const { corp, sectors, candidatesByCountry, stateControlled, priceRatioOf, placementSignals } =
    input;
  // Expansion has no fixed corporation-size ceiling. It proceeds one site at a
  // time on deterministic cohort slots, prefers the neighboring-state frontier,
  // and pauses when the current logistics strength cannot support another site.
  // A critical shortage may use corporate credit on that same cohort slot.
  const existingBuckets = new Set(sectors.map((s) => bucketKey(s.stateId, s.sectorType)));
  const frontierStates = expansionFrontierStates(corp.countryId, corp.headquartersState, sectors);
  const candidateExclusions = blankNppCandidateExclusions();
  const entryCandidate = findBestMarketCandidate(
    corp.countryId,
    corp.headquartersState,
    corp.type,
    corp.secondaryType,
    existingBuckets,
    candidatesByCountry,
    stateControlled,
    priceRatioOf,
    input.plantsEnabled,
    input.eraUnitScale,
    placementSignals,
    frontierStates,
    candidateExclusions,
    undefined,
    input.groupSupplyNeeds && input.turn != null
      ? (sectorType: string) => {
          const need = groupNeedForLane(
            sectorType as CorporationType,
            input.groupSupplyNeeds,
            input.turn ?? 0
          );
          if (need.missingUnits > 0) return 1.5;
          return need.neededUnits > 0 ? 1.15 : 1;
        }
      : undefined
  );
  const {
    candidatePriceRatioOf: entryCandidatePriceRatioOf,
    interventionTargetCommodity,
    foundingStrategyId: fragileStrategyId,
  } = resolveFragileEntryTreatment(entryCandidate, placementSignals, priceRatioOf);
  // The fragile-market treatment keeps priority; otherwise a funded world
  // builds the candidate lane's shortest recipe.
  const candidateLane = entryCandidate ? entryCandidate.sectorType : null;
  const foundingStrategyId =
    fragileStrategyId ??
    (entryCandidate && candidateLane && input.fundedRecipeWorld
      ? foundingRecipeFor(
          candidateLane,
          entryCandidate.countryId,
          entryCandidatePriceRatioOf,
          input.fundedRecipeWorld,
          placementSignals?.stateInputAvailabilityOf
            ? {
                stateId: entryCandidate.stateId,
                availabilityOf: placementSignals.stateInputAvailabilityOf,
              }
            : undefined,
          corp
        )
      : undefined);
  const foundingRecipe =
    foundingStrategyId && candidateLane && !fragileStrategyId
      ? SECTOR_STRATEGIES[candidateLane]?.find((r) => r.id === foundingStrategyId)
      : undefined;
  const entryCandidateShortageScore = entryCandidate
    ? Math.max(
        sectorPeakShortageScore(
          entryCandidate.sectorType as CorporationType,
          entryCandidate.countryId,
          entryCandidatePriceRatioOf
        ),
        interventionTargetCommodity
          ? (entryCandidatePriceRatioOf(interventionTargetCommodity, entryCandidate.countryId) ?? 0)
          : 0,
        // The recipe it will build is what the market sees, not the standard mix.
        foundingRecipe
          ? recipePeakOutputRatio(
              foundingRecipe,
              entryCandidate.countryId,
              entryCandidatePriceRatioOf
            )
          : 0
      )
    : undefined;
  const expansionShortageScore = entryCandidateShortageScore ?? 1;
  // Require a confirmed physical shortage (unmet demand > 0), not just a high
  // nominal price ratio from cumulative inflation, so AI corps never pile into
  // glutted goods (e.g. -64% building_materials or -31% consumer_goods).
  const entryCandidatePhysicallyShort =
    entryCandidate != null
      ? isPhysicallyShort(placementSignals?.unmetDemandUnitsOf, () =>
          placementSignals!.unmetDemandUnitsOf!(entryCandidate, { aggregate: "max" })
        )
      : false;
  const criticalShortage =
    expansionShortageScore >= ESSENTIAL_SHORTAGE_SCORE && entryCandidatePhysicallyShort;
  // A measured critical shortage is demand evidence in its own right. Let it
  // bypass the backward-looking profit and margin screen, but none of the
  // entry rails below: cohort, logistics, cash, build sizing and queue pacing
  // remain authoritative. This is deliberately limited to the same threshold
  // used by the exceptional-shortage credit path.
  //
  // Uniform rule across all sectors: any measured critical shortage relaxes the
  // strategy expansion lever and uses the widened cohort slot (no sector allowlist).
  const criticalShortageOverride =
    criticalShortage && entryCandidate != null && input.policyAllowsFounding !== false;
  const allowExpansion = input.allowExpansion || criticalShortageOverride;
  const expansion =
    allowExpansion &&
    ((input.profitable && input.marginPct >= input.marginFloorPct) || criticalShortage) &&
    !(input.retailExpansionPaused && entryCandidate?.sectorType === "retail")
      ? entryCandidate
      : null;
  const hasLogisticsCapacity = input.sectorCount < input.logisticsSupportedSectors;
  const marketEntryEligible =
    input.ordinaryEntryEligible !== false ||
    (criticalShortageOverride && input.criticalLogisticsEntryEligible === true);
  const shortageEntryEligible =
    input.shortageEntryEligible === true ||
    (criticalShortageOverride && input.criticalLogisticsShortageEligible === true);
  const exceptionalShortageEntry =
    expansion !== null &&
    criticalShortage &&
    shortageEntryEligible &&
    marketEntryEligible &&
    hasLogisticsCapacity;
  // Demand audit step 5: never found an ordinary plant into a glutted
  // market — the growth governor is trying to shrink out of ≤0.85, so
  // building there manufactures the loser the corp would then have to shed.
  // Peak score (not mean): a mixed plant with one healthy leg still founds.
  // Score 0 means no leg was priced (early-world thin markets): fail open.
  const ordinaryEntryTargetGlutted =
    expansionShortageScore > 0 && expansionShortageScore <= ORDINARY_ENTRY_MIN_SHORTAGE;
  const ordinaryEntry =
    expansion !== null &&
    hasLogisticsCapacity &&
    marketEntryEligible &&
    !ordinaryEntryTargetGlutted &&
    (input.plantsEnabled || input.surplusCash > input.minCash);
  // Funnel inputs mirror the founding-gate order in
  // capacityDecisionTelemetry: retail pause and glut are evaluated on the
  // candidate (not the null expansion), so the diagnostic names the gate that
  // actually bound instead of falling through to the cash floor.
  let diagnostic = buildNppMarketEntryDiagnostic({
    corporation: corp,
    sectorCount: input.sectorCount,
    logisticsSupportedSectors: input.logisticsSupportedSectors,
    profitable: input.profitable,
    marginPct: input.marginPct,
    marginFloorPct: input.marginFloorPct,
    cohortEligible: marketEntryEligible,
    strategyAllowsExpansion: allowExpansion,
    criticalShortage,
    hasLogisticsCapacity,
    target: entryCandidate,
    shortageScore: entryCandidateShortageScore,
    frontierStates,
    retailBlocked: input.retailExpansionPaused === true && entryCandidate?.sectorType === "retail",
    targetGlutted: ordinaryEntryTargetGlutted && !exceptionalShortageEntry,
    entryCapReached: input.entryCapReached,
    candidateExclusions,
  });
  if (interventionTargetCommodity) {
    diagnostic = { ...diagnostic, interventionTargetCommodity };
  }
  return {
    entryCandidate,
    expansion,
    hasLogisticsCapacity,
    marketEntryEligible,
    criticalShortage,
    allowExpansion,
    exceptionalShortageEntry,
    ordinaryEntryTargetGlutted,
    ordinaryEntry,
    foundingStrategyId,
    diagnostic,
  };
}
