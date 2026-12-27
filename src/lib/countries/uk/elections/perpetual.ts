import { yearOfTurn } from "@/lib/utils/gameDate";
import { readUKDevolutionState } from "../devolution/service";
import { executiveCycleAnchor } from "../devolution/rules";
import { withCampaignRules } from "@/lib/campaignTargeting/rules";
import { type AnyBulkWriteOperation } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { Election, ElectionStatus } from "@/lib/db/types/election";
import type { State } from "@/lib/db/types/state";
import { UK_REGIONAL_COUNCIL_SEATS } from "@/lib/constants";
import { getUkCommonsSeats } from "@/lib/constants/states";
import { DEFAULT_DURATIONS } from "@/lib/constants/electionDurations";
import { pickNextCanonicalCycle, turnToWallClock } from "@/lib/elections/canonicalCycle";
import { getSeatIdFromElection } from "@/lib/seats/seatId";
import {
  getUKRegionalCouncilCycle1EndTurn,
  getUKRegionalCouncilElectionYear,
} from "@/lib/countries/uk/elections/regionalCouncilStagger";
import { snapElectionResolutionYear } from "@/lib/turn/rules/snapElection";
import { planNextLowerChamberCycle, shiftedAnchorTurn } from "@/lib/elections/snapShift";
import {
  endTimeToLarpTurn,
  getCurrentTurnAndCtx,
  getGeneralWindow,
  justResolvedInSameTurn,
  sendBatchedElectionAnnouncements,
} from "@/lib/elections/scheduling/engine";
import {
  UK_GOVERNOR_REGIONS,
  ensureRegionalGovernorElections,
} from "@/lib/elections/scheduling/shared";
import { statesCollection } from "@/lib/db/repositories/states";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { logger } from "@/lib/observability/logger";

/**
 * Ensure every UK region has an active/upcoming Commons election.
 *
 * Spawns anchor to the canonical LARP schedule via
 * {@link pickNextCanonicalCycle}. A regular fast-forward stays on calendar
 * (endTurn = anchors.ukCommons + (N - 1) x UK_COMMONS_CYCLE_PERIOD_HOURS). A
 * snap election resets the term clock: the post-snap regular ends at
 * `snap.endTurn + 240`, and later regulars count from that shifted schedule
 * until another snap. The stamp is the scheduled turn, so admin acceleration
 * cannot drag the calendar. See `planNextLowerChamberCycle`.
 *
 * If currentTurn has eaten too deep into the next canonical window, the spawner
 * walks forward rather than producing a stub race.
 */
