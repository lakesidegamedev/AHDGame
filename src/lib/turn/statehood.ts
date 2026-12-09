import { withSessionDb, afterCommit } from "@/lib/db/sessionDb";
import type { Db, AnyBulkWriteOperation } from "mongodb";
import type { State } from "@/lib/db/types/state";
import type { GameState } from "@/lib/db/types/gameState";
import type {
  ElectedOfficial,
  PoliticalParty,
  Seat,
  SenateClass,
  StatePartyOrg,
  StateRegistrationPool,
} from "@/lib/db/types";
import { SENATE_CLASSES } from "@/lib/constants";
import { getHouseSeats } from "@/lib/constants/states";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { buildUsStateSeats } from "@/lib/admin/seed/seedSeats";
import { createSystemNewsPost } from "@/lib/news";
import { get1953USRegistrationSeed } from "@/lib/seeds/registration/registrationLanes1953";
import { getStatePartyOrgDocumentId } from "@/lib/db/partyLookup";
import {
  INITIAL_HOUSE_SEATS_ON_ADMISSION,
  TERRITORY_ADMISSIONS,
  buildAdmissionContent,
  decideAdmissions,
  type AdmissionDecision,
} from "@/lib/elections/statehoodAdmission";
import {
  buildMajorPartyOrgsForState,
  MAJOR_PARTY_ABBR_BY_SEQ_ID,
} from "@/lib/countries/us/data/usStatePartyOrg";
import { politicalParties as SEED_PARTIES } from "@/lib/seeds/reference/politicalParties";
import { logger } from "@/lib/observability/logger";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { getStatesCollection } from "@/lib/db/collections/states";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { seatsCollection } from "@/lib/db/repositories/seats";
import { stateRegistrationPoolCollection } from "@/lib/db/repositories/stateRegistrationPool";

/**
 * Canonical US seed name for each seeded abbreviation, used as a fallback when
 * a live world has renamed a party away from the abbreviation the registration
 * seeds still use (e.g. "REP" → "GOP" on the production world).
 */
const US_SEED_PARTY_NAME_BY_ABBR = new Map(
  SEED_PARTIES.filter(
    (p) => countryHasFeature("usTurn", p.countryId) && p.abbreviation && p.name
  ).map((p) => [p.abbreviation.toUpperCase(), p.name.trim().toLowerCase()] as const)
);

export interface StatehoodResult {
  ran: boolean;
  year?: number;
  admitted?: AdmissionDecision[];
}

/**
 * Evaluate statehood admission at most once per in-game year.
 *
 * The roll is keyed on the year and is idempotent on its own, so this guard is
 * about not repeating the work (and the write) on every turn of the year.
 */
export function shouldEvaluateStatehood(
  currentYear: number,
  lastStatehoodYear: number | undefined
): boolean {
  if (!Number.isFinite(currentYear)) return false;
  return currentYear > (lastStatehoodYear ?? -Infinity);
}

/**
 * Territories that could still be admitted in this world: known to the
 * admission table, absent from the preset's apportionment map (which is what
 * "not a state" means here), and not already admitted earlier in this game.
 */
export function pendingTerritories(preset: string | undefined, alreadyAdmitted: Set<string>) {
  const seats = getHouseSeats(preset);
  return TERRITORY_ADMISSIONS.filter(
    (t) => !(t.stateId in seats) && !alreadyAdmitted.has(t.stateId)
  );
}

/**
 * Statehood admission phase — the transition `runCensus` never had.
 *
 * `runCensus` reapportions among states that ALREADY hold seats, so a territory
 * seeded outside the apportionment map (Alaska and Hawaii under `1953-default`)
 * could never enter it. This rolls each pending territory's era-windowed
 * admission pressure once a year and, on success, writes the state into
 * existence: `admittedYear` (which `loadApportionment` reads) plus the
 * one-seat constitutional floor. The next census then reapportions the full 435
 * across the larger union, exactly as it does for any other seat change.
 *
 * A no-op for every preset from 1979 on, whose maps already carry both.
 */
/**
 * Give a newly admitted state the political furniture every other state got at
 * bootstrap: its seat rows and its vacant offices.
 *
 * Deliberately does NOT create elections. `ensurePerpetualElections` runs every
 * turn and already spawns any missing House / Senate-class / Governor /
 * stateSenate race on the canonical schedule for every state on its roster —
 * so once the state is on that roster (via `admittedYear`), its elections
 * appear through the same path, on the same calendar, as everyone else's.
 * Writing a second scheduling path here would be the risky way to do it.
 *
 * Idempotent: seats upsert by their deterministic `_id`, and officials are only
 * created for a state that has none.
 */
