/**
 * Which producer path a turn runs: the legacy engine or the funded market.
 *
 * One config field switches the world at a turn boundary
 * (`gameConfig.producerMarketLiveFromTurn`). The switch is one-way: once any
 * funded turn has been recorded for a world, every later turn is funded and a
 * config that disagrees is an error, never a quiet return to legacy cash.
 * Each turn also claims its path once, so no turn can run both.
 */
import type { Db } from "mongodb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { producerEconomyTurnsCollection } from "@/lib/db/repositories/producerEconomyTurns";
import type { Document } from "mongodb";
import { producerPathClaimsCollection } from "@/lib/db/repositories/producerPathClaims";

export type ProducerPath = "legacy" | "funded";

export interface ProducerOpeningMarker {
  worldEpoch: string;
  /** Last legacy turn; the opening conversion was applied at its end. */
  turn: number;
  digest: string;
}

export interface ProducerPathInput {
  turn: number;
  worldEpoch: string | null | undefined;
  liveFromTurn: number | null | undefined;
  opening: ProducerOpeningMarker | null | undefined;
  /** A funded producer turn already exists for this world. */
  latched: boolean;
}

export function resolveProducerPath(input: ProducerPathInput): ProducerPath {
  const configured =
    typeof input.liveFromTurn === "number" && Number.isSafeInteger(input.liveFromTurn)
      ? input.liveFromTurn
      : null;
  if (input.latched) {
    if (configured == null || input.turn < configured)
      throw new Error(
        "Funded producer market already ran for this world; it cannot return to legacy"
      );
    return "funded";
  }
  if (configured == null || input.turn < configured) return "legacy";
  if (!input.worldEpoch) throw new Error("Funded producer market requires a world epoch");
  const o = input.opening;
  if (!o || o.worldEpoch !== input.worldEpoch || o.turn !== configured - 1 || !o.digest)
    throw new Error(
      `Funded producer market from turn ${configured} requires the opening conversion at turn ${configured - 1}`
    );
  return "funded";
}

/** Reads the config, opening marker and latch, then resolves. */
export async function loadProducerPath(
  db: Db,
  input: { turn: number; worldEpoch: string | null | undefined; liveFromTurn: unknown }
): Promise<ProducerPath> {
  const [state, latch] = await Promise.all([
    gameStateCollection<{ _id: string; producerOpening?: ProducerOpeningMarker }>(db).findOne(
      { _id: "current" },
      { projection: { producerOpening: 1 } }
    ),
    input.worldEpoch
      ? producerEconomyTurnsCollection<Document>(db).findOne(
          { worldEpoch: input.worldEpoch },
          { projection: { _id: 1 } }
        )
      : null,
  ]);
  return resolveProducerPath({
    turn: input.turn,
    worldEpoch: input.worldEpoch,
    liveFromTurn: typeof input.liveFromTurn === "number" ? input.liveFromTurn : null,
    opening: state?.producerOpening ?? null,
    latched: latch != null,
  });
}

/**
 * Records the path a turn runs. A retry of the same turn with the same path is
 * fine; a second, different path for the same turn throws.
 */
export async function claimProducerPath(
  db: Db,
  input: { worldEpoch: string; turn: number; path: ProducerPath; phase: string }
): Promise<void> {
  const _id = JSON.stringify([input.worldEpoch, input.turn]);
  const claims = producerPathClaimsCollection<{
    _id: string;
    worldEpoch: string;
    turn: number;
    path: ProducerPath;
  }>(db);
  try {
    await claims.insertOne({
      _id,
      worldEpoch: input.worldEpoch,
      turn: input.turn,
      path: input.path,
    });
  } catch (error) {
    // Duplicate key: a claim exists already (a retry, or the other phase).
    if ((error as { code?: number }).code !== 11000) throw error;
  }
  const claim = await claims.findOne({ _id });
  if (claim?.path !== input.path)
    throw new Error(
      `Turn ${input.turn} already runs the ${claim?.path} producer path; ${input.phase} asked for ${input.path}`
    );
}

/** The legacy price phase refuses a turn the funded market claimed. */
export async function assertLegacyProducerPathClaim(
  db: Db,
  worldEpoch: string | null | undefined,
  turn: number
): Promise<void> {
  if (!worldEpoch) return;
  const claim = await producerPathClaimsCollection<{ _id: string; path: ProducerPath }>(db).findOne(
    { _id: JSON.stringify([worldEpoch, turn]) }
  );
  if (claim?.path === "funded")
    throw new Error(`Turn ${turn} settled on the funded producer market; legacy prices refused`);
}

/** The path the corporation phase claimed for a turn, if any. */
export async function readProducerPathClaim(
  db: Db,
  worldEpoch: string | null | undefined,
  turn: number
): Promise<ProducerPath | null> {
  if (!worldEpoch) return null;
  const claim = await producerPathClaimsCollection<{ _id: string; path: ProducerPath }>(db).findOne(
    { _id: JSON.stringify([worldEpoch, turn]) }
  );
  return claim?.path ?? null;
}

/** Resolves the producer path commodity pricing must use, preventing legacy fallback on funded worlds. */
export function resolveCommodityPriceProducerPath(input: {
  claim: ProducerPath | null;
  turn: number;
  liveFromTurn: unknown;
  latched: boolean;
  /** Sim-only macro-only profiles skip corporationTurn on purpose and price from macro state. */
  allowUnclaimedLegacy?: boolean;
}): ProducerPath | null {
  if (input.claim != null) return input.claim;
  if (input.allowUnclaimedLegacy) return null;
  const configured =
    typeof input.liveFromTurn === "number" && Number.isSafeInteger(input.liveFromTurn)
      ? input.liveFromTurn
      : null;
  if (input.latched) {
    if (configured == null || input.turn < configured)
      throw new Error(
        "Funded producer market already ran for this world; it cannot return to legacy"
      );
    return "funded";
  }
  if (configured != null && input.turn >= configured) return "funded";
  return null;
}

/** Reads the turn's claim, falling back to config and the funded latch only when no claim exists. */
export async function readCommodityPriceProducerPath(
  db: Db,
  input: {
    worldEpoch: string | null | undefined;
    turn: number;
    liveFromTurn: unknown;
    allowUnclaimedLegacy?: boolean;
  }
): Promise<ProducerPath | null> {
  const claim = await readProducerPathClaim(db, input.worldEpoch, input.turn);
  if (claim != null || !input.worldEpoch) return claim;
  if (input.allowUnclaimedLegacy) return null;
  const fromConfig = resolveCommodityPriceProducerPath({
    claim: null,
    turn: input.turn,
    liveFromTurn: input.liveFromTurn,
    latched: false,
  });
  if (fromConfig === "funded") return "funded";
  const latch = await producerEconomyTurnsCollection<Document>(db).findOne(
    { worldEpoch: input.worldEpoch },
    { projection: { _id: 1 } }
  );
  return resolveCommodityPriceProducerPath({
    claim: null,
    turn: input.turn,
    liveFromTurn: input.liveFromTurn,
    latched: latch != null,
  });
}
