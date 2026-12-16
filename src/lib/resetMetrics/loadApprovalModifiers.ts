/**
 * Approval conditions read verified owner boards in Metrics v2 worlds.
 * loadResetApprovalModifiers batches a country's boards and rejects missing,
 * mismatched or stale inputs instead of substituting retired metric stores.
 */
import {
  performanceApproval,
  fiscalApprovalModifiers,
  type PerformanceInput,
} from "@/lib/approval/rules/performance";
import { primaryMetrics } from "./catalog";
import type { TemporaryTargetEffect } from "@/lib/resetCabinet/rules/actions";
import type { Db } from "mongodb";
import type { GameState } from "@/lib/db/types/gameState";
import type { ActiveModifier } from "@/lib/utils/approvalModifiers";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { isResetV2Country, resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import { resolveGameYear } from "@/lib/era/era";
import {
  buildResetMetricSnapshot,
  normalizeNationalMetricBoard,
  type ResetMetricSnapshot,
} from "./rules/snapshot";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import { evaluateResetApprovalModifiers, resetApprovalBaseMetrics } from "./rules/approval";
import { loadCabinetGameplayEffects } from "@/lib/resetCabinet/loadGameplayEffects";
import {
  cabinetApprovalResponse,
  cabinetEffectsForRegion,
} from "@/lib/resetCabinet/rules/gameplay";
import { resetMetricSnapshotsCollection } from "@/lib/db/repositories/resetMetricSnapshots";

/** Approval needs current observations, never their notes or retained history. */
export const RESET_MODIFIER_BOARD_PROJECTION = {
  _id: 1,
  worldId: 1,
  countryId: 1,
  scope: 1,
  regionId: 1,
  sourceTurn: 1,
  asOfTurn: 1,
  lastRefreshFromTurn: 1,
  ...Object.fromEntries(
    primaryMetrics.flatMap((metric) =>
      ["metricId", "path", "value", "status", "source", "owner", "unit", "definitionVersion"].map(
        (field) => [`observations.${metric.id}.${field}`, 1]
      )
    )
  ),
};

/** Only the full regional performance calculation needs reference values. */
export const RESET_APPROVAL_BOARD_PROJECTION = {
  ...RESET_MODIFIER_BOARD_PROJECTION,
  openingValues: 1,
  gameplayReferences: 1,
};

/**
 * A board one failed refresh behind is still the latest owned reading. Approval
 * reads it rather than failing every approval consumer (corporations, votes,
 * share prices) until the refresh catches up; a strict match
 * turned one failed refresh into a turn with no economy. Matches the health
 * input lag the demographic phase accepts. Future boards still fail closed.
 */
export const APPROVAL_BOARD_MAX_LAG_TURNS = 6;

export async function loadResetApprovalModifiers(
  db: Db,
  countryId: string,
  stateIds: readonly string[],
  gameState: GameState | null,
  turn?: number,
  prefetchedBoards?: readonly ResetMetricSnapshot[],
  prefetchedCabinetEffects?: readonly TemporaryTargetEffect[],
  options?: { modifiersOnly?: boolean }
): Promise<{
  modifiersByRegion: Map<string, ActiveModifier[]>;
  metrics: StateMetrics[];
  basesByRegion: Map<string, number>;
  nationalModifiers: ActiveModifier[];
} | null> {
  if (
    !isResetV2Country(countryId) ||
    resetSystemVersionsForCountry(gameState, RESET_V2_READY, countryId).metrics !== "v2"
  )
    return null;
  // Prefetched boards can span every reset country; lag is judged per country.
  const boards = (
    prefetchedBoards ??
    (await resetMetricSnapshotsCollection<ResetMetricSnapshot>(db)
      .find(
        { worldId: gameState!.resetWorldId, countryId },
        {
          projection: options?.modifiersOnly
            ? RESET_MODIFIER_BOARD_PROJECTION
            : RESET_APPROVAL_BOARD_PROJECTION,
        }
      )
      .toArray())
  )
    .filter((board) => board.countryId === countryId)
    .map(normalizeNationalMetricBoard);
  const byId = new Map(boards.map((board) => [board._id, board]));
  const expectedTurn = turn ?? gameState!.currentTurn;
  // A whole country one failed refresh behind reads its last refresh. A mix of
  // refreshed and unrefreshed boards is a write in progress and still fails.
  const boardTurns = new Set(boards.map((board) => board.asOfTurn));
  const uniformLagTurn = boardTurns.size === 1 ? [...boardTurns][0] : undefined;
  const lagging = (asOfTurn: number) =>
    asOfTurn === expectedTurn ||
    (asOfTurn === uniformLagTurn &&
      Number.isSafeInteger(asOfTurn) &&
      asOfTurn < expectedTurn &&
      asOfTurn >= expectedTurn - APPROVAL_BOARD_MAX_LAG_TURNS);
  const read = (regionId?: string) => {
    const board = byId.get(`${countryId}:${regionId ?? "national"}`);
    if (
      !board ||
      board.worldId !== gameState!.resetWorldId ||
      board.countryId !== countryId ||
      board.regionId !== regionId ||
      board.scope !== (regionId === undefined ? "national" : "regional") ||
      !(
        lagging(board.asOfTurn) ||
        (turn === undefined &&
          gameState!.isProcessing === true &&
          gameState!.processingKind === "turn" &&
          gameState!.processingTargetTurn === expectedTurn + 1 &&
          board.asOfTurn === expectedTurn + 1 &&
          Number.isSafeInteger(board.lastRefreshFromTurn) &&
          board.lastRefreshFromTurn! >= board.sourceTurn &&
          board.lastRefreshFromTurn! <= expectedTurn)
      ) ||
      board.sourceTurn < gameState!.resetVersionSeeds!.metrics!.sourceTurn ||
      board.sourceTurn > board.asOfTurn
    ) {
      throw new Error(
        `Approval needs a current Metrics v2 board for ${countryId}/${regionId ?? "national"}`
      );
    }
    return buildResetMetricSnapshot({
      worldId: board.worldId,
      countryId: board.countryId,
      regionId,
      sourceTurn: board.sourceTurn,
      observations: board.observations,
    }).observations;
  };
  const national = read();
  const context = {
    countryId,
    preset: gameState?.preset,
    year: gameState ? resolveGameYear(gameState) : null,
  };
  const modifiersByRegion = new Map<string, ActiveModifier[]>();
  const cabinetEffects =
    prefetchedCabinetEffects ?? (await loadCabinetGameplayEffects(db, gameState, turn));
  const regionalEffects = cabinetEffects.filter((effect) => effect.scope !== "Nat");
  if (options?.modifiersOnly) {
    for (const id of stateIds) {
      const modifiers = evaluateResetApprovalModifiers(read(id), context);
      const response = cabinetApprovalResponse(
        cabinetEffectsForRegion(regionalEffects, countryId, id)
      );
      if (response > 0)
        modifiers.push({
          id: "cabinet_service_response",
          label: "Cabinet service delivery",
          effect: response,
          marginEffect: 0,
          source: "cabinet",
        });
      modifiersByRegion.set(id, modifiers);
    }
    return {
      modifiersByRegion,
      metrics: [],
      basesByRegion: new Map(),
      nationalModifiers: [],
    };
  }
  const performanceInputs = (
    regionId: string,
    observations: ReturnType<typeof read>
  ): PerformanceInput[] => {
    const board = byId.get(`${countryId}:${regionId}`)!;
    return primaryMetrics.flatMap((metric) => {
      const observation = observations[metric.id];
      const savedReference = board.gameplayReferences?.[metric.id];
      const reference =
        observation?.definitionVersion === 2
          ? savedReference?.definitionVersion === 2 && savedReference.unit === observation.unit
            ? savedReference.value
            : undefined
          : board.openingValues?.[metric.id];
      if (
        !observation ||
        observation.value == null ||
        reference == null ||
        !["higher", "lower"].includes(metric.interpretation)
      )
        return [];
      return [
        {
          value: observation.value,
          reference,
          higherBetter: metric.interpretation === "higher",
          label: metric.name,
        },
      ];
    });
  };
  const nationalModifiers: ActiveModifier[] = [
    ...evaluateResetApprovalModifiers(national, context).filter(
      (modifier) =>
        ![
          "balanced_budget",
          "fiscal_discipline",
          "government_deficit",
          "fiscal_crisis",
          "heavy_public_debt",
        ].includes(modifier.id)
    ),
    ...fiscalApprovalModifiers(national["10"]?.value ?? 0, national["09"]?.value ?? 0),
  ];
  // National outcomes already reach approval once, through each region's
  // performance base. A separate national performance term counted them twice.
  const nationalResponse = cabinetApprovalResponse(
    cabinetEffectsForRegion(
      cabinetEffects.filter((effect) => effect.scope === "Nat"),
      countryId
    )
  );
  if (nationalResponse > 0)
    nationalModifiers.push({
      id: "cabinet_service_response",
      label: "Cabinet service delivery",
      effect: nationalResponse,
      marginEffect: 0,
      source: "cabinet",
    });
  const basesByRegion = new Map<string, number>();
  const metrics = stateIds.map((id) => {
    const observations = read(id);
    basesByRegion.set(id, performanceApproval(performanceInputs(id, observations)));
    const modifiers = evaluateResetApprovalModifiers(observations, context);
    const response = cabinetApprovalResponse(
      cabinetEffectsForRegion(regionalEffects, countryId, id)
    );
    if (response > 0)
      modifiers.push({
        id: "cabinet_service_response",
        label: "Cabinet service delivery",
        effect: response,
        marginEffect: 0,
        source: "cabinet",
      });
    modifiersByRegion.set(id, modifiers);
    return {
      ...resetApprovalBaseMetrics(observations),
      _id: id,
      countryId,
    } as unknown as StateMetrics;
  });
  return { modifiersByRegion, metrics, basesByRegion, nationalModifiers };
}
