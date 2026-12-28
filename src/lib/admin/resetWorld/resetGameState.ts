import { randomUUID } from "node:crypto";
import { ObjectId, type Db } from "mongodb";
import { planGameStateRebuild } from "@/lib/admin/resetContract/rules/gameStateRebuild";
import { diffSwitches, formatSwitchChange } from "@/lib/admin/resetContract/rules/switchChanges";
import { FRESH_PLANTS_CONFIG_UNSET } from "@/lib/admin/economyReset/freshWorldConfig";
import {
  STALE_MARKET_MODE_STAMP_UNSET,
  STALE_PER_WORLD_GAME_CONFIG_UNSET,
} from "@/lib/admin/seed/coreGameConfigUpdate";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { invalidateGameStatePresetCache } from "@/lib/db/collections/gameState";
import {
  DEFAULT_GAME_STATE_FLAGS,
  FRESH_WORLD_GAME_CONFIG_FLAGS,
  NON_GAMEPLAY_GAME_STATE_FIELDS,
} from "@/lib/seeds/reference/featureFlagDefaults";
import { FRESH_PLANTS_SETTINGS } from "@/lib/seeds/reference/freshPlantsSettings";
import { GAME_STATE_RESET_PRESERVED_FIELD_REASONS } from "./rules/gameStateFields";
import { planFreshGameState, type FreshGameStateInputs } from "./rules/planFreshGameState";

type SwitchSnapshot = { _id: string } & Record<string, unknown>;

/** Only audit admin switches, excluding runtime and per-reset fields. */
const RESET_SWITCH_EXCLUDED_GAME_STATE_FIELDS: ReadonlySet<string> = new Set([
  "isActive",
  "isProcessing",
  "startingPartiesMode",
  "regionMode",
  "eurozoneEnabled",
]);

const TRACKED_GAME_STATE_SWITCHES: readonly string[] = [
  ...new Set([
    ...Object.keys(DEFAULT_GAME_STATE_FLAGS),
    ...Object.keys(NON_GAMEPLAY_GAME_STATE_FIELDS),
    "corporationActionsPaused",
    "playerTransfersPaused",
    "evilKeirConfig",
  ]),
].filter((name) => !RESET_SWITCH_EXCLUDED_GAME_STATE_FIELDS.has(name));

const TRACKED_GAME_CONFIG_SWITCHES: readonly string[] = Object.keys(FRESH_WORLD_GAME_CONFIG_FLAGS);

export async function resetGameConfig(db: Db) {
  const before = await gameConfigCollection<SwitchSnapshot>(db).findOne({ _id: "default" });
  // Refresh gameplay flags even on resets that skip reference seeding.
  await gameConfigCollection(db).updateOne(
    { _id: "default" },
    {
      $set: { ...FRESH_WORLD_GAME_CONFIG_FLAGS, ...FRESH_PLANTS_SETTINGS },
      $unset: {
        ...STALE_PER_WORLD_GAME_CONFIG_UNSET,
        ...STALE_MARKET_MODE_STAMP_UNSET,
        ...FRESH_PLANTS_CONFIG_UNSET,
        // A scheduled pause references the outgoing world's turn counter.
        economyPauseUntilTurn: "",
      },
    }
  );
  return before;
}

export async function resetGameState(
  db: Db,
  inputs: Omit<FreshGameStateInputs, "worldEpochId" | "resetWorldId">,
  configBefore: SwitchSnapshot | null,
  log: (message: string) => void
) {
  const plan = planFreshGameState({
    ...inputs,
    worldEpochId: new ObjectId().toHexString(),
    resetWorldId: randomUUID(),
  });

  // Rebuild the singleton so even undeclared outgoing fields have to earn retention.
  const outgoingState = await gameStateCollection<SwitchSnapshot>(db).findOne({ _id: "current" });
  const rebuild = planGameStateRebuild(
    Object.keys(outgoingState ?? {}),
    Object.keys(plan.set),
    Object.keys(GAME_STATE_RESET_PRESERVED_FIELD_REASONS),
    Object.keys(plan.unset)
  );
  const rebuildUnset = Object.fromEntries(rebuild.unset.map((field) => [field, ""] as const));
  await gameStateCollection(db).updateOne(
    { _id: "current" },
    rebuild.unset.length > 0 ? { $set: plan.set, $unset: rebuildUnset } : { $set: plan.set },
    { upsert: true }
  );
  invalidateGameStatePresetCache(db.databaseName);

  const switchChanges = [
    ...diffSwitches(
      "gameState",
      TRACKED_GAME_STATE_SWITCHES,
      outgoingState,
      await gameStateCollection<SwitchSnapshot>(db).findOne({ _id: "current" })
    ),
    ...diffSwitches(
      "gameConfig",
      TRACKED_GAME_CONFIG_SWITCHES,
      configBefore,
      await gameConfigCollection<SwitchSnapshot>(db).findOne({ _id: "default" })
    ),
  ];
  if (switchChanges.length > 0) {
    log(
      `Reset changed ${switchChanges.length} admin switch(es); restore any that should stay: ` +
        switchChanges.map(formatSwitchChange).join("; ")
    );
  }

  // Delete auxiliary old-world documents only after the current singleton exists.
  await gameStateCollection<{ _id: string }>(db).deleteMany({ _id: { $ne: "current" } });

  return {
    world: { resetWorldId: plan.set.resetWorldId, currentTurn: inputs.resetDate.currentTurn },
    switchChanges,
  };
}
