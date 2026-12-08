import { supportsManualElectionTemplate } from "@/lib/countries/us/rules/manualElectionTemplate";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
/**
 * GET    /api/admin/country/[code]/elections — list elections (filtered by country from path)
 * POST   /api/admin/country/[code]/elections — create elections for a cycle
 * PATCH  /api/admin/country/[code]/elections — modify election timers
 * DELETE /api/admin/country/[code]/elections — delete all elections for a cycle
 */

import { withCampaignRules } from "@/lib/campaignTargeting/rules";

import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { adminElectionsCreateSchema, adminElectionsPatchSchema } from "@/lib/api/schemas/admin";
import type { Election } from "@/lib/db/types/election";
import type { SenateClass } from "@/lib/db/types/officials";
import { SENATE_CLASSES, STATE_SENATE_SEATS } from "@/lib/constants";
import { isUsElectoralState } from "@/lib/constants/states";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { DEFAULT_DURATIONS } from "@/lib/elections/scheduling";
import { adjustElectionDurations } from "@/lib/elections/rules/timerAdjustment";
import { MS_PER_TURN } from "@/lib/constants/turnTime";
import { cycleAnchorContextFromGameState } from "@/lib/elections/cycleAnchorContext";
import { electionToLarpYear } from "@/lib/utils/formatters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { electionsCollection } from "@/lib/db/repositories/elections";
import type { Document } from "mongodb";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";

