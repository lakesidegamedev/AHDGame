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
import { boundedParallelMap } from "@/lib/indexFunds/boundedParallelMap";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";

export async function processAutoDisasterTurn(
  db: Db,
  turn: number,
  preloadedGameState?: {
    autoCrisisPaused?: boolean;
    autoDisastersEnabled?: boolean;
    startingYear?: number;
  }
): Promise<void> {
  const config = await gameConfigCollection(db).findOne(
    { _id: "default" },
    { projection: { treasuryCashLedgerEnabled: 1 } }
  );
  const treasuryCashLedgerEnabled = config?.treasuryCashLedgerEnabled === true;
  const [, climatePressure] = await Promise.all([
    settlePendingDisasterFiscalLosses(db, treasuryCashLedgerEnabled),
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
  const [director, existing, budgets] = await Promise.all([
    createSpawnDirector(db, turn, new Set<string>(countryIds)),
    loadExistingAutoDisasters(
      db,
      due.map(({ countryId }) => countryId),
      turn
    ),
    federalBudgetCollection(db)
      .find(
        { countryId: { $in: due.map(({ countryId }) => countryId) } },
        {
          projection: {
            countryId: 1,
            gdp: 1,
            gdpSmoothed: 1,
            treasuryCashLocal: 1,
            disasterFiscalReceipts: 1,
          },
        }
      )
      .toArray(),
  ]);
  const budgetByCountry = new Map(budgets.map((budget) => [budget.countryId, budget]));
  const release: Array<() => void> = [];
  const completed = due.map(() => new Promise<void>((resolve) => release.push(() => resolve())));
  let firstFailure: unknown;
  await boundedParallelMap(due, 8, async ({ countryId, cadence }, index) => {
    try {
      await processAutoDisasterSpawn(db, countryId, turn, {
        enabled: true,
        climatePressure,
        cadence,
        existing: existing.has(countryId) ? existing.get(countryId) : null,
        director,
        treasuryCashLedgerEnabled,
        fiscalBudget: budgetByCountry.get(countryId) ?? null,
        beforeReserve: async () => {
          if (index > 0) await completed[index - 1];
          if (firstFailure) throw firstFailure;
        },
      });
    } catch (error) {
      firstFailure ??= error;
      throw error;
    } finally {
      if (index > 0) await completed[index - 1];
      release[index]!();
    }
  });
}
