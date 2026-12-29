/**
 * GET  /api/elections/[id]/forecast — public forecast league state.
 * POST /api/elections/[id]/forecast — submit or replace this character's forecast.
 *
 * Entries are stored on the election document, keyed by character id. Scoring
 * happens on read once the frozen result snapshot exists. There is no stake and
 * no economic effect; the league is a read-only prediction game. The table
 * aggregates every completed race that has entries, so it is a league rather
 * than a per-race scoreboard.
 */
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { getAuthUser } from "@/lib/auth";
import { bulkFetchCharacterNames, getCharacterByUserId } from "@/lib/db/characterLookup";
import { getCachedGameStateCore, getGameStateCore } from "@/lib/gameState";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { parseJsonBody } from "@/lib/api/validate";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import type { Election } from "@/lib/db/types";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionResultSnapshotsCollection } from "@/lib/db/repositories/electionResultSnapshots";
import {
  brierScore,
  buildForecastLeaderboard,
  normalizeForecast,
  winnerFromCandidates,
} from "@/lib/elections/forecast/rules";

const submitSchema = z.object({
  probabilities: z.record(z.string(), z.number().min(0).max(1)),
});

type Params = { params: Promise<{ id: string }> };

function isPresidential(electionType: string): boolean {
  return electionType.includes("president");
}

function isLocked(election: Election, currentTurn: number): boolean {
  return (
    election.status === "completed" ||
    election.status === "resolved" ||
    election.status === "cancelled" ||
    (typeof election.endTurn === "number" && currentTurn >= election.endTurn)
  );
}

async function loadState(
  db: Awaited<ReturnType<typeof getDb>>,
  id: string,
  viewer?: string | null
) {
  const election = await electionsCollection(db).findOne(
    { _id: new ObjectId(id) },
    { projection: { forecastLeague: 1, status: 1, endTurn: 1, electionType: 1 } }
  );
  if (!election) return null;
  const [candidates, snapshot, game, completed] = await Promise.all([
    electionCandidatesCollection(db)
      .find({ electionId: election._id }, { projection: { characterName: 1, party: 1 } })
      .limit(60)
      .toArray(),
    electionResultSnapshotsCollection(db).findOne(
      { electionId: election._id },
      { projection: { candidates: 1 } }
    ),
    getCachedGameStateCore(db),
    electionsCollection(db)
      .find(
        {
          status: { $in: ["completed", "resolved"] },
          forecastLeague: { $exists: true },
        },
        { projection: { forecastLeague: 1, electionType: 1 } }
      )
      .limit(60)
      .toArray(),
  ]);
  const currentTurn = game?.currentTurn ?? 0;
  const league = election.forecastLeague ?? {};
  const ids = Object.keys(league);
  const winnerId = snapshot
    ? winnerFromCandidates(snapshot.candidates, isPresidential(election.electionType))
    : null;

  // One read for every frozen result in the league, then score in memory.
  const snapshots =
    completed.length > 0
      ? await electionResultSnapshotsCollection(db)
          .find(
            { electionId: { $in: completed.map((race) => race._id) } },
            { projection: { electionId: 1, candidates: 1 } }
          )
          .limit(60)
          .toArray()
      : [];
  const snapshotByElection = new Map(snapshots.map((row) => [row.electionId.toHexString(), row]));
  if (snapshot) snapshotByElection.set(election._id.toHexString(), snapshot);

  const scored: { characterId: string; name: string; brier: number }[] = [];
  for (const race of completed) {
    const result = snapshotByElection.get(race._id.toHexString());
    if (!result) continue;
    const raceWinner = winnerFromCandidates(result.candidates, isPresidential(race.electionType));
    if (!raceWinner) continue;
    const fieldSize = result.candidates.length;
    for (const [characterId, entry] of Object.entries(race.forecastLeague ?? {})) {
      scored.push({
        characterId,
        name: "",
        brier: brierScore(entry.probabilities, raceWinner, fieldSize),
      });
    }
  }
  const names = await bulkFetchCharacterNames(db, [
    ...new Set([...ids, ...scored.map((row) => row.characterId)]),
  ]);
  for (const row of scored) {
    row.name = names.get(row.characterId)?.name ?? "Unknown character";
  }

  return {
    election,
    candidates: candidates.map((c) => ({
      id: c._id.toHexString(),
      name: c.characterName,
      party: c.party,
    })),
    currentTurn,
    locked: isLocked(election, currentTurn),
    winnerId,
    myForecast: viewer ? (league[viewer]?.probabilities ?? null) : null,
    entries: ids.length,
    leaderboard: buildForecastLeaderboard(scored, 20),
  };
}

