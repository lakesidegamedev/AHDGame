import type { ClientSession, Db } from "mongodb";
import { bargainingCampaignsCollection } from "@/lib/db/repositories/bargainingCampaigns";
import { collectiveAgreementsCollection } from "@/lib/db/repositories/collectiveAgreements";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { runWithDbSession } from "@/lib/db/sessionDb";
import type { BargainingCampaign, CollectiveAgreement } from "@/lib/db/types/union";
import { settleBargainingCampaign } from "@/lib/unions/bargaining";
import type { UnionActionResult } from "./unionActions";

export function campaignResult(
  campaign: BargainingCampaign
): Extract<UnionActionResult, { ok: true }> {
  return {
    ok: true,
    status: 200,
    campaignId: campaign._id.toString(),
    campaignStatus: campaign.status,
    currentOffer: campaign.currentOffer,
  };
}

/**
 * Put shop-floor expectations back where they were before this campaign forced
 * them up. Escalation raises `workerExpectationIndex` above the strike trigger
 * to start a strike on demand; left in place after the campaign ends, that one
 * payment buys a local that re-strikes on its own after every cooldown, for
 * free, forever.
 */
export async function restoreEscalationExpectations(
  db: Db,
  campaign: Pick<BargainingCampaign, "escalationExpectations">,
  session?: ClientSession
): Promise<number> {
  const recorded = campaign.escalationExpectations ?? [];
  if (recorded.length === 0) return 0;
  const result = await corporateSectorsCollection(db).bulkWrite(
    recorded.map((entry) => ({
      updateOne: {
        filter: { _id: entry.sectorId },
        update:
          entry.previousExpectationIndex == null
            ? { $unset: { workerExpectationIndex: "" } }
            : { $set: { workerExpectationIndex: entry.previousExpectationIndex } },
      },
    })),
    { session }
  );
  return result.modifiedCount;
}

export async function persistSettlementOutcome(
  db: Db,
  campaign: BargainingCampaign,
  settled: {
    campaign: BargainingCampaign;
    agreement: CollectiveAgreement;
  },
  currentTurn: number
): Promise<UnionActionResult> {
  const claimCampaign = async (session?: ClientSession) => {
    const result = await bargainingCampaignsCollection(db).updateOne(
      {
        _id: campaign._id,
        status: campaign.status,
        "currentOffer.revision": campaign.currentOffer.revision,
        ...(campaign.mediation && { "mediation.updatedAt": campaign.mediation.updatedAt }),
      },
      {
        $set: {
          status: "settled",
          settledAgreementId: settled.agreement._id,
          endedAtTurn: currentTurn,
          lastActionTurn: currentTurn,
          updatedAt: settled.campaign.updatedAt,
          ...(settled.campaign.mediation && { mediation: settled.campaign.mediation }),
        },
      },
      { session }
    );
    if (result.modifiedCount === 0) throw new Error("CAMPAIGN_CHANGED");
  };
  const insertAgreement = (session?: ClientSession) =>
    collectiveAgreementsCollection(db).insertOne(settled.agreement, { session });
  // The agreement is the wage floor; it is NOT written into `sector.wageLevel`.
  // Writing it there makes the raise permanent, because nothing lowers the
  // field again when the agreement expires - the union would ratchet pay up
  // one campaign at a time and the term length would mean nothing. The
  // corporation turn applies the floor on top of the employer's own wage level
  // for exactly as long as the agreement is active.

  try {
    await runWithDbSession(db, async (session) => {
      await claimCampaign(session);
      await insertAgreement(session);
      await restoreEscalationExpectations(db, campaign, session);
    });
  } catch (error) {
    if (error instanceof Error && error.message === "CAMPAIGN_CHANGED") {
      return { ok: false, status: 409, error: "Campaign state changed. Reload and try again." };
    }
    throw error;
  }
  return {
    ...campaignResult(settled.campaign),
    agreementId: settled.agreement._id.toString(),
    expiresAtTurn: settled.agreement.expiresAtTurn,
  };
}

export async function persistBargainingSettlement(
  db: Db,
  campaign: BargainingCampaign,
  acceptedBy: "union" | "employer",
  currentTurn: number
): Promise<UnionActionResult> {
  const settled = settleBargainingCampaign({
    campaign,
    acceptedBy,
    currentTurn,
    now: new Date(),
  });
  if (!settled.ok) return { ...settled, status: 400 };
  return persistSettlementOutcome(db, campaign, settled, currentTurn);
}
