/**
 * Bulgaria's 1991 constitution opens a normal parliamentary bill after
 * its date. Only its bound enacted vote authorizes the later Parliament
 * for later campaigns; full constituent membership is required.
 */
import { ObjectId, type AnyBulkWriteOperation, type ClientSession, type Db } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { Election } from "@/lib/db/types/election";
import type { GameState } from "@/lib/db/types/gameState";
import type { Bill } from "@/lib/db/types/legislation";
import { runRequiredTransaction } from "@/lib/db/runRequiredTransaction";
import { TALLY_WITH_LATEST_SNAPSHOT_ONLY } from "@/lib/elections/engine/tallyProjections";
import { calendarTurn, turnToGameMonth } from "@/lib/utils/gameDate";
import {
  passesBgConstitution1991,
  bg1991DecisionAvailability,
  bg1991ConstituentDisposition,
  type Bg1991ConstituentDisposition,
} from "./rules/constitutionalDecision1991";

import { BG_ORDINARY_ASSEMBLY_SEATS } from "./rules/assemblyTransition";
import {
  loadBg1991Initiative,
  loadBg1991Initiatives,
  signBg1991Initiative,
} from "./constitutionalInitiative1991";
import { type BgFoundingAssemblyRecord } from "./foundingCount1990";
import {
  planBg1991AssemblyClock,
  bgGrandAssemblyRegularAnchor,
  bgFoundingMandateTermAnchor,
} from "./rules/assemblyClock1991";
import { turnToWallClock } from "@/lib/elections/canonicalCycle";
import { canRebindBg1991PrimaryCohort } from "./rules/primaryHandover1991";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import type { Document } from "mongodb";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { billsCollection } from "@/lib/db/repositories/bills";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { countryStateCollection } from "@/lib/db/repositories/countryState";
import { bgFoundingAssemblyCountsCollection } from "@/lib/db/repositories/bgFoundingAssemblyCounts";
import { bg1991ConstitutionalProposalsCollection } from "@/lib/db/repositories/bg1991ConstitutionalProposals";

export const BG_1991_PROPOSALS_COLLECTION = "bg1991ConstitutionalProposals";
const ID = "1991-default:bg-constitutional:constitution1991";
type Calendar = Pick<GameState, "preset" | "preIteration" | "preIterationTurns">;
export interface Bg1991ConstitutionalProposal {
  _id: string;
  billId: ObjectId;
  revision: number;
  openedOnTurn: number;
  status: "open" | "authorized";
  reason:
    | "executive_proposal"
    | "npc_government_constituent_mandate"
    | "deputy_quarter_initiative"
    | "continued_assembly_motion";
  authorizedOnTurn?: number;
  capacity: number;
  disposition?: Bg1991ConstituentDisposition;
  createdAt: Date;
}
export class Bg1991ConstitutionalConflict extends Error {}

async function availability(db: Db, game: Calendar, turn: number, session?: ClientSession) {
  const current = await gameStateCollection(db).findOne(
    { _id: "current" },
    { session, projection: { preset: 1, preIteration: 1, preIterationTurns: 1 } }
  );
  const runtime = await countryStateCollection(db).findOne(
    { _id: "BG" },
    { session, projection: { governmentType: 1 } }
  );
  const country = await countryGameStatesCollection(db).findOne(
    { _id: "BG" },
    {
      session,
      projection: {
        bgConstitution1991SinceTurn: 1,
        bgOrdinaryAssemblySinceTurn: 1,
        dissolvedTurn: 1,
      },
    }
  );
  return bg1991DecisionAvailability({
    preset: current?.preset,
    calendarTurn: calendarTurn(turn, {
      preIterationActive: current?.preIteration?.active,
      preIterationTurns: current?.preIterationTurns,
    }),
    authorizedTurn: country?.bgConstitution1991SinceTurn,
    completedTurn: country?.bgOrdinaryAssemblySinceTurn,
    hasParliament:
      country?.dissolvedTurn == null &&
      (!runtime || runtime.governmentType === "parliamentaryRepublic"),
  });
}

