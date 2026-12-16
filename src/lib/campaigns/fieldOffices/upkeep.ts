import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import type { AnyBulkWriteOperation, Db, ObjectId } from "mongodb";
import {
  campaignAnchorToLocal,
  loadCampaignCurrencyRates,
  loadCampaignPriceLevel,
} from "@/lib/campaigns/campaignCurrency";
import { isCampaignEligibleElection } from "@/lib/campaigns/isCampaignEligible";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import type { Campaign } from "@/lib/db/types/campaign";
import type { CampaignFieldOffice } from "@/lib/db/types/campaignFieldOffice";
import { getFieldOfficeCostAnchor, getFieldOfficeRules } from "./rules";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { campaignFieldOfficesCollection } from "@/lib/db/repositories/campaignFieldOffices";

export interface FieldOfficeUpkeepResult {
  campaignsCharged: number;
  officesClosedInsolvent: number;
  officesSwept: number;
}

/**
 * Per-turn field-office upkeep, run after the campaign turn so income is in.
 * Sweeps offices whose campaign is gone or race inactive; closes newest
 * offices first when a campaign cannot pay; rewrites fieldOfficeCount from
 * surviving rows to heal any drift.
 */
export async function processFieldOfficeUpkeep(
  db: Db,
  turn?: number
): Promise<FieldOfficeUpkeepResult> {
  return withTurnValueSettlement(
    db,
    "campaign-field-office-upkeep",
    turn ?? (await getCurrentTurn(db)),
    processFieldOfficeUpkeepWork
  );
}

async function processFieldOfficeUpkeepWork(db: Db): Promise<FieldOfficeUpkeepResult> {
  const result: FieldOfficeUpkeepResult = {
    campaignsCharged: 0,
    officesClosedInsolvent: 0,
    officesSwept: 0,
  };
  const officesCol = campaignFieldOfficesCollection<CampaignFieldOffice>(db);
  const offices = await officesCol
    .find({}, { projection: { campaignId: 1, electionId: 1, openedTurn: 1, createdAt: 1 } })
    .toArray();
  if (offices.length === 0) return result;

  const campaignIds = [
    ...new Map(offices.map((o) => [o.campaignId.toString(), o.campaignId])).values(),
  ];
  const electionIds = [
    ...new Map(offices.map((o) => [o.electionId.toString(), o.electionId])).values(),
  ];
  const [campaigns, elections, rates, priceLevel, preset] = await Promise.all([
    campaignsCollection(db)
      .find({ _id: { $in: campaignIds } }, { projection: { funds: 1, status: 1 } })
      .toArray(),
    electionsCollection(db)
      .find(
        { _id: { $in: electionIds } },
        { projection: { status: 1, countryId: 1, electionType: 1, russianPresidentialRound: 1 } }
      )
      .toArray(),
    loadCampaignCurrencyRates(db),
    loadCampaignPriceLevel(db),
    getGameStatePresetOrDefault(db),
  ]);
  const campaignById = new Map(campaigns.map((c) => [c._id.toString(), c]));
  const electionById = new Map(elections.map((e) => [e._id.toString(), e]));

  const sweep: ObjectId[] = [];
  const byCampaign = new Map<string, CampaignFieldOffice[]>();
  for (const office of offices) {
    const campaign = campaignById.get(office.campaignId.toString());
    const election = electionById.get(office.electionId.toString());
    // Offices left in a race Campaign Manager no longer covers (down-ballot
    // races opened before it became presidential-only) are swept, not charged.
    if (
      !campaign ||
      campaign.status === "archived" ||
      election?.status !== "active" ||
      !isCampaignEligibleElection(election)
    ) {
      sweep.push(office._id);
      continue;
    }
    const list = byCampaign.get(office.campaignId.toString());
    if (list) list.push(office);
    else byCampaign.set(office.campaignId.toString(), [office]);
  }
  if (sweep.length > 0) {
    const res = await officesCol.deleteMany({ _id: { $in: sweep } });
    result.officesSwept = res.deletedCount;
  }

  const close: ObjectId[] = [];
  const campaignOps: AnyBulkWriteOperation<Campaign>[] = [];
  for (const [campaignKey, list] of byCampaign) {
    const campaign = campaignById.get(campaignKey)!;
    const election = electionById.get(list[0].electionId.toString())!;
    const rules = getFieldOfficeRules(election.countryId);
    if (!rules) {
      close.push(...list.map((o) => o._id));
      campaignOps.push({
        updateOne: { filter: { _id: campaign._id }, update: { $set: { fieldOfficeCount: 0 } } },
      });
      continue;
    }
    const perOffice = campaignAnchorToLocal(
      getFieldOfficeCostAnchor(rules).upkeep * priceLevel,
      election.countryId,
      rates,
      preset
    );
    // Oldest first, so trimming from the end drops the newest.
    list.sort((a, b) => a.openedTurn - b.openedTurn || +a.createdAt - +b.createdAt);
    let keep = list.length;
    const funds = Math.max(0, campaign.funds ?? 0);
    while (keep > 0 && keep * perOffice > funds) keep--;
    for (const office of list.slice(keep)) close.push(office._id);
    result.officesClosedInsolvent += list.length - keep;

    const charge = keep * perOffice;
    campaignOps.push({
      updateOne: {
        filter: { _id: campaign._id },
        update: {
          $inc: { funds: -charge, totalFundsSpent: charge, spendThisTurn: charge },
          $set: { fieldOfficeCount: keep },
        },
      },
    });
    if (charge > 0) result.campaignsCharged++;
  }

  if (close.length > 0) await officesCol.deleteMany({ _id: { $in: close } });
  if (campaignOps.length > 0) {
    await campaignsCollection(db).bulkWrite(campaignOps, { ordered: false });
  }
  return result;
}
