// Direct presidential races closed without a result.
//
// Opening a runoff inserted the finalists' new candidacies while their first
// round rows were still active, which the one-active-candidacy index refuses.
// The candidate sweep then closed the first round, and the retry read a race
// with votes but no candidates as "no votes" and emptied the presidency. An
// office weight of zero closed the Turkish race with no ballots counted at all.
//
// Half A (code): certify the result before touching candidacies, close round one
// before opening round two, and weigh ballots by the era's own office.
// Half B (this heal): hand each race back to that resolver. A race with votes is
// reopened with its certified result, so the next turn opens the runoff or seats
// the winner. A race that counted no ballots is held again over the runoff window.

import { ObjectId, type Db } from "mongodb";
import { MS_PER_TURN } from "@/lib/constants/turnTime";
import { getElectionsCollection } from "@/lib/db/collections/elections";
import { getElectedOfficialsCollection } from "@/lib/db/collections/electedOfficials";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import {
  DIRECT_PRESIDENT_RUNOFF_TURNS,
  DIRECT_TWO_ROUND_PRESIDENCIES,
  decideDirectNationalPresident,
} from "@/lib/elections/resolution/directNationalPresidentResolution";
import type { TwoRoundDecision } from "@/lib/elections/rules/twoRoundPresident";
import type { Defect, DetectResult, HealPlan, HealResult, VerifyResult } from "../types";

interface StrandedRace {
  electionId: string;
  tallyId: string;
  countryId: string;
  /** null when no ballot was counted and the race has to be held again. */
  decision: Exclude<TwoRoundDecision, { outcome: "no_votes" }> | null;
  /** Candidacies reopened for a race held again. */
  reopen: string[];
}

interface Scan {
  races: StrandedRace[];
  blocked: string[];
}

const personId = (c: ElectionCandidate) => String(c.isNPP ? c.nppId : c.characterId);

async function scan(db: Db): Promise<Scan> {
  const elections = await getElectionsCollection(db);
  const all = await elections
    .find({
      countryId: { $in: [...DIRECT_TWO_ROUND_PRESIDENCIES] as Election["countryId"][] },
      electionType: { $in: ["president", "special_president"] },
    })
    .sort({ createdAt: -1 })
    .toArray();
  // Only a country's latest race matters: anything newer already supersedes it.
  const latest = new Map<string, Election>();
  for (const e of all) if (!latest.has(String(e.countryId))) latest.set(String(e.countryId), e);
  const closed = [...latest.values()].filter(
    (e) => e.electionType === "president" && e.status === "resolved"
  );
  if (closed.length === 0) return { races: [], blocked: [] };

  const ids = closed.map((e) => e._id);
  const [tallies, candidates, holders] = await Promise.all([
    electionVoteTalliesCollection(db)
      .find({ electionId: { $in: ids } }, { projection: { turnSnapshots: 0 } })
      .toArray(),
    electionCandidatesCollection(db)
      .find({ electionId: { $in: ids } })
      .toArray(),
    (await getElectedOfficialsCollection(db))
      .find(
        { officeType: "president", countryId: { $in: closed.map((e) => e.countryId) } },
        { projection: { countryId: 1, characterId: 1, nppId: 1 } }
      )
      .toArray(),
  ]);
  const people = candidates.flatMap((c) => [c.characterId, c.nppId].filter((id) => id != null));
  const busyRows = await electionCandidatesCollection(db)
    .find({
      status: "active",
      electionId: { $nin: ids },
      $or: [{ characterId: { $in: people } }, { nppId: { $in: people } }],
    } as Record<string, unknown>)
    .toArray();
  const busy = new Set(busyRows.map(personId));

  const result: Scan = { races: [], blocked: [] };
  for (const election of closed) {
    const countryId = String(election.countryId);
    const tally = tallies.find((t) => String(t.electionId) === String(election._id));
    // A properly certified race records its decision or the turn it resolved.
    if (!tally || tally.resolvedAtTurn != null || tally.directPresidentialResult) continue;
    const field = candidates.filter((c) => String(c.electionId) === String(election._id));
    const standing = field.filter((c) => String(c._id) in (tally.totalVotes ?? {}));
    const holder = holders.find((h) => h.countryId === election.countryId);
    const holderId = holder?.characterId ?? holder?.nppId;
    if (holderId != null && standing.some((c) => personId(c) === String(holderId))) continue;

    const decision = decideDirectNationalPresident(
      countryId,
      Object.fromEntries(
        standing.map((c) => [String(c._id), tally.totalVotes[String(c._id)] ?? 0])
      ),
      election.specialPresidentRound === 2 ? 2 : 1
    );
    const base = { electionId: String(election._id), tallyId: String(tally._id), countryId };
    if (decision.outcome === "no_votes") {
      const reopen = standing.filter((c) => !busy.has(personId(c)));
      if (reopen.length < 2)
        result.blocked.push(`${countryId}: fewer than two candidates are free`);
      else result.races.push({ ...base, decision: null, reopen: reopen.map((c) => String(c._id)) });
      continue;
    }
    const needed = decision.outcome === "runoff" ? decision.finalistIds : [decision.winnerId];
    const unavailable = standing.filter(
      (c) => needed.includes(String(c._id)) && busy.has(personId(c))
    );
    if (unavailable.length > 0)
      result.blocked.push(`${countryId}: a finalist is standing in another race`);
    else result.races.push({ ...base, decision, reopen: [] });
  }
  return result;
}

