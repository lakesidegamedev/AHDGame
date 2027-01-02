import type { ResolvedResetStartDate } from "@/lib/admin/resetStartDate";
import type { StartingPartiesMode } from "@/lib/admin/startingParties";
import { isAnnualAppropriationsDefaultPreset } from "@/lib/appropriations/runtimeScope";
import { PASS_THROUGH_PHASE_IN_TURNS } from "@/lib/corporations/rules/passThroughTax";
import type { GameIteration, GameState } from "@/lib/db/types/gameState";
import type { ResetSystem, ResetSystemVersion } from "@/lib/resetVersions/rules";
import type { RegionMode } from "@/lib/world/rp/rpModeManifest";
import { DEFAULT_GAME_STATE_FLAGS } from "@/lib/seeds/reference/featureFlagDefaults";
import { defaultEvilKeirConfig } from "@/lib/antagonist/rules/config";
import { orderIterations } from "@/lib/wiki/officeIteration";
import { STALE_PROGRESS_GAME_STATE_UNSET } from "./gameStateFields";

export interface FreshGameStateInputs {
  preset: string;
  startingParties: StartingPartiesMode;
  resetDate: ResolvedResetStartDate;
  now: Date;
  worldEpochId: string;
  resetWorldId: string;
  selectedVersions: Record<ResetSystem, ResetSystemVersion>;
  iteration?: GameIteration;
  iterationHistory?: GameIteration[];
  preIteration: boolean;
  foundingPrimaryHours?: number;
  foundingGeneralHours?: number;
  regionMode?: RegionMode;
}

export function planFreshGameState({
  preset,
  startingParties,
  resetDate,
  now,
  worldEpochId,
  resetWorldId,
  selectedVersions,
  iteration,
  iterationHistory,
  preIteration,
  foundingPrimaryHours,
  foundingGeneralHours,
  regionMode = "full",
}: FreshGameStateInputs) {
  const enforce2027Appropriations = isAnnualAppropriationsDefaultPreset(preset);
  const set = {
    worldEpochId,
    worldEpochStartedAt: now,
    economicCommandRevision: 0,
    tradePolicyFence: 0,
    billConfidenceFence: 0,
    candidacyAdmissionRevision: 0,
    annualBudgetRevision: 0,
    germanReferendumRevision: 0,
    resetWorldId,
    currentTurn: resetDate.currentTurn,
    hardwareInputReliefStartTurn: resetDate.currentTurn,
    stockHoldingTaxStartTurn: resetDate.currentTurn,
    // Apply the full tax on opening day by placing the phase-in before it.
    passThroughOwnerTaxStartTurn: resetDate.currentTurn - PASS_THROUGH_PHASE_IN_TURNS,
    nppCeoPayStartTurn: resetDate.currentTurn,
    // Builds founded before the first economy turn catch up from this watermark.
    buildDeliverySettledTurn: resetDate.currentTurn - 1,
    currentYear: resetDate.currentYear,
    resetStartDate: { year: resetDate.year, week: resetDate.week },
    startingYear: resetDate.startingYear,
    preset,
    isActive: false,
    lastTurnProcessed: now,
    nextScheduledTurn: null,
    pausedAt: null,
    pauseReason: null,
    pauseKind: null,
    corporationActionsPaused: false,
    playerTransfersPaused: false,
    updatedAt: now,
    ...DEFAULT_GAME_STATE_FLAGS,
    universalTaxesEnabled: true,
    evilKeirConfig: defaultEvilKeirConfig(),
    ...(enforce2027Appropriations
      ? {
          appropriationsEnabled: true,
          appropriationsStartTurn: resetDate.currentTurn,
          annualAppropriationsEnforcementEnabled: true,
        }
      : {}),
    startingPartiesMode: startingParties,
    regionMode: regionMode === "rp" ? "rp" : "full",
    metricsSystemVersion: selectedVersions.metrics,
    legislationSystemVersion: selectedVersions.legislation,
    cabinetSystemVersion: selectedVersions.cabinet,
    demographicsSystemVersion: selectedVersions.demographics,
    resetSystemSelections: selectedVersions,
    // The historical Cabinet v2 opening includes Education from 1980.
    manuallyEnabledSeats:
      selectedVersions.cabinet === "v2" && resetDate.year >= 1980 ? ["secretary_of_education"] : [],
    ...(iteration && {
      iteration,
      iterationHistory: orderIterations(iterationHistory ?? [], [iteration]),
    }),
    preIterationTurns: 0,
    ...(preIteration && {
      preIteration: {
        active: true,
        startedTurn: 1,
        ...(Number.isInteger(foundingPrimaryHours) && foundingPrimaryHours! > 0
          ? { primaryHours: foundingPrimaryHours }
          : {}),
        ...(Number.isInteger(foundingGeneralHours) && foundingGeneralHours! > 0
          ? { generalHours: foundingGeneralHours }
          : {}),
      },
    }),
  } satisfies Partial<GameState>;

  const unset: Record<string, ""> = {
    ...STALE_PROGRESS_GAME_STATE_UNSET,
    resetVersionSeeds: "",
    demographicFlowAttempt: "",
    producerOpening: "",
    economyReset: "",
    lastMarketTickAt: "",
    subhourTickAttempts: "",
    pacContributionLawsByCountry: "",
    // Which countries are full depends on who lives in the outgoing world.
    countryLimit: "",
  };
  if (enforce2027Appropriations) delete unset.appropriationsStartTurn;
  if (!preIteration) unset.preIteration = "";

  return { set, unset };
}
