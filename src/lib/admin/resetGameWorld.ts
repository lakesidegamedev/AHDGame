import { MongoServerError, type Db } from "mongodb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { seedHistoricalOfficials } from "@/lib/npp/seedHistorical";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { resetSelectionPreflight, resetSystemSelectionsFrom } from "@/lib/resetVersions/rules";
import { assertKnownSeedPreset } from "@/lib/seeds/presetSelector";
import { withWorldResetAdmission } from "./resetAdmission";
import { applyPreservedFieldContracts } from "./resetContract/applyPreservedFieldContracts";
import { purgeOldCatalogueOverrides } from "./resetContract/purgeOldCatalogueOverrides";
import { isPresetAnchorDate, resolveResetStartDate } from "./resetStartDate";
import { archiveOutgoingWorld } from "./resetWorld/archiveOutgoingWorld";
import {
  clearCountedRuntimeCollections,
  clearReferenceCollections,
  resetWorldCounters,
  RUNTIME_WIPE_SPECIAL_CASES,
} from "./resetWorld/cleanupCollections";
import { resetGameConfig, resetGameState } from "./resetWorld/resetGameState";
import type { ResetGameWorldOptions, ResetGameWorldResult } from "./resetWorld/types";
import { getRuntimeCollectionNames } from "./seed/seedManifest";
import { resolveStartingPartiesMode } from "./startingParties";

export { PRESERVED_ACTIVITY_LOG_TYPES } from "./resetContract/rules/preservedFields";
export { RUNTIME_WIPE_SPECIAL_CASES };
export {
  GAME_STATE_RESET_PRESERVED_FIELD_REASONS,
  STALE_PROGRESS_GAME_STATE_UNSET,
} from "./resetWorld/rules/gameStateFields";
export type { ResetGameWorldResult } from "./resetWorld/types";

export async function resetGameWorld(
  db: Db,
  options: ResetGameWorldOptions
): Promise<ResetGameWorldResult> {
  assertKnownSeedPreset(options.preset);
  return withWorldResetAdmission(db, () => resetGameWorldInScope(db, options), options.admission);
}

async function resetGameWorldInScope(
  db: Db,
  options: ResetGameWorldOptions
): Promise<ResetGameWorldResult> {
  assertKnownSeedPreset(options.preset);
  const preset = options.preset;
  const startingParties = resolveStartingPartiesMode(preset, options.startingParties);
  const regionMode = options.regionMode === "rp" ? "rp" : "full";
  const seedHistorical = startingParties !== "none" && options.seedHistorical !== false;
  const preIteration = options.preIteration === true;
  const now = new Date();
  const selectedState =
    options.versionSelectionSnapshot !== undefined
      ? options.versionSelectionSnapshot
      : await gameStateCollection(db).findOne(
          { _id: "current" },
          {
            projection: {
              preset: 1,
              metricsSystemVersion: 1,
              legislationSystemVersion: 1,
              cabinetSystemVersion: 1,
              demographicsSystemVersion: 1,
              resetSystemSelections: 1,
            },
          }
        );
  const selectedVersions = resetSystemSelectionsFrom(selectedState);
  const preflight = resetSelectionPreflight(
    selectedState,
    preset,
    isPresetAnchorDate(preset, options.startDate),
    RESET_V2_READY
  );
  if (!preflight.allowed) throw new Error(preflight.reason);

  const sink = options.log;
  const log = sink ? (msg: string) => sink(`[reset] ${msg}`) : () => {};

  const { outgoing, profileCounts } = await archiveOutgoingWorld(
    db,
    { deleteProfiles: options.deleteProfiles, preset, now },
    log
  );

  const deleted = await clearCountedRuntimeCollections(db);

  const sweepCollections = getRuntimeCollectionNames().filter(
    (name) => !RUNTIME_WIPE_SPECIAL_CASES.has(name)
  );
  // Drop append-only collections without scanning their rows. Bootstrap restores indexes.
  const wipeResults = await Promise.allSettled(
    sweepCollections.map(async (name) => {
      try {
        await db.collection(name).drop();
      } catch (error) {
        if (error instanceof MongoServerError && error.code === 26) return;
        throw error;
      }
    })
  );
  const failedWipes: Array<{ collection: string; error: unknown }> = [];
  for (const [index, result] of wipeResults.entries()) {
    if (result.status === "rejected") {
      failedWipes.push({ collection: sweepCollections[index], error: result.reason });
    }
  }
  if (failedWipes.length > 0) {
    throw new AggregateError(
      failedWipes.map((failure) => failure.error),
      `Required reset cleanup failed for: ${failedWipes.map((failure) => failure.collection).join(", ")}`
    );
  }

  const configBefore = await resetGameConfig(db);
  log(
    `Wiped ${sweepCollections.length} runtime collections ` +
      `(${deleted.officialsDeleted} officials, ${deleted.electionsDeleted} elections, ` +
      `${deleted.nppsDeleted} NPPs, ${deleted.billsDeleted} bills counted separately)`
  );

  // Clear old-world fields once all characters are gone.
  const contractModified = await applyPreservedFieldContracts(db);
  log(
    `Applied preserved-field contracts: ${Object.entries(contractModified)
      .map(([name, count]) => `${name} ${count}`)
      .join(", ")}`
  );

  const purgedOverrides = await purgeOldCatalogueOverrides(db);
  log(`Removed ${purgedOverrides} saved electorate priorities naming retired law types`);

  // Direct callers can request historical officials. The bootstrap path seeds its own.
  const seedResult = seedHistorical
    ? await seedHistoricalOfficials(db, preset, preIteration ? "priors" : "winners")
    : { nppsCreated: 0, officialsCreated: 0 };

  const resetDate = resolveResetStartDate(preset, options.startDate);
  const { world, switchChanges } = await resetGameState(
    db,
    {
      preset,
      startingParties,
      regionMode,
      resetDate,
      now,
      selectedVersions,
      iteration: options.iteration,
      iterationHistory: outgoing?.iterationHistory,
      preIteration,
      foundingPrimaryHours: options.foundingPrimaryHours,
      foundingGeneralHours: options.foundingGeneralHours,
    },
    configBefore,
    log
  );

  await resetWorldCounters(db);
  await clearReferenceCollections(db);

  log("Teardown complete. Bootstrap builds the new world, then finalize cleans up");

  return {
    success: true,
    world,
    message: options.deleteProfiles
      ? "Game fully reset - all data deleted"
      : "Game reset successfully",
    details: {
      officialsDeleted: deleted.officialsDeleted,
      officialsSeeded: seedResult.officialsCreated,
      electionsDeleted: deleted.electionsDeleted,
      candidatesDeleted: deleted.candidatesDeleted,
      nppsDeleted: deleted.nppsDeleted,
      nppsSeeded: seedResult.nppsCreated,
      statePartyElectionsDeleted: deleted.statePartyElectionsDeleted,
      billsDeleted: deleted.billsDeleted,
      stateBillsDeleted: deleted.stateBillsDeleted,
      ...profileCounts,
      actionLogsCleared: deleted.actionLogsCleared,
      // Finalization fills in counts from the bootstrapped world.
      demographicsReset: 0,
      customPartiesDeleted: 0,
      partyOrgRecordsDeleted: 0,
      budgetSeedLog: [],
      switchChanges,
    },
  };
}