export async function GET(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid election id");
    const db = await getDb();
    const user = await getAuthUser().catch(() => null);
    const character = user ? await getCharacterByUserId(db, user.userId) : null;
    const state = await loadState(db, id, character?._id.toHexString());
    if (!state) return errorResponse(404, "Election not found");
    const url = new URL(request.url);
    return NextResponse.json({
      electionId: id,
      candidates: state.candidates,
      locked: state.locked,
      currentTurn: state.currentTurn,
      winnerId: state.winnerId,
      myForecast: state.myForecast,
      entries: state.entries,
      leaderboard: state.leaderboard,
      preview: url.searchParams.get("preview") === "1",
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const { id } = await params;
    if (!ObjectId.isValid(id)) return errorResponse(400, "Invalid election id");
    const user = await getAuthUser().catch(() => null);
    if (!user) return errorResponse(401, "Sign in to enter a forecast");
    const limit = checkRateLimit(`elections:forecast:${user.userId}`, 20, 60_000);
    if (!limit.ok) return rateLimitResponse(limit.retryAfter);

    const parsed = await parseJsonBody(request, submitSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const character = await getCharacterByUserId(db, user.userId);
    if (!character) return errorResponse(403, "A character is required to enter a forecast");

    const election = await electionsCollection(db).findOne(
      { _id: new ObjectId(id) },
      { projection: { forecastLeague: 1, status: 1, endTurn: 1, electionType: 1 } }
    );
    if (!election) return errorResponse(404, "Election not found");
    const game = await getGameStateCore(db);
    const currentTurn = game?.currentTurn ?? 0;
    if (isLocked(election, currentTurn)) {
      return errorResponse(409, "Forecasts are locked once the race closes");
    }

    const candidates = await electionCandidatesCollection(db)
      .find({ electionId: election._id }, { projection: { _id: 1 } })
      .limit(60)
      .toArray();
    const known = new Set(candidates.map((c) => c._id.toHexString()));
    const filtered = Object.fromEntries(
      Object.entries(parsed.data.probabilities).filter(([candidateId]) => known.has(candidateId))
    );
    const probabilities = normalizeForecast(filtered);
    if (!probabilities)
      return errorResponse(400, "Name at least two candidates with a positive chance");

    const key = `forecastLeague.${character._id.toHexString()}`;
    const updated = await electionsCollection(db).updateOne(
      {
        _id: election._id,
        status: { $nin: ["completed", "resolved", "cancelled"] },
        ...(typeof election.endTurn === "number" ? { endTurn: { $gt: currentTurn } } : {}),
      },
      {
        $set: {
          [key]: {
            probabilities,
            submittedAtTurn: currentTurn,
            submittedAt: new Date(),
          },
        },
      }
    );
    if (updated.modifiedCount !== 1) return errorResponse(409, "Forecasts are locked");

    const state = await loadState(db, id, character._id.toHexString());
    return NextResponse.json({
      ok: true,
      candidates: state?.candidates ?? [],
      locked: state?.locked ?? true,
      currentTurn,
      winnerId: state?.winnerId ?? null,
      myForecast: probabilities,
      entries: state?.entries ?? 1,
      leaderboard: state?.leaderboard ?? [],
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
