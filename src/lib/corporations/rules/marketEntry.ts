import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
/**
 * Market entry: can a corporation found its first plant in a (state, lane)
 * market right now, and what does it cost?
 *
 * Pure rules. The founding command (`expandSector`) is the authority that
 * enforces these, and the expansion picker (`expand-suggestions`) shows the
 * same verdict per market, so the screen cannot offer a market the command
 * refuses or hide one it accepts. Both shells load the facts and call here.
 *
 * Room to build (unmet demand) is deliberately NOT an entry rule. The command
 * accepts a first plant into a market with no unmet demand; the plant then
 * competes with current producers for sales. The screen shows that figure as
 * advice next to the verdict, never as a gate.
 */
import {
  CAPACITY_BUILD_TURNS,
  computeBuildCost,
  techBuildTurns,
} from "@/lib/constants/capacityEconomy";
import type { CommodityType } from "@/lib/constants/commoditiesCore";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import { foundingStarterUnits, sectorEntryFeeAnchor } from "@/lib/corporations/foundingPlant";
import {
  materialBuildOrderFromCost,
  type MaterialBuildOrderInit,
} from "@/lib/corporations/rules/materialCapex";

/** Why a market cannot be entered right now, in the order the command checks. */
export type MarketEntryBlockReason =
  | "actions_paused"
  | "player_control_required"
  | "background_country"
  | "command_economy"
  | "foreign_restricted"
  | "already_operating"
  | "retail_paused"
  | "insufficient_capital";

export interface MarketEntryFacts {
  /** World-level corporation-actions pause message, null when actions run. */
  actionsPausedMessage: string | null;
  /** The corporation is run by its non-player management (ceoType "npp"). */
  nppControlled: boolean;
  /** The host country runs as a background economy (no private sector construction). */
  isBackgroundCountry?: boolean;
  /** The host country runs production through the state. */
  commandEconomy: boolean;
  /** The host restricts this company or a controlling parent in this industry. */
  foreignRestricted?: boolean;
  /** The corporation already has a sector in this (state, lane) market. */
  alreadyOperating: boolean;
  /** Turns left on the Retail pause; null when not paused (or not Retail). */
  retailPauseTurnsRemaining: number | null;
  /** Corporation cash, in the anchor currency. */
  liquidCapitalAnchor: number;
  /**
   * All-in founding charge (entry fee + first plant + any FX spread) in the
   * anchor currency. Null skips the capital check, for callers that check the
   * cheaper gates before pricing the build.
   */
  entryCostAnchor: number | null;
}

export type MarketEntryVerdict =
  | { canEnter: true; reason: null; message: null }
  | { canEnter: false; reason: MarketEntryBlockReason; message: string };

const OPEN: MarketEntryVerdict = { canEnter: true, reason: null, message: null };

function blocked(reason: MarketEntryBlockReason, message: string): MarketEntryVerdict {
  return { canEnter: false, reason, message };
}

/** Player-facing explanation for a refusal. */
export function marketEntryMessage(
  reason: MarketEntryBlockReason,
  facts: Pick<MarketEntryFacts, "actionsPausedMessage" | "retailPauseTurnsRemaining"> = {
    actionsPausedMessage: null,
    retailPauseTurnsRemaining: null,
  }
): string {
  switch (reason) {
    case "actions_paused":
      return facts.actionsPausedMessage ?? "Corporation actions are currently paused.";
    case "player_control_required":
      return "Resume player control of this corporation in its settings, then try again.";
    case "background_country":
      return "This country runs as a background economy; private sector construction is unavailable here.";
    case "command_economy":
      return "This market is state-controlled under a command economy and is closed to private companies. Pick a state with a market economy.";
    case "foreign_restricted":
      return "This country restricts your company from starting operations in this industry.";
    case "already_operating":
      return "You already operate in this state. Open that sector and order more capacity there.";
    case "retail_paused":
      return `New Retail sectors are paused while consumer demand is rebalanced (${facts.retailPauseTurnsRemaining ?? 0} turns remaining).`;
    case "insufficient_capital":
      return "You do not have enough cash for the entry fee and first plant. Add capital or pick a cheaper sector.";
  }
}

/**
 * First refusal that applies, or open. Checked in the command's order so the
 * screen names the same reason the command would return.
 */
export function evaluateMarketEntry(facts: MarketEntryFacts): MarketEntryVerdict {
  const order: [boolean, MarketEntryBlockReason][] = [
    [facts.actionsPausedMessage != null, "actions_paused"],
    [facts.nppControlled, "player_control_required"],
    [facts.isBackgroundCountry === true, "background_country"],
    [facts.commandEconomy, "command_economy"],
    [facts.foreignRestricted === true, "foreign_restricted"],
    [facts.alreadyOperating, "already_operating"],
    [facts.retailPauseTurnsRemaining != null, "retail_paused"],
    [
      facts.entryCostAnchor != null &&
        !(
          Number.isFinite(facts.liquidCapitalAnchor) &&
          facts.liquidCapitalAnchor >= facts.entryCostAnchor
        ),
      "insufficient_capital",
    ],
  ];
  for (const [applies, reason] of order) {
    if (applies) return blocked(reason, marketEntryMessage(reason, facts));
  }
  return OPEN;
}

