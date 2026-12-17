/** Bulk persistence shell for owner-supplied v2 metric turn readings. */
import type { Db, Document } from "mongodb";
import { decodeMetricSnapshots } from "@/lib/db/sectorSnapshot";
import type { GameState } from "@/lib/db/types/gameState";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import {
  RESET_V2_COUNTRIES,
  resetSystemVersionsForCountry,
  type ResetV2Readiness,
} from "@/lib/resetVersions/rules";
import type { OpeningMetricObservation } from "./rules/openingObservation";
import { refreshResetMetricBoard } from "./rules/refresh";
import { primaryMetrics } from "./catalog";
import { normalizeNationalMetricBoard, type ResetMetricSnapshot } from "./rules/snapshot";
import { appendMetricHistory, metricHistoryDue, RESET_METRIC_HISTORY_LIMIT } from "./rules/history";
import type { HousingState } from "./rules/housing";
import type { HouseholdProductionStatus } from "./rules/householdSources";
import { resetMetricSnapshotsCollection } from "@/lib/db/repositories/resetMetricSnapshots";

export interface MetricOwnerTurnReadings {
  updates: Readonly<Record<string, OpeningMetricObservation>>;
  cohortDue: boolean;
  electionDue: boolean;
  historyWeights?: Readonly<Record<string, number>>;
  housingState?: HousingState;
  householdProductionStatus?: HouseholdProductionStatus;
  housingProductionStatus?: HouseholdProductionStatus;
}

export type MetricOwnerTurnReadingsByBoard = Readonly<Record<string, MetricOwnerTurnReadings>>;
export type MetricOwnerTurnReader = (
  boards: readonly ResetMetricSnapshot[]
) => Promise<MetricOwnerTurnReadingsByBoard>;

/**
 * All active boards are validated before any write. CAS and exact replay allow
 * a turn retry after partial bulk progress without double-applying a metric.
 */
