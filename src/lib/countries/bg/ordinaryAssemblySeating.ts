/**
 * Bulgarian ordinary mandates enter office together. The national count, all
 * five resolved ballots, office mirrors, chamber capacity and receipt share one
 * required transaction; external notification services are not called inside it.
 */
import { createHash } from "node:crypto";
import { ObjectId, type ClientSession, type Db } from "mongodb";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { runRequiredTransaction } from "@/lib/db/runRequiredTransaction";
import { type BgOrdinaryPlanRecord } from "@/lib/elections/resolution/bgOrdinaryEligibility";
import { calendarTurn } from "@/lib/utils/gameDate";
import { settleBgOrdinaryListHolders } from "./rules/ordinaryElectionPlan";
import { bgOrdinarySeatingClockReady } from "./rules/assemblyClock1991";
import { GAME_STATE_PRE_ITERATION_FIELDS } from "@/lib/db/collections/gameState";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { declineLegislativeMandate } from "@/lib/elections/rules/legislativeAbstention";
import { loadLegislativeAbstention } from "@/lib/elections/legislativeAbstention";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { notificationsCollection } from "@/lib/db/repositories/notifications";
import type { Document } from "mongodb";
import { bgAssemblyOfficeArchivesCollection } from "@/lib/db/repositories/bgAssemblyOfficeArchives";
import { bgOrdinaryElectionPlansCollection } from "@/lib/db/repositories/bgOrdinaryElectionPlans";

interface BgAssemblyOfficeArchive {
  _id: string;
  countryId: "BG";
  receiptId: string;
  turn: number;
  official: ElectedOfficial;
}

function stableId(key: string): ObjectId {
  return new ObjectId(createHash("sha256").update(key).digest("hex").slice(0, 24));
}