export async function ensureUKElections(now: Date, inFlightTurn?: number): Promise<void> {
  const db = await getDb();
  const { currentTurn: persistedTurn, ctx } = await getCurrentTurnAndCtx(db);
  const currentTurn = inFlightTurn ?? persistedTurn;
  const commonsSeatsByRegion = getUkCommonsSeats(ctx.preset);

  const ukRegions = await statesCollection(db)
    .find({ countryId: "UK" }, { projection: { _id: 1, houseDistricts: 1 } })
    .toArray();
  const regionIds = ukRegions.map((r) => r._id as string);
  const regionHouseSeats = new Map<string, number | undefined>(
    ukRegions.map((r) => [r._id as string, (r as State).houseDistricts])
  );

  if (regionIds.length === 0) return;

  // Include snap_commons so a live snap suppresses spawning a regular, and a
  // resolved snap contributes to cycle-period / cycle-number calculations.
  const liveElections = await electionsCollection(db)
    .find({
      countryId: "UK",
      electionType: { $in: ["commons", "snap_commons"] },
      status: { $in: ["active", "upcoming"] },
    })
    .toArray();

  // Heal live races whose totalSeats does not match the era's expected map.
  // Without this, projections read the wrong totalSeats until the next cycle.
  const seatHealOps: AnyBulkWriteOperation<Election>[] = liveElections.flatMap((e) => {
    const expected = e.state ? commonsSeatsByRegion[e.state] : undefined;
    if (expected == null || e.totalSeats === expected) return [];
    return [
      {
        updateOne: {
          filter: { _id: e._id },
          update: { $set: { totalSeats: expected, updatedAt: now } },
        },
      },
    ];
  });
  const liveCommons = new Set(liveElections.map((e) => e.state));

  const completedElections = await electionsCollection(db)
    .find({
      countryId: "UK",
      electionType: { $in: ["commons", "snap_commons"] },
      status: { $in: ["completed", "resolved"] },
    })
    .sort({ updatedAt: -1 })
    .toArray();

  function lastCompleted(regionId: string): Election | undefined {
    return completedElections.find((e) => e.state === regionId);
  }

  // Existing post-snap races can retain the old canonical cycle's year even
  // though their deadline shifted, and races spawned before the shifted term
  // clock was persisted lack the stamp their successor anchors to. Repair only
  // those two fields, preserving timers.
  for (const live of liveElections) {
    const prev = lastCompleted(live.state);
    if (live.electionType !== "commons" || live.endTurn == null) continue;
    if (live.cycle !== (prev?.cycle ?? 0) + 1) continue;
    const anchor = shiftedAnchorTurn(prev, "commons", "snap_commons", (endTime) =>
      endTimeToLarpTurn(endTime, now, currentTurn)
    );
    if (anchor == null) continue;
    const electionYear = snapElectionResolutionYear(live.endTurn, ctx);
    const $set: Partial<Election> = {};
    if (live.electionYear !== electionYear) $set.electionYear = electionYear;
    if (live.shiftedScheduleEndTurn == null) $set.shiftedScheduleEndTurn = live.endTurn;
    if (Object.keys($set).length === 0) continue;
    seatHealOps.push({
      updateOne: { filter: { _id: live._id }, update: { $set: { ...$set, updatedAt: now } } },
    });
  }
  if (seatHealOps.length > 0) {
    await electionsCollection(db).bulkWrite(seatHealOps);
    logger.info("Turn", "Healed Commons fields", {
      countryId: "UK",
      healedCount: seatHealOps.length,
    });
  }

  const dur = DEFAULT_DURATIONS.commons.durationHours;
  const genDur = getGeneralWindow("commons");

  const toInsert: Omit<Election, "_id">[] = [];

  for (const regionId of regionIds) {
    if (liveCommons.has(regionId)) continue;

    const prev = lastCompleted(regionId);
    if (justResolvedInSameTurn(prev, now, currentTurn)) continue;

    // Snap shift: a called snap, and every regular spawned on its shifted
    // term clock, anchors the next regular. See `planNextLowerChamberCycle`.
    const plan = planNextLowerChamberCycle({
      electionType: "commons",
      snapType: "snap_commons",
      prev,
      currentTurn,
      ctx,
      endTimeToTurn: (endTime) => endTimeToLarpTurn(endTime, now, currentTurn),
    });
    if (!plan) continue;
    const { spawn } = plan;

    // Open the primary immediately so players can campaign throughout the term.
    const startTurn = currentTurn;
    const startTime = now;
    const primaryEndTime = turnToWallClock(spawn.primaryEndTurn, now, currentTurn);
    const endTime = turnToWallClock(spawn.endTurn, now, currentTurn);
    const status: "active" | "upcoming" = "active";

    toInsert.push({
      countryId: "UK",
      electionType: "commons",
      state: regionId,
      seatId: getSeatIdFromElection({ countryId: "UK", electionType: "commons", state: regionId }),
      cycle: spawn.cycle,
      electionYear: plan.electionYear,
      ...(plan.shiftedScheduleEndTurn != null && {
        shiftedScheduleEndTurn: plan.shiftedScheduleEndTurn,
      }),
      status,
      totalSeats:
        commonsSeatsByRegion[regionId] ??
        (regionId.endsWith("_ALL") ? regionHouseSeats.get(regionId) : undefined) ??
        prev?.totalSeats ??
        1,
      startTime,
      primaryEndTime,
      endTime,
      startTurn,
      primaryEndTurn: spawn.primaryEndTurn,
      endTurn: spawn.endTurn,
      durationHours: dur,
      primaryDurationHours: dur - genDur,
      createdAt: now,
      updatedAt: now,
    });
  }

  if (toInsert.length === 0) return;

  // Guard against duplicates (same safety as ensurePerpetualElections)
  const orFilters = toInsert.map((e) => ({
    electionType: "commons" as const,
    state: e.state,
    status: { $in: ["active", "upcoming"] as ElectionStatus[] },
  }));

  const existing = await electionsCollection(db)
    .find({ $or: orFilters }, { projection: { state: 1 } })
    .toArray();
  const existingStates = new Set(existing.map((e) => e.state));

  const toActuallyInsert = toInsert.filter((e) => !existingStates.has(e.state));

  if (toActuallyInsert.length > 0) {
    await electionsCollection(db).insertMany(toActuallyInsert.map(withCampaignRules) as Election[]);
    logger.info("Turn", "Spawned missing Commons elections", {
      countryId: "UK",
      electionCount: toActuallyInsert.length,
    });

    // Discord: notify about newly opened UK elections (batched by type)
    sendBatchedElectionAnnouncements(toActuallyInsert, now);
  }
}