export async function materializeBg1991ConstitutionalProposal(input: {
  db: Db;
  session: ClientSession;
  game: Calendar;
  turn: number;
  now: Date;
  sponsor: Pick<Character, "_id" | "name"> | null;
  sponsorParty?: string;
  reason?: Bg1991ConstitutionalProposal["reason"];
  newBillId?: ObjectId;
  disposition?: Bg1991ConstituentDisposition;
}): Promise<Bg1991ConstitutionalProposal> {
  const { db, session, game, turn, now } = input;
  const disposition = bg1991ConstituentDisposition(input.disposition);
  if (
    !session.inTransaction() ||
    !Number.isSafeInteger(turn) ||
    turn < 1 ||
    !Number.isFinite(now.getTime())
  )
    throw new Error("Bulgarian electoral proposal needs a transaction, turn and time");
  const allowed = await availability(db, game, turn, session);
  if (!allowed.available) throw new Bg1991ConstitutionalConflict(allowed.reason);
  const proposals = bg1991ConstitutionalProposalsCollection<Bg1991ConstitutionalProposal>(db);
  const prior = await proposals.findOne({ _id: ID }, { session });
  if (prior) {
    if (!Number.isSafeInteger(prior.revision) || prior.revision < 1)
      throw new Bg1991ConstitutionalConflict("Invalid electoral proposal revision");
    const bill = await billsCollection(db).findOne(
      { _id: prior.billId },
      {
        session,
        projection: {
          countryId: 1,
          status: 1,
          bulgarianConstitutionalMandate: 1,
          "voteSnapshot.resolvedAtTurn": 1,
        },
      }
    );
    if (
      !bill ||
      bill.countryId !== "BG" ||
      bill.bulgarianConstitutionalMandate?.proposalId !== ID ||
      bill.bulgarianConstitutionalMandate.revision !== prior.revision ||
      bill.bulgarianConstitutionalMandate.kind !== "constitution1991" ||
      bg1991ConstituentDisposition(bill.bulgarianConstitutionalMandate.disposition) !==
        bg1991ConstituentDisposition(prior.disposition)
    )
      throw new Bg1991ConstitutionalConflict("Electoral proposal no longer matches its bill");
    if (!["failed", "vetoed", "override_failed"].includes(bill.status)) {
      if (bg1991ConstituentDisposition(prior.disposition) !== disposition)
        throw new Bg1991ConstitutionalConflict(
          "The active draft has a different transitional clause"
        );
      return prior;
    }
    if (turn < prior.openedOnTurn || (bill.voteSnapshot && turn < bill.voteSnapshot.resolvedAtTurn))
      throw new Bg1991ConstitutionalConflict(
        "A revised draft cannot precede the previous decision"
      );
  }
  const regions = await statesCollection<Document>(db)
    .find({ countryId: "BG" }, { session, projection: { houseDistricts: 1 } })
    .toArray();
  const capacity = regions.reduce((n, row) => n + (row.houseDistricts ?? 0), 0);
  if (capacity !== 400)
    throw new Bg1991ConstitutionalConflict(
      "The constituent decision needs the full 400-seat Grand Assembly"
    );
  let sponsorParty = input.sponsorParty;
  if (input.reason === "deputy_quarter_initiative") {
    if (
      !input.sponsor ||
      !(await loadBg1991Initiative(db, (prior?.revision ?? 0) + 1, session, disposition))
        .canIntroduce
    )
      throw new Bg1991ConstitutionalConflict(
        "One hundred constituent deputies must endorse this draft"
      );
    const deputy = await electedOfficialsCollection<Document>(db).findOne(
      {
        countryId: "BG",
        characterId: input.sponsor._id,
        officeType: "assemblyDeputy",
        seatsHeld: { $ne: 0 },
      },
      { session, projection: { _id: 1, party: 1 } }
    );
    if (!deputy)
      throw new Bg1991ConstitutionalConflict(
        "A seated constituent deputy must introduce the collective draft"
      );
    sponsorParty = typeof deputy.party === "string" ? deputy.party : undefined;
  } else if (input.reason === "npc_government_constituent_mandate") {
    const government = await governmentFormationsCollection(db).findOne(
      { _id: "BG" },
      { session, projection: { status: 1, pmCharacterId: 1, pmNppId: 1 } }
    );
    if (
      input.sponsor ||
      government?.status !== "formed" ||
      government.pmCharacterId ||
      !government.pmNppId
    )
      throw new Bg1991ConstitutionalConflict(
        "The current NPC government must introduce this draft"
      );
    const leader = await nppsCollection<{ _id: ObjectId; party?: string }>(db).findOne(
      { _id: government.pmNppId },
      { session, projection: { party: 1 } }
    );
    if (!leader?.party || sponsorParty !== leader.party)
      throw new Bg1991ConstitutionalConflict("The government sponsor changed before introduction");
    sponsorParty = leader.party;
  } else if (input.sponsor) {
    const office = await electedOfficialsCollection<Document>(db).findOne(
      {
        countryId: "BG",
        characterId: input.sponsor._id,
        officeType: { $in: ["primeMinister", "president"] },
      },
      { session, projection: { _id: 1 } }
    );
    if (!office)
      throw new Bg1991ConstitutionalConflict(
        "The government or President must introduce this draft"
      );
  }
  const proposal: Bg1991ConstitutionalProposal = {
    _id: ID,
    billId: input.newBillId ?? new ObjectId(),
    revision: (prior?.revision ?? 0) + 1,
    openedOnTurn: turn,
    status: "open",
    reason: input.reason ?? "executive_proposal",
    capacity,
    disposition,
    createdAt: now,
  };
  const bill: Bill = {
    _id: proposal.billId,
    countryId: "BG",
    stateId: "bg_national",
    title: "Bulgarian 1991 Constitution Decision",
    summary:
      disposition === "continue"
        ? "Adopt an alternate constitution whose transitional clause retains the existing 400 deputies as an ordinary chamber until their original four-year term ends. A later ordinary vote may dissolve it sooner. Adoption requires 267 of all 400 constituent deputies. Existing cast ballots retain their frozen rules."
        : "Adopt the constitution with immediate constituent dissolution and an election for the ordinary 240-seat National Assembly. The 400 deputies continue caretaker legislative functions until the elected chamber takes office. Adoption requires 267 votes. Existing cast ballots retain their frozen rules.",
    originChamber: "nationalAssembly",
    currentChamber: "nationalAssembly",
    sponsorId: input.sponsor?._id ?? null,
    sponsorName: input.sponsor?.name ?? "Bulgarian Government",
    ...(sponsorParty ? { sponsorParty } : {}),
    status: "proposed",
    votesFor: 0,
    votesAgainst: 0,
    votesAbstain: 0,
    votes: {},
    category: "government",
    provisions: [],
    bulgarianConstitutionalMandate: {
      proposalId: ID,
      revision: proposal.revision,
      kind: "constitution1991",
      disposition,
    },
    proposedAt: now,
    createdAt: now,
    updatedAt: now,
  };
  const claim = await proposals.updateOne(
    { _id: ID, ...(prior ? { revision: prior.revision } : {}) },
    { $set: proposal },
    { session, upsert: !prior }
  );
  if (prior && claim.matchedCount !== 1)
    throw new Bg1991ConstitutionalConflict("Electoral proposal changed");
  await billsCollection(db).insertOne(bill, { session });
  return proposal;
}