/** Inputs to {@link quoteFoundingEntry}. Tech effects are lane-scoped by the caller. */
export interface FoundingQuoteInputs {
  sectorType: OperatingSectorType;
  /** The first plant uses this strategy; null or omitted selects the sector default. */
  strategyId?: string | null;
  preset: string | undefined;
  currentYear: number;
  eraUnitScale: number;
  /** Tech-tree entry-fee discount, a fraction in [0, 1]. */
  techExpansionDiscount: number;
  /** Tech-tree build-price multiplier (1 = no tech). Also shortens the build. */
  techGrowthCostMultiplier: number;
  /** Tech-tree dominance shield after strength upkeep. */
  techDominanceShield: number;
  /** The corporation's share of this industry in the host country. */
  nationalMarketSharePercent: number;
  /** Host country prime rate (%). */
  primeRate: number;
  /** CEO Business Acumen. */
  acumen: number;
  /** Host state's cost-of-living index, null when unknown. */
  hostCostOfLivingIndex: number | null;
  /** Host-market live-to-base BOM price index for this sector (defaults to 1). */
  liveBomPriceIndex?: number;
  /** Active share in `[0, 1]` of the 24-turn live BOM pricing ramp (defaults to 0). */
  liveBomShare?: number;
  /** Phase 2 material-gated capex active: starter build escrows live BOM + 15% buffer. */
  materialCapexEnabled?: boolean;
  /** Host-market live BOM commodity prices (used when `materialCapexEnabled` is true). */
  livePrices?: Readonly<Partial<Record<CommodityType, number>>> | null;
  /** Combined federal x state capexBuildCostMult law lever (defaults to 1). */
  lawCapexBuildCostMult?: number;
}

export interface FoundingQuote {
  /** Land, permits and licences. */
  entryFeeAnchor: number;
  /** Capacity the first plant delivers, output units per day. */
  starterUnits: number;
  /** Discounted price of the first plant. */
  starterBuildAnchor: number;
  /** Physical material spend slice of `starterBuildAnchor` (excludes non-material tolls). */
  starterMaterialBudgetAnchor: number;
  /** Turns until the first plant comes online. */
  buildTurns: number;
  /** Entry fee plus first plant, before any cross-currency spread. */
  baseCostAnchor: number;
  /** Material-gated order initialization when `materialCapexEnabled` is active. */
  materialInit?: MaterialBuildOrderInit | null;
}

/**
 * What founding costs: an era-scaled entry fee plus one discounted facility.
 * The selected strategy sets both facility size and build price; an omitted
 * strategy uses the sector default. The command and picker use the same quote.
 */
export function quoteFoundingEntry(inputs: FoundingQuoteInputs): FoundingQuote {
  const { sectorType } = inputs;
  const lawCapexMult =
    typeof inputs.lawCapexBuildCostMult === "number" &&
    Number.isFinite(inputs.lawCapexBuildCostMult) &&
    inputs.lawCapexBuildCostMult > 0
      ? Math.max(0.8, Math.min(1.22, inputs.lawCapexBuildCostMult))
      : 1;
  const entryFeeAnchor =
    sectorEntryFeeAnchor(inputs.preset, inputs.techExpansionDiscount) * lawCapexMult;
  const starterUnits = inputs.strategyId
    ? plantSizeForSector({ sectorType, strategyId: inputs.strategyId })
    : foundingStarterUnits(sectorType);
  const starterBuildBreakdown = computeBuildCost({
    sectorType,
    units: starterUnits,
    strategyId: inputs.strategyId ?? null,
    year: inputs.currentYear,
    preset: inputs.preset,
    eraUnitScale: inputs.eraUnitScale,
    // No local sector yet, but national dominance follows the incumbent in.
    marketSharePercent: 0,
    nationalMarketSharePercent: inputs.nationalMarketSharePercent,
    primeRate: inputs.primeRate,
    acumen: inputs.acumen,
    hostCostOfLivingIndex: inputs.hostCostOfLivingIndex,
    techGrowthCostMultiplier: inputs.techGrowthCostMultiplier,
    techDominanceShield: inputs.techDominanceShield,
    founding: true,
    liveBomPriceIndex: inputs.liveBomPriceIndex,
    liveBomShare: inputs.liveBomShare,
    lawCapexBuildCostMult: lawCapexMult,
  });
  const buildTurns = techBuildTurns(
    CAPACITY_BUILD_TURNS(sectorType, true),
    inputs.techGrowthCostMultiplier
  );
  const materialInit =
    inputs.materialCapexEnabled === true
      ? materialBuildOrderFromCost({
          sectorType,
          unitsOrdered: starterUnits,
          plantUnits: starterUnits,
          buildTurns,
          cost: starterBuildBreakdown,
          livePrices: inputs.livePrices,
          eraUnitScale: inputs.eraUnitScale,
        })
      : null;
  const starterBuildAnchor = materialInit
    ? materialInit.costPaidAnchor
    : starterBuildBreakdown.totalAnchor;
  const starterMaterialBudgetAnchor = materialInit
    ? materialInit.materialBudgetAnchor
    : starterBuildBreakdown.materialCostAnchor;
  return {
    entryFeeAnchor,
    starterUnits,
    starterBuildAnchor,
    starterMaterialBudgetAnchor,
    buildTurns,
    baseCostAnchor: entryFeeAnchor + starterBuildAnchor,
    ...(materialInit ? { materialInit } : {}),
  };
}