export async function seedAdmittedStatePolitics(
  db: Db,
  admitted: AdmissionDecision[],
  now: Date,
  preset?: string
): Promise<void> {
  if (admitted.length === 0) return;
  const stateIds = [...new Set(admitted.map((decision) => decision.stateId))];
  const parties = await politicalPartiesCollection(db)
    .find(
      { countryId: "US" },
      { projection: { countryId: 1, abbreviation: 1, name: 1, sequentialId: 1 } }
    )
    .toArray();
  const partyByAbbr = new Map(parties.map((party) => [party.abbreviation?.toUpperCase(), party]));
  const partyByName = new Map(parties.map((party) => [party.name?.trim().toLowerCase(), party]));
  const resolveSeedParty = (abbr: string): PoliticalParty | undefined => {
    const canonicalName = US_SEED_PARTY_NAME_BY_ABBR.get(abbr.toUpperCase());
    return (
      partyByAbbr.get(abbr.toUpperCase()) ??
      (canonicalName ? partyByName.get(canonicalName) : undefined)
    );
  };
  const existingOfficials = await electedOfficialsCollection(db)
    .find(
      { state: { $in: stateIds }, officeType: { $in: ["senate", "house"] } },
      { projection: { _id: 0, state: 1 } }
    )
    .toArray();
  const statesWithOfficials = new Set(existingOfficials.map((row) => row.state));
  const seatOps: AnyBulkWriteOperation<Seat>[] = [];
  const orgOps: AnyBulkWriteOperation<StatePartyOrg>[] = [];
  const registrationOps: AnyBulkWriteOperation<StatePartyOrg>[] = [];
  const poolOps: AnyBulkWriteOperation<StateRegistrationPool>[] = [];
  const officials: Omit<ElectedOfficial, "_id">[] = [];

  for (const stateId of stateIds) {
    for (const { _id, ...body } of buildUsStateSeats(
      stateId,
      INITIAL_HOUSE_SEATS_ON_ADMISSION,
      now
    )) {
      seatOps.push({ updateOne: { filter: { _id }, update: { $set: body }, upsert: true } });
    }
    const registrationSeed = get1953USRegistrationSeed(stateId);
    if (!registrationSeed) {
      throw new Error(`Statehood seed is missing 1953 registration data for ${stateId}`);
    }

    // Create the canonical major-party chapters skipped while this was a
    // territory. The 1953 registration overlay below then applies the more
    // detailed historical organization and registration shares.
    //
    // `buildMajorPartyOrgsForState` emits the SEEDED sequentialIds (democrat 1,
    // republican 2). Those are wrong in a world whose roster has moved on:
    // production has 2 as the Farmer-Labor Party and the Republicans at 6, so
    // writing the generated rows verbatim handed FLP the Republicans' starting
    // organisation in Alaska and Hawaii. Remap each row onto the party its
    // abbreviation actually resolves to before writing.
    const orgRows = buildMajorPartyOrgsForState(stateId, preset ?? DEFAULT_SEED_PRESET).flatMap(
      (org) => {
        const abbr = MAJOR_PARTY_ABBR_BY_SEQ_ID[org.partyId];
        const resolved = abbr ? resolveSeedParty(abbr) : undefined;
        if (!resolved) {
          logger.warn(
            "Statehood",
            `No US party matches major-party seed id ${org.partyId} (${abbr ?? "unknown"}) for ${stateId} — skipping its org chapter`
          );
          return [];
        }
        const seq = String(resolved.sequentialId);
        return seq === org.partyId
          ? [org]
          : [{ ...org, _id: getStatePartyOrgDocumentId(stateId, resolved), partyId: seq }];
      }
    );
    for (const { _id, ...body } of orgRows) {
      orgOps.push({
        updateOne: {
          filter: { _id },
          update: { $set: { ...body, updatedAt: now }, $setOnInsert: { createdAt: now } },
          upsert: true,
        },
      });
    }
    for (const share of registrationSeed.parties) {
      const party = resolveSeedParty(share.abbr);
      if (!party) {
        logger.warn(
          "Statehood",
          `No US party matches seed abbreviation "${share.abbr}" for ${stateId}, skipping its registration shares`
        );
        continue;
      }
      registrationOps.push({
        updateOne: {
          filter: { _id: getStatePartyOrgDocumentId(stateId, party) },
          update: {
            $set: {
              organization: share.org,
              registration: share.reg,
              hasPresence: true,
              updatedAt: now,
            },
          },
        },
      });
    }
    poolOps.push({
      updateOne: {
        filter: { _id: `US_${stateId}` },
        update: {
          $set: {
            countryId: "US",
            stateId,
            independent: registrationSeed.independent,
            unregistered: registrationSeed.unregistered,
            lastUpdatedTurn: 0,
            updatedAt: now,
          },
          $setOnInsert: { createdAt: now },
        },
        upsert: true,
      },
    });

    if (statesWithOfficials.has(stateId)) continue;
    for (const cls of (SENATE_CLASSES[stateId] ?? [1, 2]) as SenateClass[]) {
      officials.push({
        officeType: "senate",
        state: stateId,
        isAppointment: false,
        senateClass: cls,
        characterId: null,
        createdAt: now,
        updatedAt: now,
      });
    }
    for (let district = 1; district <= INITIAL_HOUSE_SEATS_ON_ADMISSION; district++) {
      officials.push({
        officeType: "house",
        state: stateId,
        isAppointment: false,
        district,
        characterId: null,
        createdAt: now,
        updatedAt: now,
      });
    }
  }
  await seatsCollection(db).bulkWrite(seatOps, { ordered: false });
  if (orgOps.length) await statePartyOrgCollection(db).bulkWrite(orgOps, { ordered: false });
  if (registrationOps.length) {
    // Two seed abbreviations can resolve to the same live party.
    await statePartyOrgCollection(db).bulkWrite(registrationOps);
  }
  await stateRegistrationPoolCollection(db).bulkWrite(poolOps, { ordered: false });
  if (officials.length) {
    await electedOfficialsCollection(db).insertMany(officials as ElectedOfficial[]);
  }
}