export async function openBg1991ConstitutionalProposal(
  input: Omit<Parameters<typeof materializeBg1991ConstitutionalProposal>[0], "session">
) {
  const newBillId = input.newBillId ?? new ObjectId();
  return runRequiredTransaction(
    (session) => materializeBg1991ConstitutionalProposal({ ...input, newBillId, session }),
    { client: input.db.client }
  );
}

export async function endorseBg1991ConstitutionalInitiative(
  input: Omit<Parameters<typeof materializeBg1991ConstitutionalProposal>[0], "session">
) {
  if (!Number.isFinite(input.now.getTime()))
    throw new Error("Constituent initiative needs a valid time");
  if (!input.sponsor)
    throw new Bg1991ConstitutionalConflict(
      "A seated constituent deputy must endorse this initiative"
    );
  const sponsor = input.sponsor;
  return runRequiredTransaction(
    async (session) => {
      const allowed = await availability(input.db, input.game, input.turn, session);
      if (!allowed.available) throw new Bg1991ConstitutionalConflict(allowed.reason);
      const prior = await bg1991ConstitutionalProposalsCollection<Bg1991ConstitutionalProposal>(
        input.db
      ).findOne(
        { _id: ID },
        { session, projection: { revision: 1, billId: 1, status: 1, openedOnTurn: 1 } }
      );
      if (prior) {
        const bill = await billsCollection(input.db).findOne(
          { _id: prior.billId },
          { session, projection: { status: 1, "voteSnapshot.resolvedAtTurn": 1 } }
        );
        if (!bill || !["failed", "vetoed", "override_failed"].includes(bill.status))
          throw new Bg1991ConstitutionalConflict(
            "The current draft must resolve before another initiative"
          );
        if (
          input.turn < prior.openedOnTurn ||
          (bill.voteSnapshot && input.turn < bill.voteSnapshot.resolvedAtTurn)
        )
          throw new Bg1991ConstitutionalConflict(
            "A revised draft cannot precede the previous decision"
          );
      }
      const revision = (prior?.revision ?? 0) + 1;
      const initiative = await signBg1991Initiative({
        db: input.db,
        session,
        revision,
        turn: input.turn,
        characterId: sponsor._id,
        disposition: input.disposition,
      });
      const proposal = initiative.canIntroduce
        ? await materializeBg1991ConstitutionalProposal({
            ...input,
            sponsor,
            session,
            reason: "deputy_quarter_initiative",
          })
        : null;
      return { initiative, proposal };
    },
    { client: input.db.client }
  );
}

