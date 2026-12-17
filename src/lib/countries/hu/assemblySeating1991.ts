/**
 * Hungary installs constituency and list deputies together after certification.
 * Offices, financial-owner mirrors, all campaign results and the receipt commit
 * in one required transaction; withdrawals cannot reassign personal district wins.
 */
import { createHash } from "node:crypto";
import { ObjectId, type ClientSession, type Db } from "mongodb";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { runRequiredTransaction } from "@/lib/db/runRequiredTransaction";
import { MS_PER_TURN } from "@/lib/constants/turnTime";
import { type Hu1991AssemblyRecord } from "./assemblyCount1991";
import { settleHu1991Mandates } from "./rules/mandates1991";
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
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import { notificationsCollection } from "@/lib/db/repositories/notifications";
import type { Document } from "mongodb";
import { hu1991AssemblyOfficeArchivesCollection } from "@/lib/db/repositories/hu1991AssemblyOfficeArchives";
import { hu1991AssemblyCountsCollection } from "@/lib/db/repositories/hu1991AssemblyCounts";

interface Hu1991AssemblyArchive {
  _id: string;
  countryId: "HU";
  receiptId: string;
  turn: number;
  official: ElectedOfficial;
}
function stableId(key: string): ObjectId {
  return new ObjectId(createHash("sha256").update(key).digest("hex").slice(0, 24));
}

