import { ObjectId, type Db } from "mongodb";
import type { FomcSeat } from "@/lib/db/types/centralBank";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { isUnownedFailedTurn } from "@/simulation/engine/turnResumeBootstrap";

export function chairAppointmentIdentity(seat: FomcSeat) {
  return {
    seatId: seat.seatId,
    occupantId: (seat.characterId ?? seat.nppId)?.toString() ?? null,
    appointedAtTurn: seat.appointedAtTurn ?? null,
  };
}

/** Serialize player mutations against turn acquisition and resumable failures. */
export async function fenceFedChairTurn(db: Db, now: Date): Promise<boolean> {
  const states = gameStateCollection(db);
  const state = await states.findOne({ _id: "current" });
  if (!state || state.isProcessing || isUnownedFailedTurn(state)) return false;
  const updated = await states.updateOne(
    {
      _id: "current",
      isProcessing: { $ne: true },
      updatedAt: state.updatedAt ?? { $exists: false },
    },
    { $set: { updatedAt: new Date(Math.max(now.getTime(), state.updatedAt?.getTime() ?? 0) + 1) } }
  );
  return updated.matchedCount === 1;
}

export function sameObjectId(a: ObjectId | null | undefined, b: ObjectId | null | undefined) {
  return a != null && b != null && a.equals(b);
}

export function nomineeSeatedOnBoard(
  board: readonly FomcSeat[] | undefined,
  characterId: ObjectId | null,
  nppId: ObjectId | null,
  ignoreSeatId?: string
): boolean {
  return (board ?? []).some(
    (seat) =>
      (ignoreSeatId == null || seat.seatId !== ignoreSeatId) &&
      ((characterId != null &&
        seat.occupantType === "player" &&
        seat.characterId?.equals(characterId)) ||
        (nppId != null && seat.occupantType === "npp" && seat.nppId?.equals(nppId)))
  );
}