async function authorizeBg1991ConstitutionalProposal(
  db: Db,
  game: Calendar,
  turn: number,
  now: Date,
  session: ClientSession
) {
  if (!session.inTransaction())
    throw new Error("Bulgarian electoral authorization needs a transaction");
  const proposals = bg1991ConstitutionalProposalsCollection<Bg1991ConstitutionalProposal>(db);
  const proposal = await proposals.findOne({ _id: ID, status: "open" }, { session });
  if (!proposal || !(await availability(db, game, turn, session)).available) return false;
  if (
    !Number.isSafeInteger(proposal.revision) ||
    proposal.revision < 1 ||
    !Number.isSafeInteger(turn) ||
    turn < 1 ||
    !Number.isFinite(now.getTime())
  )
    throw new Bg1991ConstitutionalConflict("Invalid electoral authorization revision or clock");
  const bill = await billsCollection(db).findOne(
    {
      _id: proposal.billId,
      countryId: "BG",
      stateId: "bg_national",
      status: "signed",
      enactedAt: { $type: "date" },
    },
    {
      session,
      projection: { bulgarianConstitutionalMandate: 1, "voteSnapshot.totals": 1 },
    }
  );
  if (
    !bill ||
    bill.bulgarianConstitutionalMandate?.proposalId !== ID ||
    bill.bulgarianConstitutionalMandate.revision !== proposal.revision ||
    bill.bulgarianConstitutionalMandate.kind !== "constitution1991" ||
    bg1991ConstituentDisposition(bill.bulgarianConstitutionalMandate.disposition) !==
      bg1991ConstituentDisposition(proposal.disposition)
  )
    return false;
  if (!bill.voteSnapshot || !passesBgConstitution1991(bill.voteSnapshot.totals, proposal.capacity))
    throw new Bg1991ConstitutionalConflict(
      "Enacted amendment lacks a frozen full-membership constituent result"
    );
  const disposition = bg1991ConstituentDisposition(proposal.disposition);
  await rebindBg1991PrimaryCohort(db, game, turn, now, session, disposition);
  await countryGameStatesCollection(db).updateOne(
    { _id: "BG", bgConstitution1991SinceTurn: { $exists: false } },
    {
      $set: {
        bgConstitution1991SinceTurn: turn,
        ...(disposition === "continue" ? { bgGrandAssemblyContinuationSinceTurn: turn } : {}),
      },
    },
    { session, upsert: true }
  );
  const updated = await proposals.updateOne(
    { _id: ID, status: "open", revision: proposal.revision },
    { $set: { status: "authorized", authorizedOnTurn: turn } },
    { session }
  );
  if (updated.modifiedCount !== 1)
    throw new Bg1991ConstitutionalConflict("Electoral authorization changed");
  return true;
}