// GET - List all elections
export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const { searchParams } = new URL(request.url);
    const cycle = searchParams.get("cycle");
    const status = searchParams.get("status");
    const electionType = searchParams.get("type");
    const state = searchParams.get("state");

    const db = await getDb();

    // Build query — always filter by countryId from path
    const query: Record<string, unknown> = { countryId };
    if (cycle) query.cycle = parseInt(cycle, 10);
    if (status) query.status = status;
    if (electionType) query.electionType = electionType;
    if (state) query.state = state;

    const [elections, gameState] = await Promise.all([
      electionsCollection(db)
        .find(query)
        .sort({ state: 1, electionType: 1, senateClass: 1, chamberClass: 1 })
        .toArray(),
      gameStateCollection(db).findOne({ _id: "current" }),
    ]);

    // Get candidate counts for each election
    const electionIds = elections.map((e) => e._id);
    const candidateCounts = await electionCandidatesCollection<Document>(db)
      .aggregate([
        { $match: { electionId: { $in: electionIds }, status: "active" } },
        { $group: { _id: "$electionId", count: { $sum: 1 } } },
      ])
      .toArray();

    const countMap = new Map(candidateCounts.map((c) => [c._id.toString(), c.count]));

    const electionsWithCounts = elections.map((e) => ({
      ...e,
      _id: e._id.toString(),
      candidateCount: countMap.get(e._id.toString()) || 0,
    }));

    return NextResponse.json({
      elections: electionsWithCounts,
      total: elections.length,
      currentTurn: gameState?.currentTurn ?? null,
      lastTurnProcessed: gameState?.lastTurnProcessed ?? null,
      startingYear: gameState?.startingYear ?? null,
      preset: gameState?.preset ?? null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

// POST - Create elections for a cycle
export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) return errorResponse(400, "Invalid country code");
    if (!supportsManualElectionTemplate(countryId))
      return errorResponse(
        400,
        "This manual cycle template supports US elections only. Use the country's election scheduler."
      );

    const parsed = await parseJsonBody(request, adminElectionsCreateSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { cycle, senateClass, includeHouse, includeStateSenate, includeGovernor } = parsed.data;

    const db = await getDb();
    return await withAtomicEconomicCommand(db, async (db) => {
      const now = new Date();

      // Get all US electoral states. Federal districts like DC live in `states`
      // for economy/presidential electoral votes but elect no House/Senate/
      // Governor/state-legislature seats, so exclude them.
      const states = (await statesCollection(db).find({ countryId }).toArray()).filter((s) =>
        isUsElectoralState(s._id)
      );

      if (states.length === 0) {
        return errorResponse(400, "No states found. Please seed states first.");
      }

      // Check if elections for this cycle already exist
      const existingCount = await electionsCollection<Document>(db).countDocuments({
        cycle,
        countryId,
      });
      if (existingCount > 0) {
        return errorResponse(
          409,
          `Elections for cycle ${cycle} already exist. Delete them first to recreate.`
        );
      }

      // Read the active preset so each spawned doc's electionYear anchors to
      // the right calendar regardless of preset (1991-default vs 2019-default).
      const gameStateForCtx = await gameStateCollection(db).findOne({ _id: "current" });
      const ctx = cycleAnchorContextFromGameState(gameStateForCtx);

      const electionsToInsert: Omit<Election, "_id">[] = [];

      for (const state of states) {
        const stateId = state._id;
        const stateClasses = SENATE_CLASSES[stateId] || [1, 2];

        // Create Senate elections for states with the specified class
        if (senateClass && stateClasses.includes(senateClass as SenateClass)) {
          electionsToInsert.push({
            electionType: "senate",
            state: stateId,
            countryId: "US",
            senateClass: senateClass as SenateClass,
            cycle,
            electionYear: electionToLarpYear(
              "senate",
              cycle,
              senateClass as SenateClass,
              undefined,
              ctx
            ),
            status: "upcoming",
            createdAt: now,
            updatedAt: now,
          });
        }

        // Create House election for this state if requested
        if (includeHouse) {
          electionsToInsert.push({
            electionType: "house",
            state: stateId,
            countryId: "US",
            cycle,
            electionYear: electionToLarpYear("house", cycle, undefined, undefined, ctx),
            status: "upcoming",
            // Seeded `houseDistricts` is the preset-correct apportionment SSOT
            // (1990 census for 1991 games, 2020 census otherwise).
            totalSeats: state.houseDistricts || 1,
            createdAt: now,
            updatedAt: now,
          });
        }

        // Create State Senate election for this state if requested
        if (includeStateSenate) {
          electionsToInsert.push({
            electionType: "stateSenate",
            state: stateId,
            countryId: "US",
            cycle,
            electionYear: electionToLarpYear("stateSenate", cycle, undefined, undefined, ctx),
            status: "upcoming",
            totalSeats: STATE_SENATE_SEATS[stateId] || 30,
            createdAt: now,
            updatedAt: now,
          });
        }

        // Create Governor election for this state if requested
        if (includeGovernor) {
          electionsToInsert.push({
            electionType: "governor",
            state: stateId,
            countryId: "US",
            cycle,
            electionYear: electionToLarpYear("governor", cycle, undefined, undefined, ctx),
            status: "upcoming",
            createdAt: now,
            updatedAt: now,
          });
        }
      }

      const result = await electionsCollection<Document>(db).insertMany(
        electionsToInsert.map(withCampaignRules)
      );

      const senateCount = electionsToInsert.filter((e) => e.electionType === "senate").length;
      const houseCount = electionsToInsert.filter((e) => e.electionType === "house").length;
      const stateSenateCount = electionsToInsert.filter(
        (e) => e.electionType === "stateSenate"
      ).length;
      const governorCount = electionsToInsert.filter((e) => e.electionType === "governor").length;

      return NextResponse.json({
        success: true,
        message: `Created ${result.insertedCount} elections for cycle ${cycle}`,
        counts: {
          total: result.insertedCount,
          senate: senateCount,
          house: houseCount,
          stateSenate: stateSenateCount,
          governor: governorCount,
        },
      });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

// PATCH - Modify election timers
export async function PATCH(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) {
      return errorResponse(400, "Invalid country code");
    }

    const parsed = await parseJsonBody(request, adminElectionsPatchSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const {
      electionType,
      state,
      senateClass,
      chamberClass,
      cycle,
      action,
      primaryHours,
      generalHours,
    } = parsed.data;

    const db = await getDb();

    // Build query — always scoped by countryId from path
    const query: Record<string, unknown> = { countryId };
    if (electionType) query.electionType = electionType;
    if (state) query.state = state;
    if (senateClass) query.senateClass = senateClass;
    if (chamberClass) query.chamberClass = chamberClass;
    if (cycle) query.cycle = cycle;

    const elections = await electionsCollection(db).find(query).toArray();

    if (elections.length === 0) {
      return errorResponse(404, "No elections found matching criteria");
    }

    // Use game time (lastTurnProcessed) instead of real wall-clock time
    // so election timers advance with turn processing
    const gameState = await gameStateCollection(db).findOne({ _id: "current" });
    const now = gameState?.lastTurnProcessed ? new Date(gameState.lastTurnProcessed) : new Date();
    // `now` == lastTurnProcessed, which corresponds to currentTurn — used to
    // stamp the turn-first deadline fields alongside the recalculated Dates.
    const currentTurn = gameState?.currentTurn ?? 1;
    let updatedCount = 0;

    for (const election of elections) {
      const updates: Record<string, unknown> = { updatedAt: now };

      const defaults = DEFAULT_DURATIONS[election.electionType] ?? DEFAULT_DURATIONS.house;
      const timing = adjustElectionDurations(election, defaults, {
        action,
        primaryHours,
        generalHours,
      });
      const newTotal = timing.durationHours;
      const newGeneral = timing.generalDurationHours;
      updates.durationHours = newTotal;
      updates.primaryDurationHours = timing.primaryDurationHours;

      // Recalculate times
      // When action="set", reset startTime to now so election activates immediately
      // For "add"/"subtract", preserve existing startTime
      const startTime = action === "set" ? now : election.startTime || now;
      const newEndTime = new Date(startTime.getTime() + newTotal * 60 * 60 * 1000);
      const newPrimaryEndTime = new Date(newEndTime.getTime() - newGeneral * 60 * 60 * 1000);

      updates.startTime = startTime;
      updates.endTime = newEndTime;
      updates.primaryEndTime = newPrimaryEndTime;

      // Turn-first deadline fields mirror the Dates above (1 turn = 1 hour).
      // "set" anchors the start to the current turn; "add"/"subtract" keep the
      // existing start turn (derived from the preserved startTime when absent).
      const startTurnVal =
        action === "set"
          ? currentTurn
          : (election.startTurn ??
            currentTurn - Math.round((now.getTime() - startTime.getTime()) / MS_PER_TURN));
      const newEndTurn = startTurnVal + newTotal;
      updates.startTurn = startTurnVal;
      updates.endTurn = newEndTurn;
      updates.primaryEndTurn = newEndTurn - newGeneral;

      // Keep status consistent with the start turn so the UI doesn't render the
      // "upcoming + start in the past" intermediate state until the next
      // advanceElectionTimers tick.
      if (election.status === "upcoming" && startTurnVal <= currentTurn) {
        updates.status = "active";
      }

      await electionsCollection<Document>(db).updateOne({ _id: election._id }, { $set: updates });
      updatedCount++;
    }

    return NextResponse.json({
      success: true,
      message: `Updated ${updatedCount} election(s)`,
      updatedCount,
      filters: { electionType, state, countryId, senateClass, chamberClass, cycle },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

// DELETE - Delete all elections for a cycle
export async function DELETE(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;

    const { code } = await params;
    const countryId = code.toUpperCase() as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) return errorResponse(400, "Invalid country code");

    const { searchParams } = new URL(request.url);
    const cycle = searchParams.get("cycle");

    if (!cycle) {
      return errorResponse(400, "Cycle parameter is required");
    }

    const cycleNum = Number(cycle);
    if (!Number.isSafeInteger(cycleNum) || cycle.trim() === "")
      return errorResponse(400, "Invalid cycle");
    const db = await getDb();
    return await withAtomicEconomicCommand(db, async (db) => {
      // Get election IDs for this cycle
      const elections = await electionsCollection(db)
        .find({ cycle: cycleNum, countryId })
        .toArray();

      const electionIds = elections.map((e) => e._id);

      const campaignBalances = await campaignsCollection(db)
        .find({ electionId: { $in: electionIds } }, { projection: { funds: 1, actions: 1 } })
        .toArray();
      if (
        campaignBalances.some(
          (campaign) => Number(campaign.funds ?? 0) !== 0 || Number(campaign.actions ?? 0) !== 0
        )
      )
        return errorResponse(409, "Reconcile campaign balances before deleting this cycle.");

      // Delete all election-linked data for this cycle
      const [candidatesResult, talliesResult, campaignsResult] = await Promise.all([
        electionCandidatesCollection<Document>(db).deleteMany({ electionId: { $in: electionIds } }),
        electionVoteTalliesCollection<Document>(db).deleteMany({
          electionId: { $in: electionIds },
        }),
        campaignsCollection<Document>(db).deleteMany({ electionId: { $in: electionIds } }),
      ]);

      // Delete all elections for this cycle
      const electionsResult = await electionsCollection<Document>(db).deleteMany({
        cycle: cycleNum,
        countryId,
      });

      return NextResponse.json({
        success: true,
        message: `Deleted ${electionsResult.deletedCount} elections, ${candidatesResult.deletedCount} candidates, ${talliesResult.deletedCount} tallies, ${campaignsResult.deletedCount} campaigns for cycle ${cycle}`,
        deletedElections: electionsResult.deletedCount,
        deletedCandidates: candidatesResult.deletedCount,
      });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