const describeRace = (race: StrandedRace) =>
  `${race.countryId}: ${
    race.decision === null
      ? `held again with ${race.reopen.length} candidates`
      : race.decision.outcome === "runoff"
        ? "runoff opens next turn"
        : "winner seated next turn"
  }`;

async function detect(db: Db): Promise<DetectResult> {
  const { races, blocked } = await scan(db);
  return {
    affected: races.length + blocked.length,
    sample: races.map(({ countryId, electionId, decision }) => ({
      countryId,
      electionId,
      outcome: decision?.outcome ?? "held again",
    })),
    notes: blocked,
  };
}

async function plan(db: Db): Promise<HealPlan> {
  const { races, blocked } = await scan(db);
  return {
    affected: races.length,
    touched: [
      { collection: "elections", ids: races.map((r) => r.electionId) },
      { collection: "electionVoteTallies", ids: races.map((r) => r.tallyId) },
      { collection: "electionCandidates", ids: races.flatMap((r) => r.reopen) },
    ],
    moneyDelta: 0,
    summary: `reopen ${races.length} presidential race(s) that closed without a result`,
    notes: [...races.map(describeRace), ...blocked.map((b) => `skipped ${b}`)],
    payload: races,
  };
}

async function apply(db: Db, healPlan: HealPlan, ctx: { now: Date }): Promise<HealResult> {
  const approved = new Set((healPlan.payload as StrandedRace[]).map((r) => r.electionId));
  // Rescan so a race that moved on after planning is left alone.
  const { races: current } = await scan(db);
  const races = current.filter((r) => approved.has(r.electionId));
  if (races.length === 0) return { documentsScanned: current.length, documentsUpdated: 0 };
  const turn =
    (await (await getGameStateCollection(db)).findOne({ _id: "current" }))?.currentTurn ?? 0;
  const { now } = ctx;
  const recount = races.filter((r) => r.decision !== null);
  const rerun = races.filter((r) => r.decision === null);

  // Tallies and candidacies go first: an election reopened before them would
  // be resolved again from the state this heal is repairing.
  await electionVoteTalliesCollection(db).bulkWrite(
    races.map((r) => ({
      updateOne: {
        filter: { _id: new ObjectId(r.tallyId) },
        update: {
          $set: {
            finalized: false,
            updatedAt: now,
            ...(r.decision ? { directPresidentialResult: r.decision } : {}),
          },
        },
      },
    }))
  );
  if (rerun.length > 0) {
    await electionCandidatesCollection(db).updateMany(
      { _id: { $in: rerun.flatMap((r) => r.reopen.map((id) => new ObjectId(id))) } },
      { $set: { status: "active" }, $unset: { withdrawnAt: "" } }
    );
  }
  const elections = await getElectionsCollection(db);
  // A certified result carries its own round clock, so only the status moves.
  await elections.updateMany(
    { _id: { $in: recount.map((r) => new ObjectId(r.electionId)) }, status: "resolved" },
    { $set: { status: "completed", resolving: false, updatedAt: now } }
  );
  await elections.updateMany(
    { _id: { $in: rerun.map((r) => new ObjectId(r.electionId)) }, status: "resolved" },
    {
      $set: {
        status: "active",
        resolving: false,
        startTurn: turn,
        primaryEndTurn: turn,
        endTurn: turn + DIRECT_PRESIDENT_RUNOFF_TURNS,
        startTime: now,
        primaryEndTime: now,
        endTime: new Date(now.getTime() + DIRECT_PRESIDENT_RUNOFF_TURNS * MS_PER_TURN),
        durationHours: DIRECT_PRESIDENT_RUNOFF_TURNS,
        primaryDurationHours: 0,
        updatedAt: now,
      },
    }
  );
  return {
    documentsScanned: current.length,
    documentsUpdated: races.length * 2 + rerun.flatMap((r) => r.reopen).length,
    notes: races.map(describeRace),
  };
}

async function verify(db: Db): Promise<VerifyResult> {
  const { races, blocked } = await scan(db);
  return {
    ok: races.length === 0,
    remaining: races.length,
    notes:
      blocked.length > 0 ? blocked : ["every direct presidential race has a result or a ballot"],
  };
}

export const defect: Defect = {
  id: "AHD-direct-president-runoffs",
  title: "Direct presidential races closed without a runoff or a winner",
  severity: "P1",
  codeFix: { pr: 10278, mergedTo: "development" },
  seedFix: {
    status: "not-needed",
    files: ["src/lib/elections/resolution/directNationalPresidentResolution.ts"],
    note: "the seed opens the first round correctly; only resolution closed it without a result",
  },
  envs: ["dev", "sandbox", "prod"],
  idempotent: true,
  guards: ["turn-lock-free", "max-affected:10"],
  detect,
  plan,
  apply,
  verify,
};
