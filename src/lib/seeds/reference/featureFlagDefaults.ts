import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { GameState } from "@/lib/db/types/gameState";

/**
 * Fresh-world feature flag policy.
 *
 * Every fresh world (bootstrap or reset) starts with every gameplay flag ON at
 * the top of its rollout ladder, except entries in FRESH_WORLD_FLAG_EXCLUSIONS
 * (NPP autonomy starts at v6, the live world's level). FeatureFlagDefaults.test.ts reads GameState and
 * GameConfig and fails when a flag is in neither preset nor the non-gameplay
 * lists, so new flags cannot ship silently.
 *
 * Applied by initializeGameState, resetGameWorld, and the reference gameConfig
 * seed. Running worlds are never flipped: seed top-ups use $setOnInsert only and
 * the reference-gate startup migration leaves post-first-day worlds alone.
 */

/** Gameplay flags held below their maximum on fresh worlds, and why. */
export const FRESH_WORLD_FLAG_EXCLUSIONS = {
  usDualCandidacyEnabled: {
    value: false,
    reason: "Requires an explicit activation after older turn workers drain.",
  },
  electricityNetworkMode: {
    value: "shadow",
    reason:
      "Grid comparisons start without changing settlement; enforcement requires an explicit administrator choice.",
  },
  nppAutonomyLevel: {
    value: "v6",
    reason:
      "Fresh worlds seed NPP engine 6 (v6), the same level the live world runs. It is held as a named policy because it is a level, not an on/off flag.",
  },
} as const;

export const DEFAULT_GAME_STATE_FLAGS = {
  usDualCandidacyEnabled: FRESH_WORLD_FLAG_EXCLUSIONS.usDualCandidacyEnabled.value,
  forexEnabled: true,
  playerRandomEventsEnabled: true,
  autoDisastersEnabled: true,
  sectorTechTreesEnabled: true,
  nppAutonomyLevel: FRESH_WORLD_FLAG_EXCLUSIONS.nppAutonomyLevel.value,
  // Kept in sync with nppAutonomyLevel for legacy readers.
  nppAutonomyEnabled: true,
  // NPP death and retirement, independent of the autonomy level.
  nppTurnoverEnabled: true,
  // NPP parties splinter, found and fold; bounds the seat-share ratchet.
  nppPartyRenewalEnabled: true,
  nppForeignPolicyMode: "active",
  nppForeignPolicyStage: "war",
  // The reset-era systems are staged independently. These are version
  // selectors.
  metricsSystemVersion: "v1",
  legislationSystemVersion: "v1",
  cabinetSystemVersion: "v1",
  eraSystemEnabled: true,
  livingConflictsEnabled: true,
  coldWarEnabled: true,
  nppEntryViabilityMode: "enforce",
  frontierEntryExperimentEnabled: true,
  nppCorpStrategyEnabled: true,
  // Macro demand reads state GDP in anchor terms. Fresh worlds only: existing
  // worlds lack the field and keep the raw stored reading.
  stateGdpAnchoredDemand: true,
  // National tax suite (excise, carbon, windfall, digital, stamp duty, bank levy,
  // estate, wealth, and tiered capital gains) enabled independently of appropriations.
  universalTaxesEnabled: true,
} as const satisfies Partial<GameState>;

export type DefaultGameStateFlagKey = keyof typeof DEFAULT_GAME_STATE_FLAGS;