export async function loadBg1991ConstitutionalDecision(db: Db, game: Calendar, turn: number) {
  if (game.preset !== "1991-default") return null;
  const allowed = await availability(db, game, turn);
  const proposal = await bg1991ConstitutionalProposalsCollection<Bg1991ConstitutionalProposal>(
    db
  ).findOne({ _id: ID });
  const bill = proposal
    ? await billsCollection(db).findOne({ _id: proposal.billId }, { projection: { status: 1 } })
    : null;
  const initiatives = await loadBg1991Initiatives(
    db,
    proposal && bill && !["failed", "vetoed", "override_failed"].includes(bill.status)
      ? proposal.revision
      : (proposal?.revision ?? 0) + 1
  );
  return {
    kind: "constitution1991" as const,
    ...allowed,
    initiatives,
    initiative: initiatives[bg1991ConstituentDisposition(proposal?.disposition)],
    proposal: proposal
      ? {
          billId: proposal.billId.toHexString(),
          revision: proposal.revision,
          status: proposal.status,
          reason: proposal.reason,
          disposition: bg1991ConstituentDisposition(proposal.disposition),
          billStatus: bill?.status ?? null,
          canRevise:
            allowed.available &&
            !!bill &&
            ["failed", "vetoed", "override_failed"].includes(bill.status),
        }
      : null,
  };
}

export async function processBg1991ConstitutionalMandate(
  db: Db,
  game: Calendar,
  turn: number,
  now: Date
) {
  if (game.preset !== "1991-default") return false;
  const proposal = await bg1991ConstitutionalProposalsCollection<Bg1991ConstitutionalProposal>(
    db
  ).findOne({ _id: ID, status: "open" }, { projection: { billId: 1 } });
  if (
    !proposal ||
    !(await billsCollection(db).findOne(
      { _id: proposal.billId, status: "signed" },
      { projection: { _id: 1 } }
    ))
  )
    return false;
  return runRequiredTransaction(
    (session) => authorizeBg1991ConstitutionalProposal(db, game, turn, now, session),
    { client: db.client }
  );
}

