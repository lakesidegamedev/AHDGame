import type { ObjectId, Db, Document } from "mongodb";
import { germanPeacefulReferendumsCollection } from "@/lib/db/repositories/germanPeacefulReferendums";
import { isHexObjectIdString } from "@/lib/utils/objectIdHex";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { campaignGermanReferendum } from "./germanReferendums";
import type { Germany, GermanPeacefulReferendum } from "./germanReferendumConsent";

interface CampaignReceipt extends Document {
  _id: string;
  kind: "campaign";
  countryId: Germany;
  side: "yes" | "no";
  presetId: string;
  targetKey: string;
  actions: number;
  funds: number;
}
const requestIdCharacters = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-";

export function isGermanCampaignRequestId(value: string) {
  return (
    value.length > 0 &&
    value.length <= 64 &&
    [...value].every((character) => requestIdCharacters.includes(character))
  );
}

const fail = (error: string) => ({ ok: false as const, error });

/** A retry returns its original receipt and cannot charge or influence twice. */
export async function campaignPeacefulGermanReferendum(
  db: Db,
  input: {
    proposalId: string;
    actorId: ObjectId;
    countryId: Germany;
    side: "yes" | "no";
    presetId: string;
    target: "whole" | { groupId: string };
    requestId: string;
  }
): Promise<
  { ok: true; actions: number; funds: number; replayed: boolean } | { ok: false; error: string }
> {
  if (
    !isHexObjectIdString(input.proposalId) ||
    !isGermanCampaignRequestId(input.requestId) ||
    (input.countryId !== "DE" && input.countryId !== "DD") ||
    (input.side !== "yes" && input.side !== "no")
  )
    return fail("Invalid campaign action");
  const targetKey = input.target === "whole" ? "whole" : `group:${input.target.groupId}`;
  const receiptId = `${input.proposalId}:${input.actorId}:${input.requestId}`;
  return withAtomicResult(db, async (tx) => {
    const rows = germanPeacefulReferendumsCollection(tx);
    const receipt = await rows.findOne<CampaignReceipt>({ _id: receiptId, kind: "campaign" });
    if (receipt) {
      if (
        receipt.countryId !== input.countryId ||
        receipt.side !== input.side ||
        receipt.presetId !== input.presetId ||
        receipt.targetKey !== targetKey
      )
        return fail("Campaign request ID was already used");
      return { ok: true as const, actions: receipt.actions, funds: receipt.funds, replayed: true };
    }
    const state = await gameStateCollection(tx).findOne({ _id: "current" });
    if (
      !state?.worldEpochId ||
      state.isProcessing ||
      state.processingTargetTurn != null ||
      !Number.isSafeInteger(state.currentTurn)
    )
      return fail("World is not ready");
    const fence = await gameStateCollection(tx).updateOne(
      {
        _id: "current",
        worldEpochId: state.worldEpochId,
        currentTurn: state.currentTurn,
        isProcessing: { $ne: true },
        processingTargetTurn: null,
      },
      { $inc: { germanReferendumRevision: 1 } }
    );
    if (!fence.matchedCount) return fail("Turn changed");
    const proposal = await rows.findOne<GermanPeacefulReferendum>({
      _id: input.proposalId,
      kind: "proposal",
      status: "campaigning",
      worldEpochId: state.worldEpochId,
    });
    if (!proposal?.window) return fail("Campaign is not active");
    const effect = campaignGermanReferendum({
      window: proposal.window,
      turn: state.currentTurn,
      electorate: input.countryId === "DE" ? "west" : "east",
      side: input.side,
      presetId: input.presetId,
      target: input.target,
    });
    if (!effect.ok) return fail("Campaign action is unavailable");
    const charge = await charactersCollection(tx).updateOne(
      {
        _id: input.actorId,
        countryId: input.countryId,
        actions: { $gte: effect.actions },
        "currencyBalances.campaign": { $gte: effect.funds },
      },
      { $inc: { actions: -effect.actions, "currencyBalances.campaign": -effect.funds } }
    );
    if (!charge.matchedCount) return fail("Not eligible or insufficient campaign resources");
    const write = await rows.updateOne(
      { _id: input.proposalId, kind: "proposal", status: "campaigning" },
      { $set: { window: effect.window } }
    );
    if (!write.matchedCount) throw new Error("Campaign claim lost");
    await rows.insertOne({
      _id: receiptId,
      kind: "campaign",
      countryId: input.countryId,
      side: input.side,
      presetId: input.presetId,
      targetKey,
      actions: effect.actions,
      funds: effect.funds,
    });
    return { ok: true as const, actions: effect.actions, funds: effect.funds, replayed: false };
  });
}
