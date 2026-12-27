import type { UpdateFilter } from "mongodb";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import { gameConfig } from "@/lib/seeds/reference/gameConfig";
import { playerInvestmentBankingSeedFlags } from "@/lib/banking/rules/charterAccess";
import { splitFreshWorldGameConfigFlags } from "@/lib/seeds/reference/featureFlagDefaults";

/**
 * Provenance stamps for `marketSystemMode`, cleared only when a reset re-adopts
 * the reference tier. They name the human who set the *previous* world's tier,
 * so leaving them on a world whose tier the seed just chose would attribute a
 * seed default to an operator who never made that call for this world.
 */
export const STALE_MARKET_MODE_STAMP_UNSET: Readonly<Record<string, "">> = Object.freeze({
  marketSystemModeUpdatedBy: "",
  marketSystemModeUpdatedAt: "",
  marketSystemModeUpdatedTurn: "",
});

/**
 * Per-world state the turn engine, admin routes and rollout scripts stamp onto
 * `gameConfig`, cleared on reset.
 *
 * `gameConfig` is never dropped on reset, so anything anchored to the outgoing
 * world's turn counter outlives it unless listed here. A fresh seed never
 * writes these keys, so absent is exactly the state a new world starts from.
 *
 * Same shape and rationale as `STALE_PROGRESS_GAME_STATE_UNSET` on `gameState`:
 * an explicit `$unset` list, not a blanket drop, so operational fields beside
 * them survive. Every turn-anchored GameConfig field is either listed here or
 * in TURN_ANCHORED_GAME_CONFIG_KEPT, enforced by
 * coreGameConfigUpdate.test.ts. The market-guard *configuration* knobs
 * (`marketGuardEnabled`, `marketGuardDropPct`, `marketGuardGraceTurns`) are
 * admin settings, not per-world state, and must NOT be listed here.
 */
export const STALE_PER_WORLD_GAME_CONFIG_UNSET: Readonly<Record<string, "">> = Object.freeze({
  // Funded producer market switch turn: a turn on the old world's counter. A
  // new world needs its own opening conversion before it can be set again.
  producerMarketLiveFromTurn: "",
  // Launch guard reference (src/lib/market/launchGuard.ts): a new market's
  // drawdown must not be measured against the dead world's valuation.
  marketGuardReferenceMcap: "",
  // Governor glide start: a turn on the old world's counter.
  marketGovernorGlideStartTurn: "",
  // Proportional glide mode and its frozen floor belong to the dead world's glide.
  marketGovernorGlideMode: "",
  marketGovernorGlideFloor: "",
  // No-buyer extraction phase-out start, stamped by the corporation turn.
  extractionNoBuyerPhaseOutStartTurn: "",
  // Revenue-follows-placement phase-in start (operator-set turn on the old world).
  placementRevenuePhaseStartTurn: "",
  // Operator-scheduled country recessions belong to the old world.
  countryRecessions: "",
  historicalDefaultCatchup: "",
  // State GDP anchor phase-in start (operator-set turn on the old world).
  stateGdpAnchorPhaseStartTurn: "",
  // Input-demand-follows-real-output phase-in start (operator-set turn on the old world).
  inputDemandRealPhaseStartTurn: "",
  // Trade-registers-in-full ramp start (operator-set turn on the old world).
  tradeConvergenceFullStartTurn: "",
  // Household spending power phase-in start, stamped by the corporation turn.
  // A new world restamps it on its first economy turn.
  householdSpendingPowerStartTurn: "",
  // Consumer economy phase-in start (operator-set turn on the old world).
  producerConsumerEconomyStartTurn: "",
  // Opt-in M4 demand-scale ramp state and temporary tuning overrides belong to
  // the outgoing economy (HoldTurns is kept as a duration knob).
  producerDemandScaleRampStage: "",
  producerDemandScaleRampPaused: "",
  producerDemandScaleRampMax: "",
  producerDemandScaleRampPlateaus: "",
  producerDemandScaleRampConserveM2: "",
  producerDemandScaleRampMaxRise: "",
  producerDemandScaleRampMaxLead: "",
  producerDemandScaleRampGlideShare: "",
  // Extraction rebalance phase-in start (operator-set turn on the old world).
  producerExtractionRebalanceStartTurn: "",
  // Live BOM capex pricing phase-in start (operator-set turn on the old world).
  capexLiveBomStartTurn: "",
  // Material-gated capex activation turn (operator-set turn on the old world).
  materialCapexStartTurn: "",
  // Permanent extraction capacity rebase completion stamp (belongs to the old world's stock).
  producerExtractionCapacityRebasedTurn: "",
  // Retired store changeover schedule; clear any value left from it.
  storeTransition: "",
  marketGuardReferenceFundamentalMcap: "",
  marketGuardReferenceTurn: "",
  marketGuardTrippedAt: "",
  // Era baseline tech mode belongs to the old world's late start. A new world
  // has no era baseline: absent means pre-start-decade tech gives no bonus.
  legacyTechMode: "",
  // Retail demand unwind window (src/lib/market/retailDemandTransition.ts).
  // Capacity expansion is refused until start + turns.
  retailDemandTransitionStartTurn: "",
  retailDemandTransitionTurns: "",
  // Shared nominal commodity index. advanceCommodityNominalIndex clamps the
  // last turn to the current one, so a stale index is never re-based.
  commodityNominalPriceIndex: "",
  commodityNominalPriceIndexTurn: "",
  // Activation record left by the retired economy market program rollout.
  economyMarketProgramActivatedAt: "",
  economyMarketProgramActivatedBy: "",
  economyMarketProgramActivatedTurn: "",
  economyMarketProgramActivatedCommit: "",
  economyMarketProgramCommit: "",
  // A ramp start past the new turn holds the freight effect at zero
  // (src/lib/logistics/settlement.ts).
  freightSettlementRampStartTurn: "",
  freightSettlementRampTurns: "",
  // Governance plans whose start and review turns belong to the old world. The
  // admin routes refuse to re-enable against a plan that starts in the future.
  shortageResponsiveSourcingIntervention: "",
  indexFundBondLiquidityIntervention: "",
  equityLiquidityFacilityIntervention: "",
  nppMarketCoverageIntervention: "",
  nppFragileMarketSupplyIntervention: "",
  // Construction finance admissions name loans the runtime sweep deleted; a
  // stale closing latch would block construction finance for the whole world.
  bankConstructionAdmissions: "",
  bankConstructionAdmissionClosing: "",
  bankConstructionAdmissionClosingToken: "",
});

