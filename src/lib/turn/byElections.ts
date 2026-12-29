import { withCampaignRules } from "@/lib/campaignTargeting/rules";
import { ObjectId } from "mongodb";
import type { Db } from "@/lib/mongodb";
import type { Election } from "@/lib/db/types";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { getCountryAccessFromDb } from "@/lib/countryAccess";
import { getSeatIdFromElection } from "@/lib/seats/seatId";
import {
  reconcileLieutenantGovernorOffices,
  seatActingLieutenantGovernor,
} from "@/lib/governorOffice/lieutenantGovernor";
import { turnToWallClock } from "@/lib/elections/canonicalCycle";
import { getElectionsCollection } from "@/lib/db/collections/elections";
import { getElectedOfficialsCollection } from "@/lib/db/collections/electedOfficials";
import { logger } from "@/lib/observability/logger";

/**
 * By-elections: fill a seat that goes VACANT MID-TERM (resignation, retirement,
 * death, impeachment) with an off-calendar special election, instead of
 * leaving it empty until the next canonical cycle.
 *
 * Scope: regional chief executives (`officeType: "governor"`) in
 * `BY_ELECTION_COUNTRIES`. One holder per region makes a single-seat special
 * election unambiguous. Multi-seat delegations (US House, stateSenate) and DE
 * list-seat promotion are deferred.
 *
 * Uses a DISTINCT electionType (`special_governor`) so it lands in its own
 * group in `cleanupDuplicateElections` and is invisible to
 * `ensurePerpetualElections`; the regular governor cycle is neither deleted nor
 * blocked. The winner seats as a plain `governor` via the electionType->officeType
 * switch in generalResolution.
 */

export const SPECIAL_GOVERNOR_ELECTION_TYPE = "special_governor";
/**
 * A by-election needs a filing/primary window: the candidate-entry route only
 * accepts filings while the primary is open (`primaryEnded === false`). Opening
 * straight to the general (primaryEndTurn === startTurn) makes `primaryEnded`
 * true immediately, so NOBODY could file and every by-election resolved empty.
 * So it runs like a compressed regular race: a short filing/primary window, then
 * a general. The generic (non-president, seatId-based) primary + general
 * resolvers pick it up by type-agnostic paths.
 */
export const SPECIAL_GOVERNOR_FILING_TURNS = 24;
export const SPECIAL_GOVERNOR_GENERAL_TURNS = 24;
/**
 * After a by-election resolves (including one nobody contested), wait this many
 * turns before spawning another for the same seat — otherwise an uncontested
 * vacancy would re-spawn a special election every turn forever.
 */
export const BY_ELECTION_RETRY_COOLDOWN_TURNS = 48;

/**
 * Does a live regular race for the seat make a by-election redundant? Only
 * when it resolves before a by-election spawned now could. Perpetual regular
 * races sit `active` for their whole term, so "a regular race is live" holds
 * almost every turn; gating on that alone suppressed every by-election and
 * left vacated seats empty until the next general. A race with no numeric
 * `endTurn` keeps the old conservative answer.
 */
export function regularRaceFillsSeatFirst(
  race: Pick<Election, "endTurn">,
  currentTurn: number,
  byElectionTurns: number
): boolean {
  if (typeof race.endTurn !== "number") return true;
  return race.endTurn <= currentTurn + byElectionTurns;
}

/**
 * Countries whose regional chief executive is watched for mid-term vacancies.
 * Status-gated countries (RU) are additionally checked for beta/active at
 * runtime so a coming-soon world never spawns specials.
 */
export const BY_ELECTION_COUNTRIES: readonly CountryId[] = ["US", "RU"];

/** Countries whose runtime status (beta/active) gates the watcher. */
const STATUS_GATED_COUNTRIES: ReadonlySet<CountryId> = new Set(["RU"]);

/**
 * Spawn one governor by-election for a vacant state seat. Timing is set directly
 * (not via the canonical scheduler): a filing/primary window opens now, then a
 * general. Candidates file during the primary window (the entry route requires
 * `primaryEnded === false`); the generic primary + general resolvers then run.
 */
export async function spawnGovernorByElection(
  db: Db,
  state: string,
  currentTurn: number,
  now: Date,
  countryId: CountryId = "US"
): Promise<ObjectId> {
  const primaryEndTurn = currentTurn + SPECIAL_GOVERNOR_FILING_TURNS;
  const endTurn = primaryEndTurn + SPECIAL_GOVERNOR_GENERAL_TURNS;
  const doc: Election = {
    _id: new ObjectId(),
    electionType: SPECIAL_GOVERNOR_ELECTION_TYPE,
    state,
    countryId,
    seatId: getSeatIdFromElection({
      countryId,
      electionType: SPECIAL_GOVERNOR_ELECTION_TYPE,
      state,
    }),
    // Off-calendar: use the current turn as a unique cycle marker so the
    // historical race id (seatId-c<cycle>) never collides with a regular cycle.
    cycle: currentTurn,
    status: "active",
    totalSeats: 1,
    startTurn: currentTurn,
    primaryEndTurn,
    endTurn,
    startTime: now,
    primaryEndTime: turnToWallClock(primaryEndTurn, now, currentTurn),
    endTime: turnToWallClock(endTurn, now, currentTurn),
    durationHours: SPECIAL_GOVERNOR_FILING_TURNS + SPECIAL_GOVERNOR_GENERAL_TURNS,
    primaryDurationHours: SPECIAL_GOVERNOR_FILING_TURNS,
    createdAt: now,
    updatedAt: now,
  };
  await (await getElectionsCollection(db)).insertOne(withCampaignRules(doc));
  return doc._id;
}