export async function runStatehoodAdmission(
  db: Db,
  _turn: number,
  currentYearOverride?: number
): Promise<StatehoodResult> {
  return withSessionDb(db, (tx) => admitInTransaction(tx, _turn, currentYearOverride));
}
async function admitInTransaction(
  db: Db,
  _turn: number,
  currentYearOverride?: number
): Promise<StatehoodResult> {
  const gameState = await (
    await getGameStateCollection(db)
  ).findOne({ _id: "current" } as Partial<GameState>);
  // Prefer the turn context's authoritative year: the persisted
  // gameState.currentYear is only stamped at turn end (#2059).
  const currentYear = currentYearOverride ?? gameState?.currentYear;
  if (
    currentYear === undefined ||
    !shouldEvaluateStatehood(currentYear, gameState?.lastStatehoodYear)
  ) {
    return { ran: false };
  }

  const preset = gameState?.preset;
  const candidateIds = TERRITORY_ADMISSIONS.map((t) => t.stateId);
  const existing = await (
    await getStatesCollection(db)
  )
    .find<{ _id: string; admittedYear?: number }>(
      { _id: { $in: candidateIds } },
      { projection: { _id: 1, admittedYear: 1 } }
    )
    .toArray();
  const alreadyAdmitted = new Set(
    existing.filter((s) => typeof s.admittedYear === "number").map((s) => s._id)
  );

  const pending = pendingTerritories(preset, alreadyAdmitted);
  if (pending.length === 0) {
    // Nothing can ever be admitted in this world — stamp the year so the query
    // above does not run again until the calendar moves.
    await (
      await getGameStateCollection(db)
    ).updateOne({ _id: "current" } as Partial<GameState>, {
      $set: { lastStatehoodYear: currentYear },
    });
    return { ran: true, year: currentYear, admitted: [] };
  }

  // Different worlds must diverge, so the roll is keyed on the iteration. A
  // world with no iteration stamp still needs a stable key.
  const iteration = gameState?.iteration
    ? `${gameState.iteration.type}-${gameState.iteration.number}`
    : "default";

  const admitted = decideAdmissions(pending, currentYear, iteration);

  if (admitted.length > 0) {
    const ops: AnyBulkWriteOperation<State>[] = admitted.map((d) => ({
      updateOne: {
        filter: { _id: d.stateId },
        update: {
          $set: {
            admittedYear: d.year,
            houseDistricts: INITIAL_HOUSE_SEATS_ON_ADMISSION,
          },
        },
      },
    }));
    await (await getStatesCollection(db)).bulkWrite(ops);
    await seedAdmittedStatePolitics(db, admitted, new Date(), preset);
  }

  await (
    await getGameStateCollection(db)
  ).updateOne({ _id: "current" } as Partial<GameState>, {
    $set: { lastStatehoodYear: currentYear },
  });

  if (admitted.length > 0) {
    await afterCommit(db, () =>
      createSystemNewsPost(buildAdmissionContent(admitted), "election", {
        title: `${admitted.map((d) => d.name).join(" and ")} Admitted to the Union`,
      })
    );
  }

  return { ran: true, year: currentYear, admitted };
}
