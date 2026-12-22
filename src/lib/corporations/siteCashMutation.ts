import { foreignOperationBlocked } from "@/lib/corporations/foreignOperations/admission";
import { statesCollection } from "@/lib/db/repositories/states";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import { hasUnresolvedAutopilotTurn } from "@/lib/corporations/autopilotTurnGuard";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import type { Db, Document } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { corporateDiscretionaryCashGuard } from "./rules/discretionaryCash";

class SiteCashConflict extends Error {}
export class ForeignOperationRestricted extends Error {}

/** The quoted denomination and operator must still own the treasury at commit. */
export function corporateCashSnapshotGuard(corporation: Corporation): Document {
  return Object.fromEntries(
    (["liquidCurrencyCode", "countryId", "userId", "ceoId", "ceoType"] as const).map((field) => [
      field,
      Object.hasOwn(corporation, field) ? corporation[field] : { $exists: false },
    ])
  );
}

/** Cash and the purchased or cancelled property commit together, including on retries. */
export async function commitSiteCashMutation(
  db: Db,
  input: {
    corporation: Corporation;
    chargeLocal: number;
    site: { insert: Document } | { filter: Document; update: Document };
    now: Date;
    record?: (transactionDb: Db) => Promise<void>;
    autopilotFoundProposalId?: string;
    newOperation?: { stateId: string; sectorType: OperatingSectorType };
  }
): Promise<boolean> {
  if (!Number.isFinite(input.chargeLocal)) throw new Error("Invalid site payment");
  try {
    return await withSessionDb(db, async (tx) => {
      const state = await gameStateCollection<{
        _id: string;
        updatedAt?: Date;
        currentTurn?: number;
        processingTargetTurn?: number | null;
      }>(tx).findOne(
        { _id: "current" },
        {
          projection: { updatedAt: 1, currentTurn: 1, processingTargetTurn: 1 },
        }
      );
      if (
        input.autopilotFoundProposalId &&
        (hasUnresolvedAutopilotTurn(state) ||
          (input.corporation.autopilot?.proposals?.found?.issuedTurn ?? Number.POSITIVE_INFINITY) >
            (state?.currentTurn ?? 0))
      )
        throw new SiteCashConflict();
      const idle = await gameStateCollection<{ _id: string }>(tx).updateOne(
        {
          _id: "current",
          // A real turn owns the economy snapshot and blocks site mutations; a
          // subhour tick (market/NPP) holds the same lock token but does not
          // snapshot sector cash, and the routes deliberately let player actions
          // through during it. Blocking here surfaced as a misleading "funds or
          // currency changed" conflict for every sector action in the tick window.
          $or: [{ isProcessing: { $ne: true } }, { processingKind: "subhour" }],
          updatedAt: state?.updatedAt ?? { $exists: false },
        },
        {
          $set: {
            updatedAt: new Date(
              Math.max(input.now.getTime(), state?.updatedAt?.getTime() ?? 0) + 1
            ),
          },
        }
      );
      if (idle.matchedCount !== 1) throw new SiteCashConflict();
      if (input.newOperation) {
        const host = await statesCollection(tx).findOne(
          { _id: input.newOperation.stateId },
          { projection: { countryId: 1 } }
        );
        if (!host?.countryId) throw new SiteCashConflict();
        if (
          await foreignOperationBlocked(tx, {
            corporationId: input.corporation._id,
            hostCountryId: host.countryId,
            sectorType: input.newOperation.sectorType,
            currentTurn: state?.currentTurn ?? 0,
            change: "new_site",
          })
        )
          throw new ForeignOperationRestricted();
      }
      const paid = await corporationsCollection<Document>(tx).updateOne(
        {
          _id: input.corporation._id,
          ...corporateCashSnapshotGuard(input.corporation),
          ...(input.newOperation ? { acquisitionSettlementId: { $exists: false } } : {}),
          ...(input.autopilotFoundProposalId
            ? {
                "autopilot.proposals.found.id": input.autopilotFoundProposalId,
                "operatorPolicy.actions.found": "ask",
                ceoVacant: { $ne: true },
                suspended: { $ne: true },
                countryOwnerId: null,
                isNationalized: { $ne: true },
                caretakerCeo: null,
                "autopilot.enabledTurn": input.corporation.autopilot?.enabledTurn,
                "autopilot.sessionId": input.corporation.autopilot?.sessionId ?? { $exists: false },
              }
            : {}),
          ...(input.chargeLocal > 0
            ? {
                liquidCapital: { $gte: input.chargeLocal },
                ...corporateDiscretionaryCashGuard(),
              }
            : {}),
        },
        {
          $inc: { liquidCapital: -input.chargeLocal },
          $set: { updatedAt: input.now },
          ...(input.autopilotFoundProposalId
            ? { $unset: { "autopilot.proposals.found": "" } }
            : {}),
        }
      );
      if (paid.matchedCount !== 1) throw new SiteCashConflict();
      if ("insert" in input.site) {
        // PLANTS-GATED: Callers supply the plants-aware founding image; this boundary only commits it with cash.
        await corporateSectorsCollection<Document>(tx).insertOne(input.site.insert);
      } else {
        const changed = await corporateSectorsCollection<Document>(tx).updateOne(
          input.site.filter,
          input.site.update
        );
        if (changed.matchedCount !== 1) throw new SiteCashConflict();
      }
      if (input.record) await input.record(tx);
      return true;
    });
  } catch (error) {
    if (error instanceof SiteCashConflict && !boundSession(db)) return false;
    throw error;
  }
}