export async function refreshResetMetricSnapshotsTurn(input: {
  db: Db;
  gameState: GameState;
  turn: number;
  ownerReadings: MetricOwnerTurnReadingsByBoard | MetricOwnerTurnReader;
  ready?: ResetV2Readiness;
}): Promise<{ boards: number; advanced: number; replayed: number }> {
  const { db, gameState, turn } = input;
  const ready = input.ready ?? RESET_V2_READY;
  const activeCountries = RESET_V2_COUNTRIES.filter(
    (country) => resetSystemVersionsForCountry(gameState, ready, country).metrics === "v2"
  );
  if (activeCountries.length === 0) return { boards: 0, advanced: 0, replayed: 0 };
  if (!Number.isSafeInteger(turn) || turn !== gameState.currentTurn || !gameState.resetWorldId) {
    throw new Error("Reset metric turn lacks its committed turn or current world identity");
  }
  const sourceTurn = gameState.resetVersionSeeds?.metrics?.sourceTurn;
  if (!Number.isSafeInteger(sourceTurn)) {
    throw new Error("Reset metric turn lacks its verified opening turn");
  }
  const recordHistory = metricHistoryDue(sourceTurn!, turn);
  const collection = resetMetricSnapshotsCollection<ResetMetricSnapshot>(db);
  const stored = await collection
    .find<Buffer>(
      { countryId: { $in: [...activeCountries] }, worldId: gameState.resetWorldId },
      {
        raw: true,
        projection: {
          _id: 1,
          worldId: 1,
          countryId: 1,
          scope: 1,
          regionId: 1,
          sourceTurn: 1,
          asOfTurn: 1,
          lastRefreshFromTurn: 1,
          observations: 1,
          openingValues: 1,
          modeledOpening: 1,
          householdSource: 1,
          householdIncomeModel: 1,
          // Raw survey component columns are offline evidence, never turn inputs.
          ...Object.fromEntries(
            [
              "version",
              "countryId",
              "sourceId",
              "incomeYear",
              "currency",
              "population",
              "distribution",
              "gaps",
              "calibration",
              "cells.id",
              "cells.sourceArea",
              "cells.households",
              "cells.adults",
              "cells.children",
              "cells.marketIncome",
              "cells.cashTransfers",
              "cells.directTaxes",
              "cells.employeeContributions",
              "cells.labourIncome",
              "cells.otherDirectTaxes",
              "cells.propertyTaxBase",
            ].map((field) => [`householdReference.${field}`, 1])
          ),
          householdCurrentState: 1,
          householdProductionStatus: 1,
          housingProductionStatus: 1,
          housingSource: 1,
          housingState: 1,
          gameplayReferences: 1,
          // Ordinary turns need only the legacy baseline, not the full chart.
          ...(recordHistory
            ? { history: 1 }
            : Object.fromEntries(primaryMetrics.map(({ id }) => [`history.${id}`, { $slice: 1 }]))),
        },
      }
    )
    .toArray()
    .then(decodeMetricSnapshots);
  const current = stored.map(normalizeNationalMetricBoard);
  const storedById = new Map(stored.map((board) => [board._id, board]));
  const currentById = new Map(current.map((board) => [board._id, board]));
  const ids = current.map((board) => board._id);
  const idSet = new Set(ids);
  if (current.length === 0 || idSet.size !== current.length) {
    throw new Error("Reset metric turn has no usable world-bound boards");
  }
  const countriesWithNationalBoards = new Set(
    current.filter((board) => board.scope === "national").map((board) => board.countryId)
  );
  for (const board of current) {
    if (
      !idSet.has(board._id) ||
      board._id !==
        `${board.countryId}:${board.scope === "national" ? "national" : board.regionId}` ||
      (board.scope === "national" && board.regionId !== undefined) ||
      (board.scope === "regional" && !board.regionId) ||
      !countriesWithNationalBoards.has(board.countryId)
    ) {
      throw new Error(`Reset metric turn has an invalid board identity ${board._id}`);
    }
  }
  const ownerReadings =
    typeof input.ownerReadings === "function"
      ? await input.ownerReadings(current)
      : input.ownerReadings;
  if (
    Object.keys(ownerReadings).length !== ids.length ||
    Object.keys(ownerReadings).some((id) => !idSet.has(id))
  ) {
    throw new Error("Reset metric turn requires one owner reading bundle per active board");
  }
  const next = current.map((board) => {
    const readings = ownerReadings[board._id]!;
    const result = refreshResetMetricBoard({ board, turn, ...readings, allowCatchUp: true });
    if (result.missingDueIds.length > 0) {
      throw new Error(
        `Reset metric owners did not refresh ${board._id}: ${result.missingDueIds.join(", ")}`
      );
    }
    return result;
  });
  const pending = next.filter((result) => !result.replayed);
  if (pending.length > 0) {
    const written = await collection.bulkWrite(
      pending.map(({ board, changedIds }) => {
        const history = recordHistory
          ? appendMetricHistory(
              board.history ?? {},
              board.observations,
              turn,
              ownerReadings[board._id]?.historyWeights
            )
          : undefined;
        const fields: Document = {
          asOfTurn: turn,
          lastRefreshFromTurn: board.lastRefreshFromTurn,
          priorValues: board.priorValues,
          gameplayReferences: board.gameplayReferences,
        };
        const storedBoard = storedById.get(board._id)!;
        const repairedIds = Object.keys(board.observations).filter(
          (id) => storedBoard.observations[id] !== currentById.get(board._id)!.observations[id]
        );
        for (const id of new Set([...changedIds, ...repairedIds]))
          fields[`observations.${id}`] = board.observations[id];
        if (board.housingState?.asOfTurn === turn) fields.housingState = board.housingState;
        if (board.householdProductionStatus?.evaluatedAtTurn === turn)
          fields.householdProductionStatus = board.householdProductionStatus;
        if (board.housingProductionStatus?.evaluatedAtTurn === turn)
          fields.housingProductionStatus = board.housingProductionStatus;
        // Upgrade old boards once, before bounded appends can trim their baseline.
        if (!board.openingValues) {
          if (
            Object.keys(board.observations).some(
              (id) => board.history?.[id]?.[0]?.turn !== board.sourceTurn
            )
          ) {
            throw new Error(`Reset metric board lacks its immutable opening baseline ${board._id}`);
          }
          fields.openingValues = Object.fromEntries(
            Object.entries(board.history ?? {}).map(([id, series]) => [id, series[0]!.value])
          );
        }
        const pushes: Document = {};
        if (history) {
          for (const [id, series] of Object.entries(history)) {
            if (board.history?.[id]?.at(-1)?.turn !== turn) {
              pushes[`history.${id}`] = {
                $each: [series.at(-1)!],
                $slice: -RESET_METRIC_HISTORY_LIMIT,
              };
            }
          }
        }
        return {
          updateOne: {
            filter: {
              _id: board._id,
              worldId: board.worldId,
              asOfTurn: board.lastRefreshFromTurn!,
            },
            update: {
              $set: fields,
              ...(board.scope === "national" ? { $unset: { regionId: "" } } : {}),
              ...(Object.keys(pushes).length ? { $push: pushes } : {}),
            },
          },
        };
      }),
      { ordered: false }
    );
    if (written.matchedCount !== pending.length) {
      throw new Error("Reset metric turn lost its world-bound compare-and-swap");
    }
  }
  return { boards: ids.length, advanced: pending.length, replayed: next.length - pending.length };
}
