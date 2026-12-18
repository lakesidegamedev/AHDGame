import { ObjectId, type Db, type Filter } from "mongodb";
import { badRequest, conflict, forbidden, notFound } from "@/lib/api/errors";
import {
  COUNTRY_CONFIGS,
  getSubNationalLegislatureKey,
  type CountryId,
} from "@/lib/constants/countries";
import { northernIrelandAssemblyAllows } from "@/lib/countries/uk/northernIreland/service";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { governorOfficeStateCollection } from "@/lib/db/repositories/governorOfficeState";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { nppVotePredictionsCollection } from "@/lib/db/repositories/nppVotePredictions";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { GovernorBillOutreach, StateBill } from "@/lib/db/types/stateBill";
import type { GovernorOutreachView } from "@/lib/legislature/dto/stateBillDetail";
import { isVotingDeadlinePassed } from "@/lib/legislature/billVotingWindow";
import { NPP_ENGINE_6_LEVEL } from "@/lib/nppAutonomy/engineVersion";
import { nppAutonomyAtLeast } from "@/lib/nppAutonomy/featureFlag";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { buildEmbeddedVoteTallyUpdate } from "@/lib/votes/embeddedVoteTally";
import { getCurrentOfficeHolder, getOfficeState } from "../queries";
import {
  GOVERNOR_OUTREACH_COST,
  governorOutreachChance,
  isIndependentGovernorParty,
  type OutreachDirection,
} from "./rules/outreach";

function canUseOutreach(bill: StateBill): boolean {
  return bill.status === "active" && !bill.redistricting && !bill.usPresidentialAmendmentId;
}

function localNppLegislators(countryId: CountryId, state: string): Filter<ElectedOfficial> {
  return {
    countryId,
    state,
    officeType: getSubNationalLegislatureKey(countryId),
    isNPP: true,
    characterId: null,
  };
}

async function canGovernorReachOut(
  db: Db,
  countryId: CountryId,
  stateId: string,
  character: { _id: ObjectId; party?: string | null }
): Promise<boolean> {
  if (!isIndependentGovernorParty(character.party)) return false;
  const holder = await getCurrentOfficeHolder(db, countryId, stateId);
  return (
    holder?.characterId?.equals(character._id) === true &&
    (await nppAutonomyAtLeast(db, countryId, NPP_ENGINE_6_LEVEL))
  );
}

export async function getGovernorOutreachOptions(
  db: Db,
  countryId: CountryId,
  bill: StateBill,
  character: { _id: ObjectId; party?: string | null } | null
): Promise<GovernorOutreachView | undefined> {
  if (
    !character ||
    bill.governorOutreach ||
    !canUseOutreach(bill) ||
    (bill.countryId ?? COUNTRY_CONFIGS.US.id) !== countryId ||
    !(await canGovernorReachOut(db, countryId, bill.stateId, character))
  ) {
    return;
  }
  if (!(await northernIrelandAssemblyAllows(db, countryId, bill.stateId))) return;
  const offices = await electedOfficialsCollection(db)
    .find(localNppLegislators(countryId, bill.stateId), { projection: { nppId: 1 } })
    .toArray();
  const ids = offices.flatMap(({ nppId }) => (nppId ? [nppId] : []));
  if (!ids.length) return;
  const npps = await nppsCollection(db)
    .find(
      { _id: { $in: ids }, isTechnocrat: { $ne: true } },
      { projection: { name: 1, personality: 1 }, sort: { name: 1, _id: 1 } }
    )
    .toArray();
  if (!npps.length) return;
  const office = await getOfficeState(db, countryId, bill.stateId);
  return {
    cost: GOVERNOR_OUTREACH_COST,
    availableActions: office?.gubernatorialActions ?? 0,
    candidates: npps.map((candidate) => ({
      id: candidate._id.toHexString(),
      name: candidate.name,
      chance: governorOutreachChance(candidate.personality),
      vote: bill.votes?.[`npp_${candidate._id}`] ?? null,
    })),
  };
}