/**
 * Ensure every UK region has an active or upcoming regionalCouncil election.
 *
 * Councils are split across five annual cohorts, each retaining a five-year
 * term. The transition/founding cycle 0 is synchronized; every later cycle
 * uses the region's cohort anchor. Cohort 5 lands with the next Commons
 * election while cohorts 1-4 form the annual midterms.
 */
export async function ensureUKRegionalCouncilElections(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  const db = await getDb();
  const { currentTurn: persistedTurn, ctx, regionMode } = await getCurrentTurnAndCtx(db);
  const currentTurn = inFlightTurn ?? persistedTurn;

  const ukRegions = await statesCollection(db)
    .find({ countryId: "UK" }, { projection: { _id: 1 } })
    .toArray();
  // Suppress redundant regional councils on 1-region UK_ALL in RP mode.
  if (regionMode === "rp" && ukRegions.length <= 1) return;

  // Self-heal stale stateSenateSeats (e.g. 1991 seed drift) so legislature pages
  // and elections agree on regional council chamber sizes.
  const seatSyncOps: AnyBulkWriteOperation<State>[] = Object.entries(UK_REGIONAL_COUNCIL_SEATS).map(
    ([regionId, seats]) => ({
      updateOne: {
        filter: { _id: regionId, countryId: "UK", stateSenateSeats: { $ne: seats } },
        update: { $set: { stateSenateSeats: seats } },
      },
    })
  );
  if (seatSyncOps.length > 0) {
    await statesCollection(db).bulkWrite(seatSyncOps, { ordered: false });
  }

  const devolution = await readUKDevolutionState(db, ctx.startingYear);
  const regionIds = ukRegions.map((r) => r._id as string);

  if (regionIds.length === 0) return;

  const liveElections = await electionsCollection(db)
    .find({ electionType: "regionalCouncil", status: { $in: ["active", "upcoming"] } })
    .toArray();
  const liveCouncils = new Set(liveElections.map((e) => e.state));

  const completedElections = await electionsCollection(db)
    .find({ electionType: "regionalCouncil", status: { $in: ["completed", "resolved"] } })
    .sort({ updatedAt: -1 })
    .toArray();

  function lastCompleted(regionId: string): Election | undefined {
    return completedElections.find((e) => e.state === regionId);
  }

  const dur = DEFAULT_DURATIONS.regionalCouncil.durationHours;
  const genDur = getGeneralWindow("regionalCouncil");

  const toInsert: Omit<Election, "_id">[] = [];

  for (const regionId of regionIds) {
    const peace = regionId === "NIR" ? devolution.northernIrelandPeace : undefined;
    if (peace && !devolution.regions.NIR.active) continue;
    const peaceAnchor =
      peace?.assemblyFirstElectionEndTurn === undefined
        ? undefined
        : executiveCycleAnchor(
            {
              active: true,
              firstCycle: peace.assemblyFirstCycle ?? 1,
              firstElectionEndTurn: peace.assemblyFirstElectionEndTurn,
            },
            dur
          );
    if (liveCouncils.has(regionId)) continue;

    const prev = lastCompleted(regionId);
    if (justResolvedInSameTurn(prev, now, currentTurn)) continue;

    // Spawn independently on the region's annual-cohort anchor.
    const spawn = pickNextCanonicalCycle({
      electionType: "regionalCouncil",
      prevCycle: Math.max(prev?.cycle ?? 0, (peace?.assemblyFirstCycle ?? 1) - 1),
      currentTurn,
      ctx: peaceAnchor === undefined ? ctx : { ...ctx, preIterationActive: false },
      customCycle1EndTurn: peaceAnchor ?? getUKRegionalCouncilCycle1EndTurn(regionId, ctx),
    });
    if (!spawn) continue;

    // Open the primary immediately. The general close remains on the cohort's
    // canonical annual slot while filing uses the otherwise idle interval.
    const startTurn = currentTurn;
    const startTime = now;
    const primaryEndTime = turnToWallClock(spawn.primaryEndTurn, now, currentTurn);
    const endTime = turnToWallClock(spawn.endTurn, now, currentTurn);
    const status: "active" | "upcoming" = "active";

    toInsert.push({
      countryId: "UK",
      electionType: "regionalCouncil",
      state: regionId,
      seatId: getSeatIdFromElection({
        countryId: "UK",
        electionType: "regionalCouncil",
        state: regionId,
      }),
      cycle: spawn.cycle,
      electionYear:
        peaceAnchor === undefined
          ? getUKRegionalCouncilElectionYear(regionId, spawn.cycle, ctx)
          : yearOfTurn(spawn.endTurn, ctx.startingYear, {
              preIterationTurns: ctx.preIterationTurns,
            }),
      status,
      totalSeats: prev?.totalSeats ?? UK_REGIONAL_COUNCIL_SEATS[regionId] ?? 1,
      startTime,
      primaryEndTime,
      endTime,
      startTurn,
      primaryEndTurn: spawn.primaryEndTurn,
      endTurn: spawn.endTurn,
      durationHours: dur,
      primaryDurationHours: dur - genDur,
      createdAt: now,
      updatedAt: now,
    });
  }

  if (toInsert.length === 0) return;

  // Guard against duplicates (same safety as ensureUKElections)
  const orFilters = toInsert.map((e) => ({
    electionType: "regionalCouncil" as const,
    state: e.state,
    status: { $in: ["active", "upcoming"] as ElectionStatus[] },
  }));

  const existing = await electionsCollection(db)
    .find({ $or: orFilters }, { projection: { state: 1 } })
    .toArray();
  const existingStates = new Set(existing.map((e) => e.state));

  const toActuallyInsert = toInsert.filter((e) => !existingStates.has(e.state));

  if (toActuallyInsert.length > 0) {
    await electionsCollection(db).insertMany(toActuallyInsert.map(withCampaignRules) as Election[]);
    logger.info("Turn", "Spawned missing Regional Council elections", {
      countryId: "UK",
      electionCount: toActuallyInsert.length,
    });

    // Discord: notify about newly opened UK elections (batched by type)
    sendBatchedElectionAnnouncements(toActuallyInsert, now);
  }
}

// ─── Japan: Shugiin (House of Representatives) ──────────────────────────────

/**
 * Spawn perpetual governor elections for UK devolved-executive regions:
 *   - First Minister of Scotland / Wales / Northern Ireland (SCO/WAL/NIR)
 *   - Mayor of London (LON)
 *
 * Existing institutions retain their preset cycle. A newly enacted devolution
 * settlement establishes the first race and anchors later four-year cycles.
 * English non-London regions have no devolved executive and are skipped.
 */
export async function ensureUKGovernorElections(now: Date, inFlightTurn?: number): Promise<void> {
  await ensureRegionalGovernorElections("UK", now, UK_GOVERNOR_REGIONS, inFlightTurn);
}
