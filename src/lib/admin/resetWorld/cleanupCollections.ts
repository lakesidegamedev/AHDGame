import type { Db } from "mongodb";
import { PRESERVED_ACTIVITY_LOG_TYPES } from "@/lib/admin/resetContract/rules/preservedFields";
import { eraseActionHistory } from "@/lib/db/repositories/actionHistory";
import { activityLogCollection } from "@/lib/db/repositories/activityLog";
import { billsCollection } from "@/lib/db/repositories/bills";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { countersCollection } from "@/lib/db/repositories/counters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { statePartyElectionsCollection } from "@/lib/db/repositories/statePartyElections";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";

/** Runtime collections with counted deletes, partial cleanup, or in-place updates. */
export const RUNTIME_WIPE_SPECIAL_CASES: ReadonlySet<string> = new Set([
  // The singleton is rebuilt in place and retains operator and turn-runner state.
  "gameState",
  // Default parties retain their sequential IDs and counters.
  "counters",
  // The finalizer clears charters according to the incoming preset.
  "partyCharters",
  "electedOfficials",
  "elections",
  "electionCandidates",
  "npps",
  "actionLogs",
  "actionLogArchives",
  "bills",
  "stateBills",
  "statePartyElections",
  // Account history shares this collection with disposable world activity.
  "activityLog",
]);

export async function clearCountedRuntimeCollections(db: Db) {
  const officials = await electedOfficialsCollection(db).deleteMany({});
  const elections = await electionsCollection(db).deleteMany({});
  const candidates = await electionCandidatesCollection(db).deleteMany({});
  const npps = await nppsCollection(db).deleteMany({});
  const logs = await eraseActionHistory(db, {});
  const bills = await billsCollection(db).deleteMany({});
  const stateBills = await stateBillsCollection(db).deleteMany({});
  const statePartyElections = await statePartyElectionsCollection(db).deleteMany({});
  await activityLogCollection<{ type: string }>(db).deleteMany({
    type: { $nin: [...PRESERVED_ACTIVITY_LOG_TYPES] },
  });

  return {
    officialsDeleted: officials.deletedCount,
    electionsDeleted: elections.deletedCount,
    candidatesDeleted: candidates.deletedCount,
    nppsDeleted: npps.deletedCount,
    actionLogsCleared: logs.deletedCount,
    billsDeleted: bills.deletedCount,
    stateBillsDeleted: stateBills.deletedCount,
    statePartyElectionsDeleted: statePartyElections.deletedCount,
  };
}

export async function resetWorldCounters(db: Db) {
  // Retained default parties still own their IDs.
  await countersCollection(db).deleteMany({ _id: { $not: { $regex: /^party_/ } } });

  // Advance the imperial counter past all retained profiles.
  const imperialCounterRows = await imperialCharactersCollection(db)
    .aggregate<{ _id: null; maxSeq: number }>([
      { $group: { _id: null, maxSeq: { $max: "$sequentialId" } } },
    ])
    .toArray();
  const maxImperialId = imperialCounterRows[0]?.maxSeq;
  if (typeof maxImperialId === "number") {
    await countersCollection(db).updateOne(
      { _id: "imperial" },
      { $set: { seq: maxImperialId } },
      { upsert: true }
    );
  }
}

export async function clearReferenceCollections(db: Db) {
  // These seeders initialize missing rows, so teardown must clear old runtime values.
  await statePoliciesCollection(db).deleteMany({});
  await commodityPricesCollection(db).deleteMany({});
  await exchangeRatesCollection(db).deleteMany({});
  await centralBanksCollection(db).deleteMany({});
}