export async function contactLegislatorOnStateBill(
  db: Db,
  input: {
    countryId: CountryId;
    stateId: string;
    billId: ObjectId;
    governorId: ObjectId;
    nppId: ObjectId;
    direction: OutreachDirection;
    roll: number;
    now: Date;
  }
): Promise<GovernorBillOutreach> {
  const { countryId, billId, governorId, nppId, direction, roll, now } = input;
  const stateId = input.stateId.toUpperCase();
  const character = await charactersCollection(db).findOne(
    { _id: governorId, countryId },
    { projection: { party: 1, name: 1 } }
  );
  if (!character || !(await canGovernorReachOut(db, countryId, stateId, character))) {
    throw forbidden("Only the independent regional executive can use bill outreach.");
  }
  if (!(await northernIrelandAssemblyAllows(db, countryId, stateId))) {
    throw forbidden("Legislative activity is suspended in this region.");
  }

  const bills = stateBillsCollection(db);
  const bill = await bills.findOne({
    _id: billId,
    stateId,
    ...(countryId === COUNTRY_CONFIGS.US.id
      ? { $or: [{ countryId }, { countryId: { $exists: false } }] }
      : { countryId }),
  });
  if (!bill) throw notFound("Bill not found in this region.");
  if (bill.governorOutreach) {
    const attempt = bill.governorOutreach;
    if (
      attempt.governorId.equals(governorId) &&
      attempt.nppId.equals(nppId) &&
      attempt.direction === direction
    ) {
      return attempt;
    }
    throw conflict("The governor's office has already tried outreach on this bill.");
  }
  const turn = await getCurrentTurn(db);
  if (
    !canUseOutreach(bill) ||
    isVotingDeadlinePassed(bill.votingEndsAt, now, bill.votingEndsOnTurn, turn)
  ) {
    throw conflict("Outreach is available while an ordinary bill is open for voting.");
  }

  const seat = await electedOfficialsCollection(db).findOne(
    { ...localNppLegislators(countryId, stateId), nppId },
    { projection: { seatsHeld: 1 } }
  );
  const target = await nppsCollection(db).findOne(
    { _id: nppId, isTechnocrat: { $ne: true } },
    { projection: { name: 1, personality: 1 } }
  );
  if (!seat || !target)
    throw notFound("This NPP does not hold a seat in the region's legislature.");
  const key = `npp_${nppId}`;
  if (bill.votes?.[key] === direction) {
    throw badRequest("This legislator already votes that way.");
  }

  const spend = await governorOfficeStateCollection(db).updateOne(
    { countryId, stateId, gubernatorialActions: { $gte: GOVERNOR_OUTREACH_COST } },
    { $inc: { gubernatorialActions: -GOVERNOR_OUTREACH_COST }, $set: { updatedAt: now } }
  );
  if (!spend.modifiedCount)
    throw badRequest(`The governor’s office needs ${GOVERNOR_OUTREACH_COST} action points.`);

  const chance = governorOutreachChance(target.personality);
  const attempt: GovernorBillOutreach = {
    governorId,
    governorName: character.name,
    nppId,
    nppName: target.name,
    direction,
    chance,
    persuaded: roll <= chance,
    turn,
  };
  const tally = attempt.persuaded
    ? buildEmbeddedVoteTallyUpdate<"for" | "against" | "abstain">({
        voteField: "votes",
        voteKey: key,
        vote: direction,
        tallyFieldByVote: { for: "votesFor", against: "votesAgainst", abstain: "votesAbstain" },
        updatedAt: now,
        weight: seat.seatsHeld ?? 1,
      })
    : [];
  const updated = await bills.updateOne(
    { _id: billId, status: "active", governorOutreach: { $exists: false } },
    [...tally, { $set: { governorOutreach: { $literal: attempt }, updatedAt: now } }]
  );
  if (!updated.modifiedCount) throw conflict("The bill changed before outreach could be recorded.");
  if (attempt.persuaded) {
    await nppVotePredictionsCollection(db).updateOne(
      { stateBillId: billId, nppId },
      { $set: { resolvedVote: direction, governorOutreachTurn: turn, updatedAt: now } }
    );
  }
  return attempt;
}