/**
 * Turn phase: spawn governor by-elections for mid-term vacancies. Must run AFTER
 * `electionResolution` + `perpetualElections` so it reads settled seat state.
 *
 * A seat is a mid-term vacancy iff a `governor` official ROW exists for the state
 * with no holder (characterId null AND nppId null) — the tombstone left by
 * resignExecutiveOffice / retireCharacter. A state that has simply never seated a
 * governor has NO row and is filled by the regular cycle, so it is skipped (no
 * flood of specials at game start).
 */
async function loadGovernorRaceMaps(
  elections: Awaited<ReturnType<typeof getElectionsCollection>>,
  scope: ReturnType<typeof officialsCountryScope>,
  vacantStates: string[]
) {
  const [regularRows, specialRows] = await Promise.all([
    elections
      .find({
        ...scope,
        state: { $in: vacantStates },
        electionType: "governor",
        status: { $in: ["active", "upcoming"] },
      })
      .sort({ endTurn: 1 })
      .toArray(),
    elections
      .find({
        ...scope,
        state: { $in: vacantStates },
        electionType: SPECIAL_GOVERNOR_ELECTION_TYPE,
      })
      .sort({ endTurn: -1 })
      .toArray(),
  ]);
  const earliestRegularByState = new Map<string, (typeof regularRows)[number]>();
  for (const row of regularRows) {
    if (row.state && !earliestRegularByState.has(row.state)) {
      earliestRegularByState.set(row.state, row);
    }
  }
  const latestSpecialByState = new Map<string, (typeof specialRows)[number]>();
  for (const row of specialRows) {
    if (row.state && !latestSpecialByState.has(row.state)) {
      latestSpecialByState.set(row.state, row);
    }
  }
  return { earliestRegularByState, latestSpecialByState };
}

export async function processByElectionWatcher(
  db: Db,
  currentTurn: number,
  now: Date
): Promise<{ spawned: number }> {
  const officials = await getElectedOfficialsCollection(db);
  const elections = await getElectionsCollection(db);

  let spawned = 0;
  for (const countryId of BY_ELECTION_COUNTRIES) {
    // Status-gated countries (RU): only watch runtime-live worlds, so an
    // admin removal in a coming-soon country never spawns a special.
    if (STATUS_GATED_COUNTRIES.has(countryId)) {
      const { status } = await getCountryAccessFromDb(db, countryId);
      if (status !== "beta" && status !== "active") continue;
    }
    const scope = officialsCountryScope(countryId);

    const govRows = await officials.find({ officeType: "governor", ...scope }).toArray();
    const vacancies = govRows.filter(
      (row) => row.state && (row.isActing || (row.characterId == null && row.nppId == null))
    );
    if (countryId === COUNTRY_CONFIGS.US.id) {
      await Promise.all(
        vacancies
          .filter((row) => row.lieutenantGovernor && !row.isActing)
          .map((row) => seatActingLieutenantGovernor(db, row, now))
      );
      await reconcileLieutenantGovernorOffices(db, now);
    }
    const vacantStates = [...new Set(vacancies.map((row) => row.state!))];
    if (vacantStates.length === 0) continue;

    const { earliestRegularByState, latestSpecialByState } = await loadGovernorRaceMaps(
      elections,
      scope,
      vacantStates
    );

    for (const state of vacantStates) {
      // Suppress only if the live regular race resolves before a by-election
      // could: the seat fills on schedule and a by-election would race it. A
      // regular race further out than that leaves the seat empty for most of
      // a term, so the by-election runs and its winner serves until then.
      const liveRegular = earliestRegularByState.get(state);
      if (
        liveRegular &&
        regularRaceFillsSeatFirst(
          liveRegular,
          currentTurn,
          SPECIAL_GOVERNOR_FILING_TURNS + SPECIAL_GOVERNOR_GENERAL_TURNS
        )
      ) {
        continue;
      }

      // Suppress if a special is live, or one resolved within the cooldown (an
      // uncontested by-election leaves the seat vacant — don't re-spawn every turn).
      const lastSpecial = latestSpecialByState.get(state);
      if (lastSpecial) {
        if (lastSpecial.status === "active" || lastSpecial.status === "upcoming") continue;
        if ((lastSpecial.endTurn ?? 0) > currentTurn - BY_ELECTION_RETRY_COOLDOWN_TURNS) continue;
      }

      await spawnGovernorByElection(db, state, currentTurn, now, countryId);
      spawned++;
    }
  }

  if (spawned > 0) {
    logger.info("Turn", `Spawned ${spawned} governor by-election(s)`);
  }
  return { spawned };
}
