/**
 * Regional-ratification pipeline for `upper_chamber_reform` constitutional
 * amendments. Mirrors the US presidential-amendment flow
 * (`countries/us/elections/presidentialRatification.ts`): once the national
 * legislature passes the bill by the constitutional supermajority, one state /
 * provincial bill opens per eligible region for a 24-turn window, and the
 * amendment is ratified when the country's ratification formula is met.
 */
import { openPresidentialRatification } from "@/lib/countries/us/elections/presidentialRatification";
import type { Db, Filter } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { MS_PER_TURN } from "@/lib/constants/turnTime";
import { loadUsPoliticalStateIds } from "@/lib/countries/us/politicalHome";
import { billsCollection } from "@/lib/db/repositories/bills";
import { updateCountryState } from "@/lib/countryState";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { statesCollection } from "@/lib/db/repositories/states";
import type { Bill, UpperChamberReformProvision } from "@/lib/db/types/legislation";
import type { StateBill } from "@/lib/db/types/stateBill";
import { createSystemNewsPost } from "@/lib/news";
import { logger } from "@/lib/observability/logger";
import { recordCountryEvent } from "@/lib/turn/history/recordCountryEvent";
import { notifySponsor } from "@/lib/turn/billLifecycle/lifecycleHelpers";
import {
  CA_PROVINCE_IDS,
  apportionUpperChamberSeats,
  assessRegionalRatification,
  ratificationModelForCountry,
  type RegionalRatificationModel,
  type RegionalRatificationVote,
  type UpperChamberReformConfig,
} from "./upperChamberAmendment";

export const UPPER_CHAMBER_RATIFICATION_TURNS = 24;

export interface RatificationRegion {
  id: string;
  population: number;
}

export interface RatificationRegionSet {
  model: RegionalRatificationModel;
  regions: RatificationRegion[];
}

