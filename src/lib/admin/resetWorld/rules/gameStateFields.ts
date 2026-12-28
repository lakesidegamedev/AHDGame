import { NON_GAMEPLAY_GAME_STATE_FIELDS } from "@/lib/seeds/reference/featureFlagDefaults";

const GAME_STATE_OPERATOR_FLAG_AUDIT_FIELDS = [
  "playerRandomEventsEnabledBy",
  "playerRandomEventsEnabledAt",
  "autoDisastersEnabledBy",
  "autoDisastersEnabledAt",
  "nppAutonomyEnabledBy",
  "nppAutonomyEnabledAt",
  "nppForeignPolicyModeBy",
  "nppForeignPolicyModeAt",
  "nppForeignPolicyStageBy",
  "nppForeignPolicyStageAt",
  "evilKeirConfigBy",
  "evilKeirConfigAt",
  "livingConflictsEnabledBy",
  "livingConflictsEnabledAt",
  "defenceProcurementPausedBy",
  "defenceProcurementPausedAt",
  "coldWarEnabledBy",
  "coldWarEnabledAt",
  "nppEntryViabilityModeBy",
  "nppEntryViabilityModeAt",
  "frontierEntryExperimentEnabledBy",
  "frontierEntryExperimentEnabledAt",
  "nppCorpStrategyEnabledBy",
  "nppCorpStrategyEnabledAt",
  "sectorTechTreesEnabledBy",
  "sectorTechTreesEnabledAt",
  "metricsSystemVersionBy",
  "metricsSystemVersionAt",
  "legislationSystemVersionBy",
  "legislationSystemVersionAt",
  "cabinetSystemVersionBy",
  "cabinetSystemVersionAt",
  "demographicsSystemVersionBy",
  "demographicsSystemVersionAt",
  "eraSystemEnabledBy",
  "eraSystemEnabledAt",
  "appropriationsEnabledBy",
  "appropriationsEnabledAt",
  "universalTaxesEnabledBy",
  "universalTaxesEnabledAt",
  "annualAppropriationsEnforcementEnabledBy",
  "annualAppropriationsEnforcementEnabledAt",
  "partyPurgeEnabledBy",
  "partyPurgeEnabledAt",
] as const;

/** Retention reasons for fields on the persistent GameState singleton. */
export const GAME_STATE_RESET_PRESERVED_FIELD_REASONS: Readonly<Record<string, string>> =
  Object.freeze({
    ...NON_GAMEPLAY_GAME_STATE_FIELDS,
    _id: "Singleton identity for the current gameState document.",
    createdAt: "Creation timestamp for the persistent gameState singleton.",
    mediaRegulationSnapshot:
      "Admin market configuration snapshot; the market config route owns refreshes.",
    singleplayerConfig: "Launcher-owned singleplayer setup and user preferences.",
    iteration: "Retained only when a reset caller does not supply a replacement iteration.",
    iterationHistory: "Durable archive of every iteration known to the generated office pages.",
    crisisSpawnChanceMultiplier:
      "Explicit worldsim tuning written by the isolated simulation harness.",
    resetSystemSelectionsAudit: "Audit provenance for the operator's next-reset selections.",
    isProcessing:
      "Turn-runner lock owned by processTurn and its shutdown recovery; teardown does not release it.",
    processingKind:
      "Runtime lock kind owned by the turn runner or stock-holding migration; interrupted stock maintenance stays blocked until its operator retries successfully.",
    processingStartedAt:
      "Turn-runner lock timestamp owned by processTurn and its shutdown recovery.",
    processingTargetTurn: "Turn-runner lock target owned by processTurn and its shutdown recovery.",
    processingHeartbeatAt:
      "Turn-runner lease heartbeat owned by processTurn and its shutdown recovery.",
    processingAbandonedAt:
      "Evidence for an interrupted partially committed turn; shutdown recovery owns it.",
    lastTurnRetry:
      "Diagnostic record of the last automatic turn retry, owned by the turn runner; kept across a reset so it stays readable.",
    processingHoldReason:
      "Turn hold awaiting a person after a mid-turn process death; owned by the turn runner.",
    processingHeldPhases:
      "The interrupted steps a turn hold is waiting on; owned by the turn runner.",
    processingHeldAt: "When a turn hold was placed; owned by the turn runner.",
    resetAdmissionId:
      "Owned reset reservation, released by the reset orchestrator after teardown and bootstrap.",
    processingHolderId:
      "Identity of the process holding the turn lock; owned by processTurn and its recovery.",
    lastTurnFailure:
      "Diagnostic record of the last failed turn, owned by the turn runner; kept across a reset so the failure stays readable.",
    processingPhase:
      "Turn-runner recovery evidence owned by processTurn and its shutdown recovery.",
    processingPhaseStatuses:
      "Turn-runner recovery evidence owned by processTurn and its shutdown recovery.",
    processingPhaseResults:
      "Turn-runner recovery evidence owned by processTurn and its shutdown recovery.",
    processingEngine:
      "Turn-engine selection for the in-flight turn, owned by processTurn; an idle world has none. Reset teardown does not rewrite it, and the next turn stamps it before any phase runs.",
    processingEngineVersion:
      "Turn-engine behaviour version for the in-flight turn, stamped with processingEngine; cleared when the turn commits or is released.",
    ...Object.fromEntries(
      GAME_STATE_OPERATOR_FLAG_AUDIT_FIELDS.map((field) => [
        field,
        "Most recent explicit operator for this flag; reset defaults do not impersonate a toggle.",
      ])
    ),
  });

/** Clear cadence guards and derived progress so each phase can start on the new timeline. */
export const STALE_PROGRESS_GAME_STATE_UNSET: Readonly<Record<string, "">> = Object.freeze({
  lastCensusYear: "",
  singleplayerTurnMetrics: "",
  coldWarEndedTurn: "",
  nationalAddressWebhookAt: "",
  lastResumedAt: "",
  votingAgeEligibleByCountry: "",
  votingAgeEligible: "",
  registrationAccessBiasByCountry: "",
  registrationAccessBias: "",
  lastStatehoodYear: "",
  lastMilitaryBranchYearProcessed: "",
  lastCensus: "",
  lastExtractionAutoStrategyTurn: "",
  lastBundestagReconciledCycle: "",
  lastCabinetYearProcessed: "",
  huAssemblyReformedAtYear: "",
  currentEraId: "",
  lastEraCrossedYear: "",
  lastMetricActivationYear: "",
  eraGdpPerCapitaBaseline: "",
  incomeBandIndexByCountry: "",
  incomeStartVintages: "",
  presidentialTenureByCountry: "",
  ukCommonsSpeaker: "",
  usPresidentialAmendment: "",
  europeanIntegration: "",
  europeanLadder: "",
  eurozoneEnabled: "",
  euroAdoptedCountries: "",
  euroAdoptionAuthorizations: "",
  euroMonetaryUnion: "",
  appropriationsStartTurn: "",
});