async function materializeBgOrdinaryAssembly(input: {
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
    throw new Error("Bulgarian seating requires a transaction, ordinary cycle, turn and time");
  const journal = bgOrdinaryElectionPlansCollection<BgOrdinaryPlanRecord>(db);
  const receipt = await journal.findOne({ _id: `BG:ordinary:${cycle}` }, { session });
  if (!receipt || receipt.seatedAtTurn != null) return false;
  const game = await gameStateCollection(db).findOne(
    { _id: "current" },
    { session, projection: GAME_STATE_PRE_ITERATION_FIELDS }
  );
  if (game?.preset !== "1991-default")
    throw new Error("No Bulgarian ordinary mandate in this world");
  const calendar = calendarTurn(turn, {
    preIterationActive: game.preIteration?.active,
    preIterationTurns: game.preIterationTurns,
  });
  const country = await countryGameStatesCollection(db).findOne(
    { _id: "BG" },
    { session, projection: { bgOrdinaryAssemblySinceTurn: 1, bgConstitution1991SinceTurn: 1 } }
  );
  if (!country) throw new Error("Bulgarian country authority is missing");
  if (
    !bgOrdinarySeatingClockReady({
      preIterationActive: game.preIteration?.active,
      calendarTurn: calendar,
      currentTurn: turn,
      authorizedTurn: country.bgConstitution1991SinceTurn,
    })
  )
    return false;
  const ids = receipt.electionIds.map((id) => new ObjectId(id));
  const elections = await electionsCollection(db)
    .find(
      {
        _id: { $in: ids },
        countryId: "BG",
        electionType: "nationalAssembly",
        cycle,
        status: { $in: ["completed", "resolved"] },
      },
      { session, projection: { state: 1 } }
    )
    .toArray();
  const regions = Object.keys(receipt.plan.regionCapacity);
  if (
    elections.length !== 5 ||
    new Set(elections.map((row) => row.state)).size !== 5 ||
    elections.some((row) => !regions.includes(row.state))
  )
    throw new Error("Bulgarian frozen ballot cohort is incomplete or changed");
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
          enteredAt: 1,
        },
      }
    )
    .toArray();
  const candidateMap = new Map(candidates.map((row) => [row._id.toHexString(), row]));
  const npcIds = receipt.nominees
    .filter((row) => row.isNpc)
    .map((row) => new ObjectId(row.ownerId));
  const playerIds = receipt.nominees
    .filter((row) => !row.isNpc)
    .map((row) => new ObjectId(row.ownerId));
  const npcs = npcIds.length
    ? await nppsCollection(db)
        .find(
          { _id: { $in: npcIds }, countryId: "BG", retiredAt: null, isTechnocrat: { $ne: true } },
          { session, projection: { party: 1, currentOffice: 1 } }
        )
        .toArray()
    : [];
  const players = playerIds.length
    ? await charactersCollection(db)
        .find(
          {
            _id: { $in: playerIds },
            countryId: "BG",
            federationPendingResidenceId: { $exists: false },
          },
          { session, projection: { party: 1, currentOffice: 1, userId: 1 } }
        )
        .toArray()
    : [];
  const npcMap = new Map(npcs.map((row) => [row._id.toHexString(), row]));
  const playerMap = new Map(players.map((row) => [row._id.toHexString(), row]));
  const electionMap = new Map(elections.map((row) => [row._id.toHexString(), row]));
  const settled = settleBgOrdinaryListHolders(
    receipt.plan,
    elections.map((election) => ({
      electionId: election._id.toHexString(),
      regionId: election.state,
      candidates: receipt.nominees
        .filter((row) => row.electionId === election._id.toHexString())
        .map((row) => {
          const candidate = candidateMap.get(row.id);
          const owner = (row.isNpc ? npcMap : playerMap).get(row.ownerId);
          const office = owner?.currentOffice;
          const officeType = typeof office === "string" ? office : office?.type;
          return {
            ...row,
            votes: 0,
            eligible:
              !!candidate &&
              !!owner &&
              owner.party === row.party &&
              (candidate?.status === "active" ||
                !!receipt.legacyResolvedElectionIds?.includes(election._id.toHexString())) &&
              candidate.party === row.party &&
              !!(row.isNpc ? candidate.nppId : candidate.characterId)?.equals(
                new ObjectId(row.ownerId)
              ) &&
              (!officeType || officeType === "assemblyDeputy"),
          };
        }),
    }))
  );
  if (settled.kind === "deferred") return false;
  const wanted = Object.entries(settled.candidateSeatsByElection).flatMap(
    ([electionId, allocation]) =>
      Object.entries(allocation)
        .filter(([, seats]) => seats > 0)
        .map(([id, seats]) => ({ id, seats, electionId }))
  );
  if (wanted.reduce((sum, row) => sum + row.seats, 0) !== 240)
    throw new Error("Bulgarian ordinary count does not conserve 240 mandates");
  const abstainingParties = (await loadLegislativeAbstention(db, ["BG"], session)).get("BG");
  const nomineesByOfficialId = new Map<string, string>();
  const seenOwners = new Set<string>();
  const officials: ElectedOfficial[] = [];
  for (const row of wanted) {
    const candidate = candidateMap.get(row.id);
    const election = electionMap.get(row.electionId);
    const ownerId = candidate?.isNPP ? candidate.nppId : candidate?.characterId;
    const owner = ownerId
      ? (candidate?.isNPP ? npcMap : playerMap).get(ownerId.toHexString())
      : undefined;
    const office = owner?.currentOffice;
    const officeType = typeof office === "string" ? office : office?.type;
    const ownerKey = `${candidate?.isNPP ? "npc" : "player"}:${ownerId}`;
    if (
      !candidate ||
      !owner ||
      !election ||
      (candidate.status !== "active" &&
        !receipt.legacyResolvedElectionIds?.includes(row.electionId)) ||
      !candidate.electionId.equals(election._id) ||
      owner.party !== candidate.party ||
      seenOwners.has(ownerKey) ||
      (!candidate.isNPP && row.seats !== 1) ||
      (officeType && officeType !== "assemblyDeputy")
    )
      throw new Error("Bulgarian frozen winner is unavailable or has an incompatible office");
    seenOwners.add(ownerKey);
    const officialId = stableId(`${receipt._id}:official:${row.id}`);
    nomineesByOfficialId.set(officialId.toHexString(), row.id);
    officials.push({
      _id: officialId,
      countryId: "BG",
      officeType: "assemblyDeputy",
      state: election.state,
      characterId: candidate.isNPP ? null : candidate.characterId,
      nppId: candidate.isNPP ? (candidate.nppId ?? null) : null,
      characterName: candidate.characterName,
      party: candidate.party,
      isNPP: !!candidate.isNPP,
      seatsHeld: row.seats,
      seatSource: candidate.party === "independent" ? "direct" : "list",
      electedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  }
  const incumbents = await electedOfficialsCollection(db)
    .find({ countryId: "BG", officeType: "assemblyDeputy" }, { session })
    .toArray();
  if (incumbents.length)
    await bgAssemblyOfficeArchivesCollection<BgAssemblyOfficeArchive>(db).insertMany(
      incumbents.map((official) => ({
        _id: `${receipt._id}:${official._id.toHexString()}`,
        countryId: "BG" as const,
        receiptId: receipt._id,
        turn,
        official,
      })),
      { session }
    );
  const previousPlayers = incumbents.flatMap((row) => (row.characterId ? [row.characterId] : []));
  const previousNpcs = incumbents.flatMap((row) => (row.nppId ? [row.nppId] : []));
  if (previousPlayers.length)
    await charactersCollection(db).updateMany(
      { _id: { $in: previousPlayers }, "currentOffice.type": "assemblyDeputy" },
      { $set: { currentOffice: null, updatedAt: now } },
      { session }
    );
  if (previousNpcs.length)
    await nppsCollection(db).updateMany(
      { _id: { $in: previousNpcs }, "currentOffice.type": "assemblyDeputy" },
      { $set: { currentOffice: null, updatedAt: now } },
      { session }
    );
  await electedOfficialsCollection(db).deleteMany(
    { countryId: "BG", officeType: "assemblyDeputy" },
    { session }
  );
  const occupants = officials.map((official) =>
    official.party && abstainingParties?.has(official.party)
      ? declineLegislativeMandate(official, nomineesByOfficialId.get(official._id.toHexString())!)
      : official
  );
  await electedOfficialsCollection(db).insertMany(occupants, { session });
  const serving = occupants.filter((official) => !official.legislativeAbstention);
  if (serving.some((row) => row.isNPP))
    await nppsCollection(db).bulkWrite(
      serving
        .filter((row) => row.isNPP)
        .map((row) => ({
          updateOne: {
            filter: { _id: row.nppId!, retiredAt: null },
            update: {
              $set: {
                currentOffice: {
                  type: "assemblyDeputy",
                  state: row.state!,
                  seatsHeld: row.seatsHeld!,
                },
                updatedAt: now,
              },
            },
          },
        })),
      { session }
    );
  if (serving.some((row) => !row.isNPP))
    await charactersCollection(db).bulkWrite(
      serving
        .filter((row) => !row.isNPP)
        .map((row) => ({
          updateOne: {
            filter: { _id: row.characterId! },
            update: {
              $set: {
                currentOffice: { type: "assemblyDeputy", state: row.state!, seatsHeld: 1 },
                updatedAt: now,
              },
              $push: {
                careerHistory: {
                  type: "elected",
                  office: { type: "assemblyDeputy", state: row.state!, seatsHeld: 1 },
                  officeLabel: "National Assembly Deputy",
                  party: row.party!,
                  partyCountryId: "BG",
                  date: now,
                },
              },
            },
          },
        })),
      { session }
    );
  const finalizedTallies = await electionVoteTalliesCollection(db).bulkWrite(
    elections.map((election) => ({
      updateOne: {
        filter: {
          electionId: election._id,
          ...(receipt.legacyResolvedElectionIds?.includes(election._id.toHexString())
            ? {}
            : { finalized: false }),
        },
        update: {
          $set: {
            finalized: true,
            bgOrdinaryBallot: true as const,
            seatsEstimate: settled.candidateSeatsByElection[election._id.toHexString()],
            resolutionPath: "bg_ordinary_national" as const,
            resolvedAtTurn: turn,
            updatedAt: now,
            resolvedTotalSeats: receipt.plan.regionCapacity[election.state],
            resolvedSeatHolders: serving
              .filter((row) => row.state === election.state)
              .map((row) => ({
                identity: `${row.isNPP ? "npp" : "player"}:${row.isNPP ? row.nppId : row.characterId}`,
                party: row.party!,
                seats: row.seatsHeld!,
                seatSource: row.seatSource!,
              })),
          },
        },
      },
    })),
    { session }
  );
  if (finalizedTallies.matchedCount !== 5)
    throw new Error("Bulgarian handover tally custody changed");
  await electionCandidatesCollection(db).updateMany(
    { electionId: { $in: ids }, status: "active" },
    { $set: { status: "withdrawn", withdrawnAt: now } },
    { session }
  );
  await electionsCollection(db).bulkWrite(
    elections.map((row) => ({
      updateOne: {
        filter: { _id: row._id, status: { $in: ["completed", "resolved"] } },
        update: {
          $set: {
            status: "resolved" as const,
            resolving: false,
            totalSeats: receipt.plan.regionCapacity[row.state],
            updatedAt: now,
          },
        },
      },
    })),
    { session }
  );
  const resized = await statesCollection(db).bulkWrite(
    regions.map((id) => ({
      updateOne: {
        filter: { _id: id, countryId: "BG" },
        update: { $set: { houseDistricts: receipt.plan.regionCapacity[id] } },
      },
    })),
    { session }
  );
  if (resized.matchedCount !== 5) throw new Error("Bulgarian handover requires all five regions");
  const formation = await governmentFormationsCollection(db).updateOne(
    { _id: "BG" },
    { $set: { totalSeats: 240, majorityThreshold: 121, updatedAt: now } },
    { session }
  );
  if (formation.matchedCount !== 1) throw new Error("Bulgarian government formation is missing");
  await countryGameStatesCollection(db).updateOne(
    { _id: "BG" },
    {
      $set: {
        bgOrdinaryAssemblySinceTurn: country.bgOrdinaryAssemblySinceTurn ?? turn,
        updatedAt: now,
      },
    },
    { session }
  );
  if (serving.some((row) => !row.isNPP))
    await notificationsCollection<Document>(db).insertMany(
      players
        .filter((player) => serving.some((row) => row.characterId?.equals(player._id)))
        .map((player) => ({
          _id: stableId(`${receipt._id}:notice:${player._id.toHexString()}`),
          userId: player.userId,
          type: "general_win",
          title: "National Assembly Election Won",
          message: "You won one seat in Bulgaria's National Assembly.",
          metadata: { receiptId: receipt._id, cycle, countryId: "BG" },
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
        settledCandidateSeats: settled.candidateSeatsByElection,
      },
    },
    { session }
  );
  if (finalized.modifiedCount !== 1)
    throw new Error("Bulgarian seating receipt changed concurrently");
  return true;
}

export async function seatBgOrdinaryAssembly(
  db: Db,
  cycle: number,
  turn: number,
  now: Date
): Promise<boolean> {
  return runRequiredTransaction((session) =>
    materializeBgOrdinaryAssembly({ db, session, cycle, turn, now })
  );
}
