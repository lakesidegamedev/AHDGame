import { type Db, type Document } from "mongodb";
import { withSessionDb } from "@/lib/db/sessionDb";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { closeGermanReferendum } from "./germanReferendums";
import type { GermanPeacefulReferendum } from "./germanReferendumConsent";

interface StoredDocument extends Document {
  _id: string;
}
interface Lock extends StoredDocument {
  proposalId: string;
}

/** A successful vote records approval for review and never merges countries. */
export async function closeGermanPeacefulReferendum(db: Db, turn: number): Promise<boolean> {
  if (!Number.isSafeInteger(turn) || turn < 0) return false;
  const rows = db.collection<StoredDocument>("germanPeacefulReferendums");
  const lock = await rows.findOne<Lock>({ _id: "active", kind: "lock" });
  if (!lock) return false;
  const candidate = await rows.findOne<GermanPeacefulReferendum>({
    _id: lock.proposalId,
    kind: "proposal",
    status: "campaigning",
    "window.closesTurn": { $lte: turn },
  });
  if (!candidate?.window) return false;
  return withSessionDb(db, async (tx) => {
    const journal = tx.collection<StoredDocument>("germanPeacefulReferendums");
    const active = await journal.findOne<Lock>({
      _id: "active",
      kind: "lock",
      proposalId: candidate._id,
    });
    const fresh = await journal.findOne<GermanPeacefulReferendum>({
      _id: candidate._id,
      kind: "proposal",
      status: "campaigning",
    });
    const world = await gameStateCollection(tx).findOne(
      { _id: "current" },
      { projection: { worldEpochId: 1 } }
    );
    if (
      !active ||
      !fresh?.window ||
      !world?.worldEpochId ||
      fresh.worldEpochId !== world.worldEpochId
    )
      return false;
    const closed = closeGermanReferendum(
      { id: fresh._id, status: "campaigning", window: fresh.window },
      turn
    );
    if (closed.status === "campaigning") return false;
    const result = await journal.updateOne(
      { _id: fresh._id, kind: "proposal", status: "campaigning" },
      { $set: { status: closed.status, result: closed.result } }
    );
    if (!result.matchedCount) throw new Error("Referendum close claim lost");
    if (closed.status === "rejected") {
      const release = await journal.deleteOne({
        _id: "active",
        kind: "lock",
        proposalId: fresh._id,
      });
      if (!release.deletedCount) throw new Error("Referendum lock lost");
    }
    return true;
  });
}
