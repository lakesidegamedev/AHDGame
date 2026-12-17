/**
 * Hungary installs constituency and list deputies together after certification.
 * Offices, financial-owner mirrors, all campaign results and the receipt commit
 * in one required transaction; withdrawals cannot reassign personal district wins.
 */
import {
  type HungarianAssemblyArchive,
  hungarianAssemblyStableId,
  installHungarianAssembly,
} from "./assemblySeatingShared";
import { ObjectId, type ClientSession, type Db } from "mongodb";
import { runRequiredTransaction } from "@/lib/db/runRequiredTransaction";
import { type Hu2011AssemblyRecord } from "./assemblyCount2011";
import { settleHuModernAssembly } from "./rules/modernAssembly2011";
import { calendarTurn, turnToGameMonth } from "@/lib/utils/gameDate";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { notificationsCollection } from "@/lib/db/repositories/notifications";
import type { Document } from "mongodb";
import { hu2011AssemblyOfficeArchivesCollection } from "@/lib/db/repositories/hu2011AssemblyOfficeArchives";
import { hu2011AssemblyCountsCollection } from "@/lib/db/repositories/hu2011AssemblyCounts";

async function materializeHu2011AssemblySeating(input: {
  db: Db;
  session: ClientSession;
  cycle: number;
  turn: number;
  now: Date;
}): Promise<boolean> {
  const { db, session, cycle, turn, now } = input;
  if (
    !session.inTransaction() ||
    !Number.isSafeInteger(cycle) ||
    cycle < 1 ||
    !Number.isSafeInteger(turn) ||
    turn < 1 ||
    !Number.isFinite(now.getTime())
  )
    throw new Error("Hungarian handover needs an active transaction, cycle, turn and time");
  const journal = hu2011AssemblyCountsCollection<Hu2011AssemblyRecord>(db);
  const receipt = await journal.findOne({ _id: `HU:mixed2011:${cycle}` }, { session });
  if (!receipt || receipt.seatedAtTurn != null || receipt.count.kind !== "counted") return false;
  const game = await gameStateCollection(db).findOne(
    { _id: "current" },
    {
      session,
      projection: {
        preset: 1,
        preIteration: 1,
        preIterationTurns: 1,
        huAssemblyReformedAtYear: 1,
      },
    }
  );
  if (game?.preset !== "1991-default") throw new Error("No native Hungarian mandate in this world");
  const ids = receipt.electionIds.map((id) => new ObjectId(id));
  const elections = await electionsCollection(db)
    .find(
      {
        _id: { $in: ids },
        countryId: "HU",
        electionType: "nationalAssembly",
        cycle,
        status: { $in: ["completed", "resolved"] },
        "hungarianModernAssembly.ruleVersion": "mixed-2011-v1",
      },
      { session, projection: { state: 1, status: 1, hungarianModernAssembly: 1 } }
    )
    .toArray();
  if (
    elections.length !== ids.length ||
    receipt.electionIds.length !== 6 ||
    new Set(elections.map((row) => row.state)).size !== 6
  )
    throw new Error("Hungarian certified cohort is incomplete or changed");
  const candidates = await electionCandidatesCollection(db)
    .find(
      { electionId: { $in: ids } },
      {
        session,
        projection: {
          electionId: 1,
          characterId: 1,
          nppId: 1,
          isNPP: 1,
          party: 1,
          status: 1,
          characterName: 1,
          hungarianAssemblyNomination: 1,
        },
      }
    )
    .toArray();
  const rootCandidates = new Map(
    candidates
      .filter((row) => receipt.electionIds.includes(row.electionId.toHexString()))
      .map((row) => [row._id.toHexString(), row])
  );
  const npcIds = receipt.nominees
    .filter((row) => row.isNpc)
    .map((row) => new ObjectId(row.ownerId));
  const playerIds = receipt.nominees
    .filter((row) => !row.isNpc)
    .map((row) => new ObjectId(row.ownerId));
  const npcs = npcIds.length
    ? await nppsCollection(db)
        .find(
          { _id: { $in: npcIds }, countryId: "HU", retiredAt: null, isTechnocrat: { $ne: true } },
          {
            session,
            projection: { party: 1, currentOffice: 1 },
          }
        )
        .toArray()
    : [];
  const players = playerIds.length
    ? await charactersCollection(db)
        .find(
          {
            _id: { $in: playerIds },
            countryId: "HU",
            federationPendingResidenceId: { $exists: false },
          },
          { session, projection: { party: 1, currentOffice: 1, userId: 1 } }
        )
        .toArray()
    : [];
  const npcMap = new Map(npcs.map((row) => [row._id.toHexString(), row])),
    playerMap = new Map(players.map((row) => [row._id.toHexString(), row]));
  const unavailable = new Set<string>();
  for (const person of receipt.nominations.people) {
    const candidate = rootCandidates.get(person.candidateId);
    const owner = (person.isNpc ? npcMap : playerMap).get(person.ownerId);
    const mirror = owner?.currentOffice;
    const officeType = typeof mirror === "string" ? mirror : mirror?.type;
    const acceptable =
      !!candidate &&
      !!owner &&
      owner.party === person.partyId &&
      candidate.party === person.partyId &&
      !!(person.isNpc ? candidate.nppId : candidate.characterId)?.equals(
        new ObjectId(person.ownerId)
      ) &&
      candidate.status === "active" &&
      (!officeType || ["assemblyDelegate", "assemblyDeputy", "primeMinister"].includes(officeType));
    if (!acceptable) unavailable.add(person.id);
  }
  const settled = settleHuModernAssembly(
    receipt.installed,
    receipt.nominations.people,
    unavailable
  );
  const { officials, owners } = await installHungarianAssembly({
    archives: hu2011AssemblyOfficeArchivesCollection<HungarianAssemblyArchive>(db),
    db,
    session,
    receipt,
    settled,
    elections,
    candidates,
    npcMap,
    playerMap,
    turn,
    now,
  });
  const formation = await governmentFormationsCollection(db).updateOne(
    { _id: "HU" },
    {
      $set: { totalSeats: 199, majorityThreshold: 100, updatedAt: now },
      $inc: { hu1991MandateGeneration: 1 },
    },
    { session }
  );
  if (formation.matchedCount !== 1) throw new Error("Hungarian government formation is missing");
  const currentYear = turnToGameMonth(
    calendarTurn(turn, {
      preIterationActive: game.preIteration?.active,
      preIterationTurns: game.preIterationTurns,
    }),
    1991
  ).year;
  await gameStateCollection(db).updateOne(
    { _id: "current" },
    {
      $set: {
        huAssemblyReformedAtYear: game.huAssemblyReformedAtYear ?? currentYear,
        updatedAt: now,
      },
    },
    { session }
  );
  const notices = players.filter((player) => owners.has(`player:${player._id.toHexString()}`));
  if (notices.length)
    await notificationsCollection<Document>(db).insertMany(
      notices.map((player) => ({
        _id: hungarianAssemblyStableId(`${receipt._id}:notice:${player._id.toHexString()}`),
        userId: player.userId,
        type: "general_win",
        title: "National Assembly Election Won",
        message: "You won one seat in Hungary's National Assembly.",
        metadata: { receiptId: receipt._id, cycle, countryId: "HU" },
        read: false,
        createdAt: now,
      })),
      { session }
    );
  const finalized = await journal.updateOne(
    { _id: receipt._id, seatedAtTurn: { $exists: false } },
    {
      $set: {
        seatedAtTurn: turn,
        seatedAt: now,
        officialIds: officials.map((row) => row._id),
        settled,
      },
    },
    { session }
  );
  if (finalized.modifiedCount !== 1)
    throw new Error("Hungarian seating receipt changed concurrently");
  return true;
}

export async function seatHu2011Assembly(
  db: Db,
  cycle: number,
  turn: number,
  now: Date
): Promise<boolean> {
  return runRequiredTransaction(
    (session) => materializeHu2011AssemblySeating({ db, session, cycle, turn, now }),
    { client: db.client }
  );
}