/** Gameplay gates and rollout modes on `gameConfig` for every fresh world. */
export const FRESH_WORLD_GAME_CONFIG_FLAGS = {
  electricityNetworkMode: FRESH_WORLD_FLAG_EXCLUSIONS.electricityNetworkMode.value,
  nppEconomyEnabled: true,
  nppCorpsAttackable: true,
  nppFundRedemptionEnabled: true,
  nppMarketCoverageEnabled: true,
  nppFragileMarketSupplyEnabled: true,
  lineOfCreditEnabled: true,
  moneySupplyEnabled: true,
  // US FOMC committee meetings. Off hands direct rate setting to the Federal Chair.
  fomcEnabled: true,
  // Opt-in Inflation & Hyperinflation V2 regime: starts off (Legacy V1) until explicitly toggled by an admin.
  inflationRegimeV2Enabled: false,
  // Opt-in adaptive consumer expectations & stronger macro price-instability penalties.
  consumerInflationExpectationsEnabled: false,
  indexFundBondLiquidityEnabled: true,
  equityLiquidityFacilityEnabled: true,
  marketSystemMode: "plants",
  canonicalFreightBillingEnabled: true,
  interstateMoneyWiringEnabled: true,
  shortageResponsiveSourcingEnabled: true,
  commodityScarcityDriftEnabled: true,
  stockCoverCapEnabled: true,
  extractionOutputScaleEnabled: true,
  qualityPremiumPricingEnabled: true,
  sectorQualityEnabled: true,
  brandLoyaltyEnabled: true,
  brandLoyaltySliceEnabled: true,
  supplyAgreementsEnabled: true,
  groupSupplyCoordinationEnabled: false,
  explicitPlantCostsEnabled: true,
  householdConsumptionEnabled: true,
  productLinesV2Enabled: true,
  // Opt-in Retail V2 (stock-holding stores, format freight, scope surcharge, routed wholesale): starts off until toggled by an admin.
  retailV2Enabled: false,
  // Safeguard capping household spending-support loss from paid private pensions at the pension received.
  pensionSupportGuardEnabled: true,
  mediaProductSlatesEnabled: true,
  mediaEditorialEnabled: true,
  mediaOperatingModelsEnabled: true,
  mediaRegulationEnabled: true,
  politicalMediaMarketEnabled: true,
  privateBankingEnabled: true,
  bankPropTradingEnabled: true,
  bankContagionEnabled: true,
  bankConstructionFinanceEnabled: true,
  treasuryCashLedgerEnabled: true,
  sovereignIssuanceConsolidationEnabled: true,
  sovereignRolloverConsolidationEnabled: true,
  sovereignEarlyCallEnabled: true,
  sovereignCouponGroupedAccrualEnabled: true,
  domesticSovereignBondCoverageEnabled: true,
  prospectingEnabled: true,
  contractIssuanceEnabled: true,
  campaignEraPriceLevelEnabled: true,
  regionalConditionsOverviewEnabled: true,
  firstJoinerBecomesPartyChair: false,
  // Import tariffs in the funded producer market. Fresh worlds only: a running
  // world switches it on as a deliberate staged change.
  producerTariffStage: 1,
  // Minimum plant share for public buying and household transfers. Fresh worlds
  // only: a running world switches it on as a deliberate staged change.
  producerDemandFloorStage: 1,
  // Fit, policy and event legs, the monopoly charge and the dominance cost on
  // funded sectors. Absent means on, so a running world already has them.
  fundedRevenueEffects: true,
  fundedMonopolyCharge: true,
  fundedDominanceCost: true,
  // Growth signal measured as value added. A running world keeps gross output
  // so a basis switch cannot show up as a recession.
  outputBasis: "value_added",
  // Operational switches for systems that change a running world. A running
  // world has them absent (off) until an operator turns them on.
  crisisV2StagesEnabled: true,
  campaignLiveGdpBasisEnabled: true,
  cyberOperationsEnabled: true,
  bondPoolDepositAllocationEnabled: true,
  // The defence requirements board: the ministry posts production from arsenal shortfalls.
  // Absent reads as on, so a world seeded before this key existed still gets a board; an
  // operator silences it with an explicit 0.
  defenceBoardStage: 1,
  // Affinity-derived district pressure for Wave 1 legislative votes. Absent reads
  // as on (`!== false`), so both live and world turn on together; an operator
  // silences derived pressure immediately with an explicit false.
  districtPressureEnabled: true,
  // Enacted national and state minimum wage laws enforce real plant wage floors.
  minimumWageLawStage: 1,
} as const satisfies Partial<GameConfig>;

export type FreshWorldGameConfigFlagKey = keyof typeof FRESH_WORLD_GAME_CONFIG_FLAGS;

/** gameState fields shaped like flags that this policy deliberately does not set. */
export const NON_GAMEPLAY_GAME_STATE_FIELDS: Readonly<Record<string, string>> = {
  isActive: "runtime state: the turn cron runs only after an admin starts the world",
  isProcessing: "runtime state: turn lock",
  startingPartiesMode: "reset option chosen per reset, not a feature",
  regionMode: "reset option selecting full vs RP macro-region layout, not a feature toggle",
  wikiDisabled: "ops access gate for the wiki",
  corporationActionsPaused: "ops kill switch for corporate actions",
  playerTransfersPaused: "ops kill switch for player transfers",
  defenceProcurementPaused: "ops kill switch for defence procurement",
  autoCrisisPaused: "ops pause switch; the crisis system itself is on",
  freePartyMovesOpen: "launch window state opened and closed by an admin",
  fastMode: "turn cadence, not a feature",
  eurozoneEnabled: "era-derived: seedForex sets it per preset (no euro before 1999)",
  appropriationsEnabled:
    "staged rollout switch: absent means off on fresh and live worlds until an admin enables it in Feature Gates",
  annualAppropriationsEnforcementEnabled:
    "staged rollout switch: absent means preview mode without spending cuts until an admin enables enforcement in Feature Gates",
  partyPurgeEnabled:
    "staged rollout switch: absent falls back to PARTY_PURGE_ENABLED (false) until an admin enables Chair instant purge in Feature Gates",
};

