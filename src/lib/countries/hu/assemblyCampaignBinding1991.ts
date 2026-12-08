/**
 * Hungarian Assembly campaigns freeze the registered electorate before counting.
 * All six regional races bind to one statutory receipt in a required transaction;
 * an incomplete legacy cohort remains pending rather than changing counting rules.
 */
import { type ClientSession, type Db } from "mongodb";
import type { Election } from "@/lib/db/types/election";
import type { CountryGameState, GameState } from "@/lib/db/types/gameState";
import type { State } from "@/lib/db/types/state";
import type { StateRegistrationPool } from "@/lib/db/types/stateRegistrationPool";
import { runRequiredTransaction } from "@/lib/db/runRequiredTransaction";
import { scalePoolToRegistered } from "@/lib/elections/rules/registration";
import { HU_1991_TERRITORIAL_DISTRICTS } from "./data/electoralDistricts1991";
import { STATE_POPULATION_FIELDS } from "@/lib/db/collections/states";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import type { Document } from "mongodb";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { stateRegistrationPoolCollection } from "@/lib/db/repositories/stateRegistrationPool";

export async function materializeHu1991CampaignBinding(input: {
  db: Db;
  session: ClientSession;
  cycle: number;
  now: Date;
}): Promise<boolean> {
  const { db, session, cycle, now } = input;
  if (
    !session.inTransaction() ||
    !Number.isSafeInteger(cycle) ||
    cycle < 1 ||
    !Number.isFinite(now.getTime())
  )
    throw new Error("Hungarian campaign binding needs an active transaction, cycle and time");
  const game = await gameStateCollection(db).findOne(
    { _id: "current" },
    { session, projection: { preset: 1 } }
  );
  if (game?.preset !== "1991-default") return false;
  const elections = await electionsCollection(db)
    .find(
      {
        countryId: "HU",
        electionType: "nationalAssembly",
        cycle,
        "hungarianAssemblyRound.round": { $ne: 2 },
        "hungarianAssemblyRound.byElection": { $exists: false },
        hungarianModernByElection: { $exists: false },
      },
      {
        session,
        projection: {
          state: 1,
          status: 1,
          electionYear: 1,
          hungarianAssemblyRound: 1,
          hungarianModernAssembly: 1,
        },
      }
    )
    .toArray();
  const regions = [...new Set(HU_1991_TERRITORIAL_DISTRICTS.map((row) => row.regionId))];
  if (
    elections.length !== 6 ||
    new Set(elections.map((row) => row.state)).size !== 6 ||
    elections.some(
      (row) =>
        !regions.includes(row.state) ||
        row.hungarianModernAssembly != null ||
        row.status === "cancelled"
    ) ||
    elections.every((row) => row.status === "resolved")
  )
    return false;
  const receiptId = `HU:mixed1989:${cycle}`;
  if (elections.some((row) => row.hungarianAssemblyRound)) {
    if (
      elections.some(
        (row) =>
          row.hungarianAssemblyRound?.receiptId !== receiptId ||
          row.hungarianAssemblyRound?.round !== 1 ||
          row.hungarianAssemblyRound?.ruleVersion !== "mixed-1989-v1" ||
          !Number.isSafeInteger(row.hungarianAssemblyRound?.registeredVoters) ||
          (row.hungarianAssemblyRound?.registeredVoters ?? 0) < 1
      )
    )
      throw new Error("Hungarian frozen campaign cohort is incomplete or changed");
    return false;
  }
  const country = await countryGameStatesCollection(db).findOne(
    { _id: "HU" },
    { session, projection: { huElectoralLaw1994SinceTurn: 1 } }
  );
  const electoralLaw =
    country?.huElectoralLaw1994SinceTurn != null
      ? ("mixed-1994-v1" as const)
      : ("mixed-1989-v1" as const);
  const states = await statesCollection(db)
    .find(
      { countryId: "HU" },
      {
        session,
        projection: STATE_POPULATION_FIELDS,
      }
    )
    .toArray();
  const pools = await stateRegistrationPoolCollection(db)
    .find(
      { countryId: "HU" },
      {
        session,
        projection: { stateId: 1, unregistered: 1 },
      }
    )
    .toArray();
  if (
    states.length !== 6 ||
    new Set(states.map((row) => String(row._id))).size !== 6 ||
    states.some((row) => !regions.includes(String(row._id))) ||
    new Set(pools.map((row) => row.stateId)).size !== pools.length
  )
    throw new Error("Hungarian registration requires one authoritative row per region");
  const poolMap = new Map(pools.map((row) => [row.stateId, row.unregistered]));
  const register = new Map(
    states.map((row) => {
      const eligible = row.votingEligiblePopulation ?? row.population;
      if (!Number.isSafeInteger(eligible) || eligible < 1)
        throw new Error("Invalid Hungarian regional electorate");
      const voters = Math.floor(scalePoolToRegistered(eligible, poolMap.get(String(row._id))));
      if (!Number.isSafeInteger(voters) || voters < 1)
        throw new Error("Hungarian region has no registered electorate");
      return [String(row._id), voters];
    })
  );
  const result = await electionsCollection(db).bulkWrite(
    elections.map((row) => ({
      updateOne: {
        filter: { _id: row._id, hungarianAssemblyRound: { $exists: false } },
        update: {
          $set: {
            hungarianAssemblyRound: {
              ruleVersion: "mixed-1989-v1" as const,
              ...(electoralLaw === "mixed-1994-v1" ? { electoralLaw } : {}),
              receiptId,
              round: 1 as const,
              registeredVoters: register.get(row.state)!,
              rootElectionId: row._id.toHexString(),
            },
            updatedAt: now,
          },
        },
      },
    })),
    { session }
  );
  if (result.modifiedCount !== 6)
    throw new Error("Hungarian campaign binding changed concurrently");
  await electionVoteTalliesCollection<Document>(db).updateMany(
    { electionId: { $in: elections.map((row) => row._id) }, finalized: { $ne: true } },
    {
      $set: { hungarianAssemblyBallot: true },
      $unset: { seatsEstimate: "" },
    },
    { session }
  );
  return true;
}

/** Read-only fast path avoids a transaction on already bound steady turns. */
export async function bindHu1991Campaigns(
  db: Db,
  now: Date,
  cycles?: readonly number[]
): Promise<number> {
  const game = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { preset: 1 } }
  );
  if (game?.preset !== "1991-default") return 0;
  const unbound = await electionsCollection(db)
    .find(
      {
        countryId: "HU",
        electionType: "nationalAssembly",
        status: { $in: ["upcoming", "active", "completed"] },
        hungarianAssemblyRound: { $exists: false },
        ...(cycles ? { cycle: { $in: cycles } } : {}),
        hungarianModernAssembly: { $exists: false },
      },
      { projection: { cycle: 1 } }
    )
    .toArray();
  let bound = 0;
  for (const cycle of new Set(
    unbound.map((row) => row.cycle).filter((value) => Number.isSafeInteger(value) && value >= 1)
  ))
    if (
      await runRequiredTransaction((session) =>
        materializeHu1991CampaignBinding({ db, session, cycle, now })
      )
    )
      bound += 6;
  return bound;
}