/** Only a complete untouched primary cohort may accept the new ordinary capacity. */
export async function rebindBg1991PrimaryCohort(
  db: Db,
  game: Calendar,
  turn: number,
  now: Date,
  session: ClientSession,
  disposition: Bg1991ConstituentDisposition = "dissolve"
) {
  const polls = await electionsCollection(db)
    .find(
      {
        countryId: "BG",
        electionType: "nationalAssembly",
        cycle: { $gte: 1 },
        status: { $in: ["active", "upcoming"] },
      },
      {
        session,
        projection: {
          cycle: 1,
          state: 1,
          electionType: 1,
          primaryEndTurn: 1,
          primaryEndTime: 1,
          bulgarianFoundingRound: 1,
        },
      }
    )
    .toArray();
  if (!polls.length) return;
  const tallies = await electionVoteTalliesCollection(db)
    .find(
      { electionId: { $in: polls.map((row) => row._id) } },
      { session, projection: TALLY_WITH_LATEST_SNAPSHOT_ONLY }
    )
    .toArray();
  const byPoll = new Map(tallies.map((row) => [row.electionId.toHexString(), row]));
  const receipts = polls.length
    ? await bgFoundingAssemblyCountsCollection<BgFoundingAssemblyRecord>(db)
        .find(
          {
            _id: {
              $in: [
                ...new Set([
                  ...polls.map((row) => `BG:founding1990:${row.cycle}`),
                  ...(disposition === "continue" ? ["BG:founding1990:0"] : []),
                ]),
              ],
            },
          },
          {
            session,
            projection: {
              _id: 1,
              ...(disposition === "continue" ? { grandTermEndTurn: 1, seatedAtTurn: 1 } : {}),
            },
          }
        )
        .toArray()
    : [];
  const certifiedReceiptIds = new Set(receipts.map((row) => row._id));
  const original = receipts.find((row) => row._id === "BG:founding1990:0");
  const historicalEnd = bgGrandAssemblyRegularAnchor({
    startingYear: 1991,
    preIterationTurns: game.preIterationTurns,
    nativeAnchorTurn: original?.grandTermEndTurn,
  });
  const clock = planBg1991AssemblyClock({
    currentTurn: turn,
    authorized: true,
    previousOrdinary: false,
    firstOrdinaryEndTurn:
      disposition === "continue"
        ? (original?.grandTermEndTurn ??
          bgFoundingMandateTermAnchor(historicalEnd, original?.seatedAtTurn ?? 0))
        : undefined,
  });
  if (clock.kind !== "ordinary-first") throw new Error("Invalid Bulgarian transition clock");
  const reboundIds: ObjectId[] = [];
  const updates: AnyBulkWriteOperation<Election>[] = [
    ...new Set(polls.map((row) => row.cycle)),
  ].flatMap((cycle) => {
    const cohort = polls.filter((row) => row.cycle === cycle);
    if (
      !canRebindBg1991PrimaryCohort({
        polls: cohort.map((row) => ({
          id: row._id.toHexString(),
          state: row.state,
          cycle: row.cycle,
          primaryEndTurn: row.primaryEndTurn,
          primaryEndTimeMs: row.primaryEndTime?.getTime(),
          foundingRound: row.bulgarianFoundingRound?.round,
          receiptId: row.bulgarianFoundingRound?.receiptId,
          ruleVersion: row.bulgarianFoundingRound?.ruleVersion,
        })),
        tallies: cohort.flatMap((row) => {
          const tally = byPoll.get(row._id.toHexString());
          return tally
            ? [
                {
                  electionId: row._id.toHexString(),
                  finalized: tally.finalized,
                  votes: [
                    ...Object.values(tally.totalVotes ?? {}),
                    ...Object.values(tally.turnSnapshots?.[0]?.cumulativeVotes ?? {}),
                  ],
                },
              ]
            : [];
        }),
        hasCertifiedReceipt: certifiedReceiptIds.has(`BG:founding1990:${cycle}`),
        turn,
        nowMs: now.getTime(),
      })
    )
      return [];
    reboundIds.push(...cohort.map((row) => row._id));
    return cohort.map((row) => ({
      updateOne: {
        filter: { _id: row._id, status: { $in: ["active", "upcoming"] } },
        update: {
          $set: {
            totalSeats: BG_ORDINARY_ASSEMBLY_SEATS[row.state],
            status: "active",
            startTurn: clock.startTurn,
            primaryEndTurn: clock.primaryEndTurn,
            endTurn: clock.endTurn,
            shiftedScheduleEndTurn: clock.endTurn,
            startTime: now,
            primaryEndTime: turnToWallClock(clock.primaryEndTurn, now, turn),
            endTime: turnToWallClock(clock.endTurn, now, turn),
            electionYear: turnToGameMonth(
              calendarTurn(clock.endTurn, {
                preIterationActive: game.preIteration?.active,
                preIterationTurns: game.preIterationTurns,
              }),
              1991
            ).year,
            durationHours: clock.endTurn - clock.startTurn,
            primaryDurationHours: clock.primaryEndTurn - clock.startTurn,
            updatedAt: now,
          },
          $unset: { bulgarianFoundingRound: "" },
        },
      },
    }));
  });
  if (updates.length) {
    await electionsCollection(db).bulkWrite(updates, { session });
    await electionVoteTalliesCollection(db).updateMany(
      { electionId: { $in: reboundIds } },
      { $unset: { bulgarianFoundingBallot: "" } },
      { session }
    );
  }
}
