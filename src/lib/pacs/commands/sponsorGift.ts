import { ObjectId, type Db } from "mongodb";
import { badRequest, conflict, forbidden, notFound } from "@/lib/api/errors";
import type { Character } from "@/lib/db/types/character";
import type { PoliticalGroup } from "@/lib/db/types/politicalGroup";
import type { PoliticalParty } from "@/lib/db/types/party";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import {
  politicalGroupLedgerCollection,
  politicalGroupsCollection,
} from "@/lib/db/repositories/politicalGroups";
import { unionsCollection } from "@/lib/db/repositories/unions";
import { getSeedCurrencyCode } from "@/lib/constants/currencies";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { emitTreasuryTransaction } from "@/lib/treasury/emit";
import { resolveOwnedUnion } from "@/lib/unions/commands/unionActions";
import { findPoliticalGroup } from "../access";
import { loadCountryPacContributionLaw } from "../contributionLaws";
import { makePoliticalLedgerEntry } from "../ledger";
import { loadPacPriceContext, pacLocalPerAnchor } from "../pricing";
import { anchorToLocalAmount, pacRulesForCountry } from "../rules/config";
import { PAC_CONTRIBUTION_CYCLE_TURNS } from "../rules/contributionLaws";

type Actor = Pick<Character, "_id" | "name">;
type GiftParty = Pick<PoliticalParty, "_id" | "name" | "sequentialId" | "countryId">;

/** What national law still lets this sponsor give its PAC in the current cycle. */
export async function checkSponsorGift(
  db: Db,
  group: PoliticalGroup,
  sponsorId: ObjectId,
  amount: number,
  turn: number
): Promise<void> {
  if (!pacRulesForCountry(group.countryId).enabled) {
    throw forbidden("Political groups are not enabled in this country.");
  }
  if (!Number.isInteger(amount) || amount <= 0) {
    throw badRequest("Enter a whole positive amount.");
  }
  const [law, pricing] = await Promise.all([
    loadCountryPacContributionLaw(db, group.countryId),
    loadPacPriceContext(db),
  ]);
  const rate = pacLocalPerAnchor(pricing, group.countryId);
  const min = anchorToLocalAmount(law.minContributionAnchor, rate);
  const max = anchorToLocalAmount(law.maxContributionAnchor, rate);
  if (amount < min || amount > max) {
    throw badRequest(`National law allows gifts of ${min} to ${max} in local currency.`);
  }
  if (law.perCycleContributionCapAnchor == null) return;
  const cap = anchorToLocalAmount(law.perCycleContributionCapAnchor, rate);
  const recent = await politicalGroupLedgerCollection(db)
    .find(
      {
        groupId: group._id,
        type: "sponsor_gift",
        actorId: sponsorId,
        turn: { $gte: Math.max(0, turn - PAC_CONTRIBUTION_CYCLE_TURNS + 1) },
      },
      { projection: { amount: 1 } }
    )
    .toArray();
  const left = Math.max(0, cap - recent.reduce((sum, row) => sum + row.amount, 0));
  if (amount > left) throw badRequest(`National law leaves ${left} to give in this cycle.`);
}

/**
 * Credit the PAC. The gift never joins `unallocatedReceipts`, the pool paid out
 * to members: a party could otherwise pay its own people past the payout cap.
 */
async function creditGroup(
  db: Db,
  group: PoliticalGroup,
  sponsor: { kind: "party" | "union"; id: ObjectId; name: string },
  amount: number,
  turn: number,
  now: Date
): Promise<void> {
  const credited = await politicalGroupsCollection(db).updateOne(
    { _id: group._id },
    { $inc: { treasury: amount }, $set: { updatedAt: now } }
  );
  if (credited.matchedCount !== 1) throw notFound("Political group not found");
  await politicalGroupLedgerCollection(db).insertOne(
    makePoliticalLedgerEntry({
      groupId: group._id,
      countryId: group.countryId,
      turn,
      createdAt: now,
      type: "sponsor_gift",
      direction: "credit",
      amount,
      actorKind: sponsor.kind,
      actorId: sponsor.id,
      actorName: sponsor.name,
      memo:
        sponsor.kind === "party" ? "Gift from the party treasury" : "Gift from the union treasury",
    })
  );
}

/** Caller holds the turn fence and a transaction, and has settled who may sign. */
export async function givePartyFundsToPac(
  db: Db,
  input: {
    party: GiftParty;
    groupId: ObjectId;
    amount: number;
    actor: Actor;
    turn: number;
    preset?: string;
  }
): Promise<PoliticalGroup> {
  const { party, amount, turn, actor } = input;
  const group = await findPoliticalGroup(db, input.groupId);
  if (
    group.kind !== "party" ||
    group.countryId !== party.countryId ||
    Number(group.sponsorPartyId) !== party.sequentialId
  ) {
    throw forbidden("A party can only fund its own PAC.");
  }
  await checkSponsorGift(db, group, party._id, amount, turn);
  const now = new Date();
  const debited = await politicalPartiesCollection(db).updateOne(
    { _id: party._id, treasury: { $gte: amount }, isDefunct: { $ne: true } },
    { $inc: { treasury: -amount }, $set: { updatedAt: now } }
  );
  if (debited.modifiedCount !== 1) throw conflict("The party treasury cannot cover that gift.");
  await creditGroup(
    db,
    group,
    { kind: "party", id: party._id, name: party.name },
    amount,
    turn,
    now
  );
  await emitTreasuryTransaction({
    db,
    countryId: party.countryId,
    partyId: String(party.sequentialId),
    holderType: "party",
    holderId: String(party.sequentialId),
    category: "transfers",
    direction: "debit",
    amount,
    memo: `Gift to ${group.name}`,
    counterparty: { type: "system", id: group._id.toString(), label: group.name },
    initiatedBy: { type: "character", id: actor._id.toString(), label: actor.name },
    turn,
    now,
    currencyCode: getSeedCurrencyCode(party.countryId, input.preset ?? DEFAULT_SEED_PRESET),
  });
  return group;
}

/** Caller holds the turn fence and a transaction. */
export async function giveUnionFundsToPac(
  db: Db,
  input: { group: PoliticalGroup; amount: number; actor: Character; turn: number }
): Promise<void> {
  const { group, amount, turn } = input;
  if (group.kind !== "union" || !group.sponsorUnionId) {
    throw forbidden("A union can only fund its own PAC.");
  }
  const owned = await resolveOwnedUnion(db, input.actor, group.sponsorUnionId.toString());
  if (!owned.ok) throw forbidden(owned.error);
  const { union } = owned;
  await checkSponsorGift(db, group, union._id, amount, turn);
  const now = new Date();
  const debited = await unionsCollection(db).updateOne(
    { _id: union._id, treasury: { $gte: amount } },
    { $inc: { treasury: -amount }, $set: { updatedAt: now } }
  );
  if (debited.modifiedCount !== 1) throw conflict("The union treasury cannot cover that gift.");
  await creditGroup(
    db,
    group,
    { kind: "union", id: union._id, name: union.name },
    amount,
    turn,
    now
  );
}