/** gameConfig fields shaped like flags that this policy deliberately does not set. */
export const NON_GAMEPLAY_GAME_CONFIG_FIELDS: Readonly<Record<string, string>> = {
  maintenanceMode: "ops maintenance switch",
  legacyTechMode:
    "era baseline tech switch: absent means off, which fresh worlds want; an operator sets baseline on a late-start world and a reset clears it",
  producerMarketShadowEnabled:
    "telemetry only: runs the unified producer market in memory beside the live engine; changes no gameplay",
  producerTransitionPackageEnabled:
    "cutover switch: absent means the transition package runs as today; the economy-only reset writes it off because a rebuilt economy has nothing to land softly",
  pollBannerEnabled: "ops announcement banner",
  sandboxTesterAccessEnabled: "ops access gate for sandbox tester grants (no supporter perks)",
  publicReviewMode: "ops access gate for anonymous page reads",
  publicViewingMode: "ops access gate for anonymous API reads",
  testMode: "ops registration gate",
  secondProfileEnabled:
    "ops multi-profile gate; absent defaults off (1 character per account) and operator choice survives resets",
  adminRegistrationEnabled: "security: admin registration side channel",
  registrationEnabled: "ops kill switch for new registrations",
  governmentContractsEnabled: "ops kill switch for government contracts; absent defaults open",
  partyAdjacencyEnabled:
    "ops party geography gate; absent defaults enabled and operator choice survives resets",
  governmentConfidenceEnabled:
    "ops confidence-gauge freeze; absent defaults frozen and the operator choice survives world resets",
  discordLinkRequiredForCharacter:
    "ops character-creation gate; absent defaults off and an operator-enabled requirement survives world resets",
  ipCollisionCheckEnabled: "security tooling",
  ipDetectionEnabled: "security tooling (third-party IP lookups)",
  auditLog: "security forensics tooling",
  altScoringEnabled: "security forensics tooling",
  marketGuardEnabled: "automated safety kill switch; keeps its reference default (armed)",
  ledgerShadow: "internal reconciliation observer; keeps its reference default (on)",
  simSandbox: "sim harness only, never set on a hosted world",
  simTurnPhaseMode: "sim harness only, never set on a hosted world",
  bankConstructionAdmissionClosing: "runtime state: admission close latch",
  personalLocClosed:
    "Permanent closure recorded by the operator for this world. Seeding must preserve it during repayment and after retirement.",
  savingsAccountsMode:
    "storage migration (legacy fields to account rows) driven cohort by cohort from the banking rollout route, not a gameplay feature",
  commandEconomyEnabled:
    "era-derived: bootstrap sets it from the preset (on for 1953 and 1979 command regimes)",
  demographicsDemandEnabled:
    "superseded alternative to householdConsumptionEnabled; enabling both double-counts consumer demand",
  marketGovernorGlideMode:
    "operator transition control for one world's launch-governor glide, set with its start turn; fresh worlds have no glide",
  producerDemandScaleRampPaused:
    "ops soft-freeze kill switch for the opt-in M4 demand-scale ramp; absent defaults unpaused while producerDemandScaleRampStage defaults off",
  producerDemandScaleRampConserveM2:
    "funding-mode guard for the opt-in M4 demand-scale ramp; absent defaults true (conserved externalBroadMoney transfers, delta M2 = 0) when the ramp is enabled",
};

/**
 * Subset of DEFAULT_GAME_STATE_FLAGS that is missing (undefined) on `existing`.
 * Used by sim tooling that replays existing-world upgrades; a reset applies the
 * full preset instead. The NPP-autonomy pair is treated as one flag: if either
 * the level or the legacy boolean has been set, neither default is applied.
 */
export function missingGameStateFlagDefaults(
  existing: Partial<GameState> | null | undefined
): Partial<GameState> {
  const out: Record<string, unknown> = {};
  const nppTouched =
    existing?.nppAutonomyLevel !== undefined || existing?.nppAutonomyEnabled !== undefined;
  for (const [key, value] of Object.entries(DEFAULT_GAME_STATE_FLAGS)) {
    if (key === "nppAutonomyLevel" || key === "nppAutonomyEnabled") {
      if (!nppTouched) out[key] = value;
      continue;
    }
    if (existing?.[key as keyof GameState] === undefined) out[key] = value;
  }
  return out as Partial<GameState>;
}

/**
 * Split a gameConfig update into fields every seed run may write and the
 * fresh-world flag fields, which a non-reset top-up must only insert so it
 * never flips a running world.
 */
export function splitFreshWorldGameConfigFlags<T extends object>(
  config: T
): { settings: Record<string, unknown>; flags: Record<string, unknown> } {
  const settings: Record<string, unknown> = {};
  const flags: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config as Record<string, unknown>)) {
    if (key in FRESH_WORLD_GAME_CONFIG_FLAGS || key in NON_GAMEPLAY_GAME_CONFIG_FIELDS) {
      flags[key] = value;
    } else {
      settings[key] = value;
    }
  }
  return { settings, flags };
}
