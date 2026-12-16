import { MongoError, type Db } from "mongodb";
import { TurnMustStopError } from "./turnMustStop";
import { withSessionDb, boundSession } from "@/lib/db/sessionDb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { isDuplicateKeyError } from "@/lib/api/errors";

interface PhaseReceipt<T> {
  _id: string;
  kind: "turn-value-settlement";
  status: "applied";
  phase: string;
  turn: number;
  worldId: string;
  sourceKey?: string;
  result: T;
  currency: "MULTI";
  legs: [];
  projections: [];
  createdAt: Date;
}

async function loadSettlementWorldId(db: Db): Promise<string> {
  const state = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { resetWorldId: 1, worldEpochId: 1 } }
  );
  return String(state?.resetWorldId ?? state?.worldEpochId ?? "legacy");
}

function assertTurnValueSettlementIdentity(phase: string, turn: number): void {
  if (!/^[a-z][a-z0-9-]*$/.test(phase) || !Number.isSafeInteger(turn) || turn < 0)
    throw new Error("Invalid turn value settlement identity");
}

/** Commit a bounded phase's money, projections and completion proof together. */
export async function withTurnValueSettlement<T>(
  db: Db,
  phase: string,
  turn: number,
  work: (db: Db) => Promise<T>,
  identity?: { sourceKey: string; expectedWorldId?: string }
): Promise<T> {
  assertTurnValueSettlementIdentity(phase, turn);
  const worldId = identity?.expectedWorldId ?? (await loadSettlementWorldId(db));
  if (identity && (!identity.sourceKey || identity.sourceKey.length > 500))
    throw new Error("Invalid source settlement identity");
  const key = identity
    ? `source-value:${worldId}:${phase}:${identity.sourceKey}`
    : `turn-value:${worldId}:${phase}:${turn}`;
  const valid = (receipt: PhaseReceipt<T> | null) =>
    receipt?.kind === "turn-value-settlement" &&
    receipt.phase === phase &&
    (identity ? receipt.sourceKey === identity.sourceKey : receipt.turn === turn) &&
    receipt.worldId === worldId &&
    receipt.status === "applied";
  const ownsTransaction = !boundSession(db);
  let interrupted: TurnMustStopError | undefined;
  try {
    return await withSessionDb(db, async (db) => {
      interrupted = undefined;
      if ((await loadSettlementWorldId(db)) !== worldId)
        throw new Error("World changed before turn value settlement");
      const receipts = bankMoneyMovesCollection<PhaseReceipt<T>>(db),
        previous = await receipts.findOne({ _id: key });
      if (previous) {
        if (!valid(previous))
          throw new Error("Turn value settlement proof requires reconciliation");
        return previous.result;
      }
      // A nested payout marks failures as fatal. The driver needs the original
      // labelled error to retry the entire transaction, including this receipt.
      // Keep the stop mandatory if it declines to retry or exhausts its budget.
      let result: T;
      try {
        result = await work(db);
      } catch (error) {
        if (
          ownsTransaction &&
          error instanceof TurnMustStopError &&
          error.cause instanceof MongoError &&
          error.cause.hasErrorLabel("TransientTransactionError") &&
          !error.cause.hasErrorLabel("UnknownTransactionCommitResult")
        ) {
          interrupted = error;
          throw error.cause;
        }
        throw error;
      }
      await receipts.insertOne({
        _id: key,
        kind: "turn-value-settlement",
        status: "applied",
        phase,
        turn,
        worldId,
        ...(identity ? { sourceKey: identity.sourceKey } : {}),
        result,
        currency: "MULTI",
        legs: [],
        projections: [],
        createdAt: new Date(),
      });
      return result;
    });
  } catch (error) {
    if (interrupted) {
      if (error === interrupted.cause) throw interrupted;
      throw new TurnMustStopError(interrupted.phase, error);
    }
    if (!ownsTransaction || !isDuplicateKeyError(error)) throw error;
    const winner = await bankMoneyMovesCollection<PhaseReceipt<T>>(db).findOne({ _id: key });
    if (!valid(winner)) throw error;
    return winner!.result;
  }
}

/** Read a source-scoped completion proof without opening a transaction. */
export async function readTurnValueSettlement<T>(
  db: Db,
  phase: string,
  turn: number,
  expectedWorldId?: string
): Promise<{ worldId: string; result?: T; applied: boolean }> {
  assertTurnValueSettlementIdentity(phase, turn);
  const worldId = expectedWorldId ?? (await loadSettlementWorldId(db));
  const receipt = await bankMoneyMovesCollection<PhaseReceipt<T>>(db).findOne({
    _id: `source-value:${worldId}:${phase}:${turn}`,
  });
  if (!receipt) return { worldId, applied: false };
  if (
    receipt.kind !== "turn-value-settlement" ||
    receipt.phase !== phase ||
    receipt.worldId !== worldId ||
    receipt.turn !== turn ||
    receipt.sourceKey !== String(turn) ||
    receipt.status !== "applied"
  )
    throw new Error("Turn completion proof requires reconciliation");
  if (expectedWorldId !== undefined && (await loadSettlementWorldId(db)) !== worldId)
    throw new Error("World changed before frozen value settlement");
  return { worldId, applied: true, result: receipt.result };
}
