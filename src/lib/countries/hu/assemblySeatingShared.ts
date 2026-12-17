import { createHash } from "node:crypto";
import { ObjectId, type ClientSession, type Collection, type Db } from "mongodb";
import { MS_PER_TURN } from "@/lib/constants/turnTime";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { statesCollection } from "@/lib/db/repositories/states";
import type { Character } from "@/lib/db/types/character";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { loadLegislativeAbstention } from "@/lib/elections/legislativeAbstention";
import { declineLegislativeMandate } from "@/lib/elections/rules/legislativeAbstention";
import type { Hu1991AssemblyRecord } from "./assemblyCount1991";
import type { Hu1991InstalledMandates } from "./rules/mandates1991";

export interface HungarianAssemblyArchive {
  _id: string;
  countryId: "HU";
  receiptId: string;
  turn: number;
  official: ElectedOfficial;
}

export function hungarianAssemblyStableId(key: string): ObjectId {
  return new ObjectId(createHash("sha256").update(key).digest("hex").slice(0, 24));
}

/** Install the certified mandates and mirror the results under the caller's transaction. */
export async function installHungarianAssembly(input: {
  db: Db;
  session: ClientSession;
  receipt: Pick<Hu1991AssemblyRecord, "_id" | "nominees" | "legacyResolvedElectionIds">;
  archives: Collection<HungarianAssemblyArchive>;
  settled: Hu1991InstalledMandates;
  elections: readonly Pick<Election, "_id" | "state">[];
  candidates: readonly ElectionCandidate[];
  npcMap: ReadonlyMap<string, Pick<Character, "currentOffice">>;
  playerMap: ReadonlyMap<string, Pick<Character, "currentOffice">>;
  turn: number;
  now: Date;
}) {
  const {
    db,
    session,
    receipt,
    archives,
    settled,
    elections,
    candidates,
    npcMap,
    playerMap,
    turn,
    now,
  } = input;
  const ids = elections.map(({ _id }) => _id);
  const names = new Map(receipt.nominees.map((row) => [row.id, row.name]));
  const abstainingParties = (await loadLegislativeAbstention(db, ["HU"], session)).get("HU");
  const officials: ElectedOfficial[] = settled.mandates.map((row) => ({
    _id: hungarianAssemblyStableId(`${receipt._id}:person:${row.personId}`),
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
    await archives.insertMany(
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
  if (occupants.length) await electedOfficialsCollection(db).insertMany(occupants, { session });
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
  return { officials, owners };
}
