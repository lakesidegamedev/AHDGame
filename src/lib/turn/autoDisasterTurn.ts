import type { Db } from "mongodb";
import {
  disasterSpawnCadence,
  loadExistingAutoDisasters,
  processAutoDisasterSpawn,
  settlePendingDisasterFiscalLosses,
} from "@/lib/crises/autoDisasterSpawn";
import { processClimateFeedbackTurn } from "@/lib/crises/climateTurn";
import { getSimulatedCountryIds } from "@/lib/countryAccess";
import { createSpawnDirector } from "@/lib/crises/spawnDirector";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";

export async function processAutoDisasterTurn(
  db: Db,
  turn: number,
  preloadedGameState?: {
    autoCrisisPaused?: boolean;
    autoDisastersEnabled?: boolean;
    startingYear?: number;
  }
): Promise<void> {
  const [, climatePressure] = await Promise.all([
    settlePendingDisasterFiscalLosses(db),
    processClimateFeedbackTurn(db, turn, {
      startingYear: preloadedGameState?.startingYear,
    }),
  ]);
  // Temporary pause: stay enabled but spawn nothing new this turn.
  if (preloadedGameState?.autoCrisisPaused === true) return;
  // Emergency kill switch. The system ships on, so only an explicit false stops it.
  if (preloadedGameState?.autoDisastersEnabled === false) return;

  // Enumerate via the canonical access helper, not a raw
  // `countryGameStates.find({ isActive: true })`: those docs are created lazily
  // and never carry `isActive`, and the US has no doc at all (it lives on the
  // global gameState). The old query matched zero countries, so the spawner
  // never fired in practice.
  // Status-based, not player-enablement: these fire wherever the engine is
  // simulating, including countries deliberately closed to players.
  const countryIds = await getSimulatedCountryIds(db);
  if (countryIds.length === 0) return;
  const cadenceRows = await countryGameStatesCollection(db)
    .find({ _id: { $in: countryIds } }, { projection: { _id: 1, lastDisasterTurn: 1 } })
    .toArray();
  const lastTurnByCountry = new Map(cadenceRows.map((row) => [row._id, row.lastDisasterTurn]));
  const due = countryIds
    .map((countryId) => ({
      countryId,
      cadence: disasterSpawnCadence(
        lastTurnByCountry.get(countryId),
        turn,
        countryId,
        climatePressure
      ),
    }))
    .filter(({ cadence }) => cadence.baselineDue || cadence.weatherDue);
  if (due.length === 0) return;

  // Preserve candidate order because the shared director reserves openings as they are accepted.
  const [director, existing] = await Promise.all([
    createSpawnDirector(db, turn, new Set<string>(countryIds)),
    loadExistingAutoDisasters(
      db,
      due.map(({ countryId }) => countryId),
      turn
    ),
  ]);
  for (const { countryId, cadence } of due) {
    await processAutoDisasterSpawn(db, countryId, turn, {
      enabled: true,
      climatePressure,
      cadence,
      existing: existing.has(countryId) ? existing.get(countryId) : null,
      director,
    });
  }
}