async function materializeHu1991AssemblySeating(input: {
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
  const journal = hu1991AssemblyCountsCollection<Hu1991AssemblyRecord>(db);
  const receipt = await journal.findOne({ _id: `HU:mixed1989:${cycle}` }, { session });
  if (!receipt || receipt.seatedAtTurn != null || receipt.count.kind !== "counted") return false;
  const game = await gameStateCollection(db).findOne(
    { _id: "current" },
    { session, projection: { preset: 1 } }
  );
  if (game?.preset !== "1991-default") throw new Error("No native Hungarian mandate in this world");
  const ids = [...receipt.electionIds, ...(receipt.runoffElectionIds ?? [])].map(
    (id) => new ObjectId(id)
  );
  const elections = await electionsCollection(db)
    .find(
      {
        _id: { $in: ids },
        countryId: "HU",
        electionType: "nationalAssembly",
        cycle,
        status: { $in: ["completed", "resolved"] },
        "hungarianAssemblyRound.receiptId": receipt._id,
      },
      { session, projection: { state: 1, status: 1, hungarianAssemblyRound: 1 } }
    )
    .toArray();
  if (
    elections.length !== ids.length ||
    receipt.electionIds.length !== 6 ||
    new Set(
      elections.filter((row) => row.hungarianAssemblyRound?.round === 1).map((row) => row.state)
    ).size !== 6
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
    const successor = candidates.find(
      (row) =>
        row.hungarianAssemblyNomination?.rootCandidateId === person.candidateId &&
        row.status === "active"
    );
    const transferredToRunoff = candidate?.status === "withdrawn" && successor?.status === "active";
    const acceptable =
      !!candidate &&
      !!owner &&
      owner.party === person.partyId &&
      candidate.party === person.partyId &&
      !!(person.isNpc ? candidate.nppId : candidate.characterId)?.equals(
        new ObjectId(person.ownerId)
      ) &&
      (candidate.status === "active" ||
        transferredToRunoff ||
        receipt.legacyResolvedElectionIds.includes(candidate.electionId.toHexString())) &&
      (!officeType || ["assemblyDelegate", "assemblyDeputy", "primeMinister"].includes(officeType));
    if (!acceptable) unavailable.add(person.id);
  }
  const settled = settleHu1991Mandates(receipt.count, receipt.nominations, unavailable);
  const names = new Map(receipt.nominees.map((row) => [row.id, row.name]));
  const abstainingParties = (await loadLegislativeAbstention(db, ["HU"], session)).get("HU");
  const officials: ElectedOfficial[] = settled.mandates.map((row) => ({
    _id: stableId(`${receipt._id}:person:${row.personId}`),
    countryId: "HU",
    officeType: "assemblyDelegate",
    state: row.regionId,
    characterId: row.isNpc ? null : new ObjectId(row.ownerId),
    nppId: row.isNpc ? new ObjectId(row.ownerId) : null,
    isNPP: row.isNpc,
    characterName: names.get(row.candidateId),
    party: row.partyId,
    seatsHeld: 1,
    constituencyId: row.districtId,
    seatSource: row.tier === "constituency" ? "direct" : "list",
    electedAt: now,
    termEnds: new Date(now.getTime() + 192 * MS_PER_TURN),
    createdAt: now,
    updatedAt: now,
    hungarianAssemblyMandate: {
      receiptId: receipt._id,
      personId: row.personId,
      tier: row.tier,
      districtId: row.districtId,
      rootCandidateId: row.candidateId,
    },
  }));
  const occupants = officials.map((official) =>
    official.party && abstainingParties?.has(official.party)
      ? declineLegislativeMandate(official, official.hungarianAssemblyMandate!.rootCandidateId)
      : official
  );
  const incumbents = await electedOfficialsCollection(db)
    .find(
      { countryId: "HU", officeType: { $in: ["assemblyDelegate", "assemblyDeputy"] } },
      { session }
    )
    .toArray();
  if (incumbents.length)
    await hu1991AssemblyOfficeArchivesCollection<Hu1991AssemblyArchive>(db).insertMany(
      incumbents.map((official) => ({
        _id: `${receipt._id}:${official._id.toHexString()}`,
        countryId: "HU" as const,
        receiptId: receipt._id,
        turn,
        official,
      })),
      { session }
    );
  for (const isNpc of [false, true]) {
    const collection = isNpc ? nppsCollection(db) : charactersCollection(db);
    await collection.updateMany(
      { countryId: "HU", "currentOffice.type": { $in: ["assemblyDelegate", "assemblyDeputy"] } },
      {
        $set: { currentOffice: null, updatedAt: now },
        ...(isNpc ? { $unset: { seatsHeld: "" as const } } : {}),
      },
      { session }
    );
  }
  await electedOfficialsCollection(db).deleteMany(
    { countryId: "HU", officeType: { $in: ["assemblyDelegate", "assemblyDeputy"] } },
    { session }
  );
  if (officials.length) await electedOfficialsCollection(db).insertMany(occupants, { session });
  const owners = new Map<
    string,
    { ownerId: string; isNpc: boolean; state: string; party: string; seats: number }
  >();
  for (const row of settled.mandates) {
    if (abstainingParties?.has(row.partyId)) continue;
    const key = `${row.isNpc ? "npc" : "player"}:${row.ownerId}`;
    const old = owners.get(key);
    owners.set(key, {
      ownerId: row.ownerId,
      isNpc: row.isNpc,
      state: row.regionId,
      party: row.partyId,
      seats: (old?.seats ?? 0) + 1,
    });
  }
  for (const isNpc of [false, true]) {
    const selected = [...owners.values()].filter((row) => row.isNpc === isNpc);
    if (!selected.length) continue;
    const collection = isNpc ? nppsCollection(db) : charactersCollection(db);
    await collection.bulkWrite(
      selected.map((row) => {
        const originalOffice = (isNpc ? npcMap : playerMap).get(row.ownerId)?.currentOffice;
        const legacyOffice: unknown = originalOffice;
        const isPrimeMinister =
          legacyOffice === "primeMinister" ||
          (originalOffice &&
            typeof originalOffice === "object" &&
            originalOffice.type === "primeMinister");
        return {
          updateOne: {
            filter: { _id: new ObjectId(row.ownerId), countryId: "HU" as const },
            update: {
              $set: {
                currentOffice: isPrimeMinister
                  ? typeof originalOffice === "object" && originalOffice
                    ? originalOffice
                    : { type: "primeMinister" as const }
                  : { type: "assemblyDelegate", state: row.state, seatsHeld: row.seats },
                updatedAt: now,
                ...(isNpc ? { seatsHeld: row.seats } : {}),
              },
              ...(!isNpc
                ? {
                    $push: {
                      careerHistory: {
                        type: "elected" as const,
                        office: { type: "assemblyDelegate", state: row.state, seatsHeld: 1 },
                        officeLabel: "National Assembly Deputy",
                        party: row.party,
                        partyCountryId: "HU",
                        date: now,
                      },
                    },
                  }
                : {}),
            },
          },
        };
      }),
      { session }
    );
  }
  const finalizedTallies = await electionVoteTalliesCollection(db).bulkWrite(
    elections.map((election) => ({
      updateOne: {
        filter: {
          electionId: election._id,
          ...(receipt.legacyResolvedElectionIds.includes(election._id.toHexString())
            ? {}
            : { finalized: false }),
        },
        update: {
          $set: {
            finalized: true,
            hungarianAssemblyBallot: true as const,
            resolutionPath: "hu_statutory_mixed" as const,
            resolvedAtTurn: turn,
            updatedAt: now,
            resolvedTotalSeats: settled.regionCapacity[election.state],
            seatsEstimate: Object.fromEntries(
              receipt.nominees
                .filter((row) => row.regionId === election.state)
                .map((row) => [
                  candidates
                    .find(
                      (candidate) =>
                        candidate.electionId.equals(election._id) &&
                        (candidate._id.toHexString() === row.id ||
                          candidate.hungarianAssemblyNomination?.rootCandidateId === row.id)
                    )
                    ?._id.toHexString() ?? row.id,
                  settled.candidateSeats[row.id] ?? 0,
                ])
            ),
            resolvedSeatHolders: occupants
              .filter((row) => row.state === election.state && !row.legislativeAbstention)
              .map((row) => ({
                identity: `${row.isNPP ? "npp" : "player"}:${row.isNPP ? row.nppId : row.characterId}`,
                party: row.party!,
                seats: 1,
                seatSource: row.seatSource!,
              })),
          },
        },
      },
    })),
    { session }
  );
  if (finalizedTallies.matchedCount !== ids.length)
    throw new Error("Hungarian handover lost tally custody");
  await electionCandidatesCollection(db).updateMany(
    { electionId: { $in: ids }, status: "active" },
    {
      $set: { status: "withdrawn", withdrawnAt: now },
    },
    { session }
  );
  const finalizedElections = await electionsCollection(db).bulkWrite(
    elections.map((row) => ({
      updateOne: {
        filter: { _id: row._id, status: { $in: ["completed", "resolved"] } },
        update: {
          $set: {
            status: "resolved" as const,
            resolving: false,
            totalSeats: settled.regionCapacity[row.state],
            updatedAt: now,
          },
        },
      },
    })),
    { session }
  );
  if (finalizedElections.matchedCount !== ids.length)
    throw new Error("Hungarian handover lost election custody");
  const resized = await statesCollection(db).bulkWrite(
    Object.entries(settled.regionCapacity).map(([id, seats]) => ({
      updateOne: {
        filter: { _id: id, countryId: "HU" },
        update: { $set: { houseDistricts: seats } },
      },
    })),
    { session }
  );
  if (resized.matchedCount !== 6) throw new Error("Hungarian handover requires all six regions");
  const formation = await governmentFormationsCollection(db).updateOne(
    { _id: "HU" },
    {
      $set: { totalSeats: 386, majorityThreshold: 194, updatedAt: now },
      $inc: { hu1991MandateGeneration: 1 },
    },
    { session }
  );
  if (formation.matchedCount !== 1) throw new Error("Hungarian government formation is missing");
  const notices = players.filter((player) => owners.has(`player:${player._id.toHexString()}`));
  if (notices.length)
    await notificationsCollection<Document>(db).insertMany(
      notices.map((player) => ({
        _id: stableId(`${receipt._id}:notice:${player._id.toHexString()}`),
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

export async function seatHu1991Assembly(
  db: Db,
  cycle: number,
  turn: number,
  now: Date
): Promise<boolean> {
  return runRequiredTransaction((session) =>
    materializeHu1991AssemblySeating({ db, session, cycle, turn, now })
  );
}
