import { ObjectId, type Db } from "mongodb";
import { germanPeacefulReferendumsCollection } from "@/lib/db/repositories/germanPeacefulReferendums";
import { withSessionDb } from "@/lib/db/sessionDb";
import { getSettlementCrisesCollection } from "@/lib/db/collections";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { getRegisteredCountryIds } from "@/lib/country/registeredCountries";
import { CAMPAIGN_WINDOW_TURNS } from "@/lib/constants/referendum";
import { closeGermanReferendum, type GermanReferendumResult } from "./germanReferendums";
import type { GermanPeacefulReferendum } from "./germanReferendumConsent";

interface Lock {
  _id: string;
  proposalId: string;
}

/** Close the public ballots and durably hand an approved treaty to the settlement sweep. */
export async function closeGermanPeacefulReferendum(db: Db, turn: number): Promise<boolean> {
  if (!Number.isSafeInteger(turn) || turn < 0) return false;
  const rows = germanPeacefulReferendumsCollection(db);
  const lock = await rows.findOne<Lock>({ _id: "active", kind: "lock" });
  if (!lock) return false;
  const candidate = await rows.findOne<GermanPeacefulReferendum>({
    _id: lock.proposalId,
    kind: "proposal",
    $or: [
      { status: "campaigning", "window.closesTurn": { $lte: turn } },
      { status: "consenting", createdTurn: { $lte: turn - CAMPAIGN_WINDOW_TURNS } },
      { status: "approved_pending_reunification" },
    ],
  });
  if (!candidate) return false;
  return withSessionDb(db, async (tx) => {
    const journal = germanPeacefulReferendumsCollection(tx);
    const active = await journal.findOne<Lock>({
      _id: "active",
      kind: "lock",
      proposalId: candidate._id,
    });
    const fresh = await journal.findOne<GermanPeacefulReferendum>({
      _id: candidate._id,
      kind: "proposal",
      status: candidate.status,
    });
    const world = await gameStateCollection(tx).findOne(
      { _id: "current" },
      { projection: { worldEpochId: 1 } }
    );
    if (!active || !fresh || !world?.worldEpochId || fresh.worldEpochId !== world.worldEpochId)
      return false;

    const finish = async (
      status: "reunified" | "rejected" | "expired",
      result?: GermanReferendumResult
    ) => {
      const saved = await journal.updateOne(
        { _id: fresh._id, kind: "proposal", status: fresh.status },
        { $set: { status, ...(result !== undefined && { result }) } }
      );
      if (!saved.matchedCount) throw new Error("Referendum close claim lost");
      const release = await journal.deleteOne({
        _id: "active",
        kind: "lock",
        proposalId: fresh._id,
      });
      if (!release.deletedCount) throw new Error("Referendum lock lost");
      return true;
    };
    if (fresh.status === "consenting") return finish("expired");

    const crises = await getSettlementCrisesCollection(tx);
    if (fresh.status === "approved_pending_reunification") {
      if (!fresh.settlementId) return false;
      const settlement = await crises.findOne({ _id: fresh.settlementId });
      return settlement?.actuationCompletedTurn != null ? finish("reunified") : false;
    }
    if (!fresh.window) return false;
    const closed = closeGermanReferendum(
      { id: fresh._id, status: "campaigning", window: fresh.window },
      turn
    );
    if (closed.status === "campaigning") return false;
    if (closed.status === "rejected") return finish("rejected", closed.result);

    const registered = await getRegisteredCountryIds(tx);
    if (!registered.includes("DE") || !registered.includes("DD")) {
      return finish("expired", closed.result);
    }
    const conflict = await crises.findOne({
      kind: "settlement.germanQuestion",
      $or: [{ status: "frozen" }, { status: "resolved", actuationCompletedTurn: null }],
    });
    if (conflict) return finish("expired", closed.result);

    const now = new Date();
    const resolution = {
      status: "resolved" as const,
      outcome: "challenger" as const,
      peacefulReferendumId: fresh._id,
      resolvedTurn: turn,
      updatedAt: now,
    };
    const open = await crises.findOne({ kind: "settlement.germanQuestion", status: "open" });
    const settlementId = open?._id ?? new ObjectId(fresh._id);
    if (open) {
      const saved = await crises.updateOne({ _id: open._id, status: "open" }, { $set: resolution });
      if (!saved.matchedCount) throw new Error("The German Question changed before ratification");
    } else {
      await crises.insertOne({
        _id: settlementId,
        kind: "settlement.germanQuestion",
        targetEntityId: "DE",
        challengerEntityId: "DD",
        position: 0,
        institutions: [],
        seats: [],
        ladder: { heat: 0, armedTurn: null },
        driftHistory: [],
        lastTickedTurn: null,
        conflictId: null,
        openedTurn: fresh.createdTurn ?? fresh.window.opensTurn,
        cooldownUntilTurn: null,
        createdAt: now,
        ...resolution,
      });
    }
    const result = await journal.updateOne(
      { _id: fresh._id, kind: "proposal", status: "campaigning" },
      { $set: { status: closed.status, result: closed.result, settlementId } }
    );
    if (!result.matchedCount) throw new Error("Referendum close claim lost");
    return true;
  });
}
