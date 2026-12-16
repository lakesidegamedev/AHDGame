import { hasUnresolvedAutopilotTurn } from "@/lib/corporations/autopilotTurnGuard";
import type { Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { withSessionDb } from "@/lib/db/sessionDb";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { hasOpenPrivatizationVote } from "@/lib/corporations/commands/privatization/openVoteGuard";
import { currentAutopilotProposal } from "@/lib/corporations/autopilotProposal";

class ProposalConflict extends Error {}

/** Consume the exact proposed change and apply it in the same turn-fenced transaction. */
export async function approveAutopilotDividend(
  db: Db,
  corporation: Corporation,
  proposalId: string,
  rate: number,
  now: Date,
  cooldownMs: number
): Promise<boolean> {
  try {
    return await withSessionDb(db, async (tx) => {
      const state = await gameStateCollection(tx).findOne(
        { _id: "current" },
        {
          projection: { currentTurn: 1, updatedAt: 1, processingTargetTurn: 1 },
        }
      );
      if (hasUnresolvedAutopilotTurn(state)) throw new ProposalConflict();
      const idle = await gameStateCollection(tx).updateOne(
        {
          _id: "current",
          isProcessing: { $ne: true },
          updatedAt: state?.updatedAt ?? { $exists: false },
        },
        {
          $set: {
            updatedAt: new Date(Math.max(now.getTime(), state?.updatedAt?.getTime() ?? 0) + 1),
          },
        }
      );
      if (idle.matchedCount !== 1) throw new ProposalConflict();
      const current = await corporationsCollection(tx).findOne({ _id: corporation._id });
      if (!current) throw new ProposalConflict();
      const proposal = currentAutopilotProposal(current, "dividends", proposalId);
      if (
        !proposal ||
        proposal.kind !== "dividends" ||
        proposal.rate !== rate ||
        proposal.fromRate !== (current.dividendRate ?? 0) ||
        proposal.lastChangeMs !==
          (current.lastDividendChange ? new Date(current.lastDividendChange).getTime() : null) ||
        proposal.issuedTurn > (state?.currentTurn ?? 0) ||
        !current.ceoId?.equals(corporation.ceoId) ||
        !current.userId?.equals(corporation.userId) ||
        (rate > 0 && current.imfBailoutActive) ||
        (await hasOpenPrivatizationVote(tx, current._id))
      )
        throw new ProposalConflict();
      const cutoff = new Date(now.getTime() - cooldownMs);
      if (
        current.lastDividendChange &&
        new Date(current.lastDividendChange).getTime() > cutoff.getTime()
      )
        throw new ProposalConflict();
      const result = await corporationsCollection(tx).updateOne(
        {
          _id: current._id,
          ceoId: current.ceoId,
          userId: current.userId,
          ceoVacant: { $ne: true },
          ceoType: current.ceoType ?? { $exists: false },
          suspended: { $ne: true },
          $and: [
            {
              $or: [
                { countryOwnerId: { $exists: false } },
                { countryOwnerId: { $type: "null" as const } },
              ],
            },
            {
              $or: [
                { caretakerCeo: { $exists: false } },
                { caretakerCeo: { $type: "null" as const } },
              ],
            },
          ],
          isNationalized: { $ne: true },
          "autopilot.enabledTurn": current.autopilot!.enabledTurn,
          "autopilot.sessionId": current.autopilot!.sessionId ?? { $exists: false },
          "autopilot.proposals.dividends.id": proposalId,
          "operatorPolicy.actions.dividends": "ask",
          dividendRate: current.dividendRate ?? { $exists: false },
          lastDividendChange: current.lastDividendChange ?? { $exists: false },
          ...(rate > 0 ? { imfBailoutActive: { $ne: true } } : {}),
        },
        {
          $set: { dividendRate: rate, lastDividendChange: now, updatedAt: now },
          $unset: { "autopilot.proposals.dividends": "" },
        }
      );
      if (result.matchedCount !== 1) throw new ProposalConflict();
      return true;
    });
  } catch (error) {
    if (error instanceof ProposalConflict) return false;
    throw error;
  }
}