/**
 * Turn-shaped GameConfig fields that a reset deliberately does NOT unset, and why.
 * Paired with STALE_PER_WORLD_GAME_CONFIG_UNSET so a new turn-anchored field
 * cannot ship without a decision.
 */
export const TURN_ANCHORED_GAME_CONFIG_KEPT: Readonly<Record<string, string>> = Object.freeze({
  baseActionsPerTurn: "economy setting, rewritten from the reference config by the core seed",
  marketGovernorRampTurns: "admin tuning knob (a duration, not an anchor)",
  marketGuardGraceTurns: "admin tuning knob (a duration, not an anchor)",
  marketGovernorGlideTurns: "admin tuning knob (a duration, not an anchor)",
  householdSpendingPowerRampTurns: "admin tuning knob (a duration, not an anchor)",
  producerDemandScaleRampHoldTurns: "admin tuning knob (a duration, not an anchor)",
  producerCreditRunTurns: "admin tuning knob (a duration, not an anchor)",
  producerCreditStuckTurns: "admin tuning knob (a duration, not an anchor)",
  capacityBuildReserveTurns:
    "admin tuning knob (turns of running bills kept as cash, not an anchor)",
  nppShortageGrowthFinanceMaxPaybackTurns: "admin tuning knob (a duration, not an anchor)",
  nppInsolvencyGraceTurns: "admin tuning knob (a duration, not an anchor)",
  nppShortageGrowthFinanceMaxExposureProfitTurns:
    "admin tuning knob (turns of profit as a loan limit, not an anchor)",
  centralBankPricingPhaseIn:
    "rewritten to {} from the reference config by the core seed; the engine restamps it on the first economy turn",
  marketSystemModeUpdatedTurn: "cleared by STALE_MARKET_MODE_STAMP_UNSET with the tier provenance",
  financialDisclosureDelayTurns:
    "legislative/admin configuration setting (a duration in turns, not a world turn anchor)",
  economyPauseUntilTurn:
    "scheduled economy-only pause window: the economy-only reset keeps the world clock and schedules it on the rebuilt economy, so the core config update must not clear it; a full world reset clears it explicitly in resetGameWorld, since the new world restarts its turn counter",
});

/**
 * Configuration writes shared by core reset and non-destructive seed top-ups.
 *
 * A reset is a fresh world, so it writes the full fresh-world flag preset. A
 * top-up writes flag and switch fields only on insertion: it must never flip a
 * gate on a running world, in either direction.
 */
export function coreGameConfigUpdate(reset: boolean, seedYear: number): UpdateFilter<GameConfig> {
  const { settings, flags } = splitFreshWorldGameConfigFlags(gameConfig);
  const investmentBanking = playerInvestmentBankingSeedFlags(seedYear);
  return reset
    ? {
        $set: { ...settings, ...flags, ...investmentBanking, seedYear },
        $unset: STALE_MARKET_MODE_STAMP_UNSET,
      }
    : {
        $set: { ...settings, seedYear },
        $setOnInsert: { ...flags, ...investmentBanking },
      };
}