/** Load the regions eligible to ratify an amendment for one country. */
export async function loadRatificationRegions(
  db: Db,
  countryId: CountryId
): Promise<RatificationRegionSet> {
  const model = ratificationModelForCountry(countryId);
  if (model === "us_states") {
    const { politicalIds } = await loadUsPoliticalStateIds(db);
    const ids = [...politicalIds].sort();
    const docs = await statesCollection(db)
      .find({ _id: { $in: ids } }, { projection: { _id: 1, population: 1 } })
      .toArray();
    const populations = new Map(docs.map((doc) => [doc._id, doc.population ?? 0]));
    return {
      model,
      regions: ids.map((id) => ({ id, population: populations.get(id) ?? 0 })),
    };
  }
  if (model === "ca_provinces") {
    const docs = await statesCollection(db)
      .find({ _id: { $in: [...CA_PROVINCE_IDS] } }, { projection: { _id: 1, population: 1 } })
      .toArray();
    const populations = new Map(docs.map((doc) => [doc._id, doc.population ?? 0]));
    return {
      model,
      regions: CA_PROVINCE_IDS.filter((id) => populations.has(id)).map((id) => ({
        id,
        population: populations.get(id) ?? 0,
      })),
    };
  }
  const docs = await statesCollection(db)
    .find({ countryId }, { projection: { _id: 1, population: 1 } })
    .toArray();
  return {
    model,
    regions: docs
      .filter((doc) => {
        const id = doc._id.toLowerCase();
        return !id.endsWith("_national") && id !== countryId.toLowerCase();
      })
      .map((doc) => ({ id: doc._id, population: doc.population ?? 0 }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

function findUpperChamberProvision(bill: Bill): UpperChamberReformProvision | undefined {
  return bill.provisions?.find(
    (provision): provision is UpperChamberReformProvision =>
      provision.type === "upper_chamber_reform"
  );
}

/**
 * Called inside the same transaction that certifies the final national chamber
 * vote. Sets the bill to `ratifying` and opens one ratification bill per
 * eligible region.
 */
/** Open regional ratification after a passed chamber stage, for US or upper-chamber amendments. */
export async function openForPassedBill(
  db: Db,
  bill: Bill,
  claimRevision: Record<string, unknown>,
  fields: Record<string, unknown>,
  turn: number,
  now: Date
): Promise<boolean> {
  const filter = { _id: bill._id, status: bill.status, ...claimRevision } as Filter<Bill>;
  if (bill.usPresidentialAmendment) {
    return openPresidentialRatification(db, bill, filter, fields, turn, now);
  }
  return openUpperChamberAmendmentRatification(db, bill, filter, fields, turn, now);
}

/** True when this chamber vote stage is the last national chamber before ratification. */
export function isFinalAmendmentStage(
  stages: ReadonlyArray<{ kind?: string; voteField?: string }>,
  voteField: string | undefined
): boolean {
  return (
    voteField === "otherChamberVotes" ||
    !stages.some((s) => s.kind === "chamberVote" && s.voteField === "otherChamberVotes")
  );
}

export async function openUpperChamberAmendmentRatification(
  db: Db,
  bill: Bill,
  filter: Filter<Bill>,
  voteFields: Record<string, unknown>,
  turn: number,
  now: Date
): Promise<boolean> {
  const provision = findUpperChamberProvision(bill);
  if (!provision) return false;
  const countryId = (bill.countryId ?? "US") as CountryId;
  const { regions } = await loadRatificationRegions(db, countryId);
  if (regions.length === 0) throw new Error("Cannot ratify without eligible regions");

  const stateIds = regions.map((region) => region.id);
  const votingEndsOnTurn = turn + UPPER_CHAMBER_RATIFICATION_TURNS;
  const result = await billsCollection(db).updateOne(filter, {
    $set: {
      ...voteFields,
      status: "ratifying",
      passedOtherChamberAt: now,
      updatedAt: now,
      "upperChamberAmendment.config": provision.config,
      "upperChamberAmendment.ratification": { stateIds, votingEndsOnTurn, votes: {} },
    },
  });
  if (result.modifiedCount === 0) return false;

  await stateBillsCollection<Omit<StateBill, "_id">>(db).insertMany(
    stateIds.map((stateId) => ({
      countryId,
      stateId,
      upperChamberAmendmentId: bill._id,
      title: `Ratification: ${bill.title}`,
      summary: bill.summary,
      sponsorId: null,
      sponsorName: "National legislature",
      status: "active",
      votesFor: 0,
      votesAgainst: 0,
      votesAbstain: 0,
      votes: {},
      proposedAt: now,
      votingStartedAt: now,
      votingEndsAt: new Date(now.getTime() + UPPER_CHAMBER_RATIFICATION_TURNS * MS_PER_TURN),
      votingEndsOnTurn,
      createdAt: now,
      updatedAt: now,
    }))
  );
  return true;
}

/**
 * Called inside each ratification state bill's resolution transaction. Records
 * the region's decision and, once the formula decides, transitions the
 * amendment bill to `ratified` or `failed` and enacts the settlement.
 */
export async function recordUpperChamberAmendmentRatificationVote(
  db: Db,
  stateBill: StateBill,
  vote: RegionalRatificationVote,
  turn: number,
  now: Date
): Promise<void> {
  if (!stateBill.upperChamberAmendmentId) return;
  const votePath = `upperChamberAmendment.ratification.votes.${stateBill.stateId}`;
  const proposal = await billsCollection(db).findOneAndUpdate(
    {
      _id: stateBill.upperChamberAmendmentId,
      status: { $in: ["ratifying", "ratified", "failed"] },
      "upperChamberAmendment.ratification.stateIds": stateBill.stateId,
      [votePath]: { $exists: false },
    },
    { $set: { [votePath]: vote, updatedAt: now } },
    { returnDocument: "after" }
  );
  const amendment = proposal?.upperChamberAmendment;
  const ratification = amendment?.ratification;
  if (proposal?.status !== "ratifying" || !amendment || !ratification) return;

  const countryId = (proposal.countryId ?? "US") as CountryId;
  const { model, regions } = await loadRatificationRegions(db, countryId);
  const populations = new Map(regions.map((region) => [region.id, region.population]));
  const eligible = ratification.stateIds.map((id) => ({
    id,
    population: populations.get(id) ?? 0,
  }));
  const decision = assessRegionalRatification(model, eligible, ratification.votes);
  if (decision.status === "pending") return;

  const flipped = await billsCollection(db).updateOne(
    { _id: proposal._id, status: "ratifying" },
    {
      $set: {
        status: decision.status,
        "upperChamberAmendment.ratification.decidedTurn": turn,
        updatedAt: now,
      },
    }
  );
  if (flipped.modifiedCount !== 1) return;

  if (decision.status === "ratified") {
    await applyUpperChamberReformAtRatification(
      db,
      proposal,
      amendment.config,
      countryId,
      eligible,
      turn
    );
  }
  await notifySponsor(db, proposal, decision.status);
}

/**
 * Apply a ratified upper-chamber amendment: apportion the chamber's seats to
 * the chosen regions and record the constitutional settlement on the country.
 */
export async function applyUpperChamberReformAtRatification(
  db: Db,
  bill: Pick<Bill, "_id" | "title">,
  config: UpperChamberReformConfig,
  countryId: CountryId,
  regions: RatificationRegion[],
  turn: number
): Promise<void> {
  const totalSeats = COUNTRY_CONFIGS[countryId]?.legislature?.upperChamber?.seats ?? 0;
  const regionSeats =
    totalSeats > 0 ? apportionUpperChamberSeats(regions, totalSeats, config.seatAllocation) : {};
  const settlement = {
    config,
    regionSeats,
    totalSeats,
    ratifiedTurn: turn,
    billId: bill._id.toString(),
    title: bill.title,
  };
  await updateCountryState(db, countryId, { upperChamberReform: settlement });
  const countryName = COUNTRY_CONFIGS[countryId]?.name ?? countryId;
  await recordCountryEvent(db, {
    countryId,
    turn,
    eventType: "regime_escalation",
    title: `${countryName} ratifies the reform of its upper chamber`,
    details: {
      subtype: "upper_chamber_reform",
      electoralSystem: config.electoralSystem,
      seatAllocation: config.seatAllocation,
      termYears: config.termYears,
      classCount: config.classCount,
      deadlockMode: config.deadlockMode,
      totalSeats,
      billId: bill._id.toString(),
    },
  }).catch((err) => logger.error("upperChamberReform", "History write failed", err, { countryId }));
  await createSystemNewsPost(
    `${countryName} ratified a constitutional amendment reforming its upper chamber: ${totalSeats} seats, ${config.electoralSystem === "fptp" ? "first past the post" : "proportional"} elections, ${config.termYears}-year terms.`,
    "legislation"
  ).catch((err) => logger.error("upperChamberReform", "News post failed", err, { countryId }));
}
