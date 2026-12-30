/**
 * Server-side aggregator for the State Overview tab.
 *
 * Reads statePartyOrg, politicalParties, states, electedOfficials (regional
 * executive), and elections data (Contested Primaries + Race Watchlist).
 * Extended economy fields are placeholders pending later phases.
 */

import type { Db } from "mongodb";
import { findMergedRegionMetrics } from "@/lib/macroMetrics/merge";
import type { CountryId } from "@/lib/constants/countries";
import type { Election, ElectionCandidate } from "@/lib/db/types/election";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { State } from "@/lib/db/types/state";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import type { StateRegistrationPool } from "@/lib/db/types/stateRegistrationPool";
import type { ElectionVoteTally } from "@/lib/db/types/voteTally";
import { getRegionalExecutive, type RegionalExecutive } from "@/lib/states/regionalExecutive";
// Reuse the canonical margin-tier classifier already used by the
// presidential Battleground map (`classifyMarginTier` — same 4-band
// safe/likely/lean/tossup split, no separate ranking logic invented here).
// `./hotRaces`'s `classifyRace` was the prior source for the watchlist's
// status, but it gates on `hasIncumbent`, which this aggregator has never
// resolved (always passed `false`) — that made every watchlist row read
// "hot" regardless of its actual margin. See RaceWatchlist plan notes.
import { classifyMarginTier } from "@/lib/elections/generalViewModel";
import type {
  ContestedPrimarySummary,
  HotRaceSummary,
  PartyOrgRow,
  StateOverviewResult,
} from "./types";
import { raceHref } from "@/lib/campaignManager/links";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { stateRegistrationPoolCollection } from "@/lib/db/repositories/stateRegistrationPool";

const NEUTRAL_PARTY_COLOR = "#6b6b7a";

/**
 * Race Watchlist threshold — top-2 must be within this many percentage
 * points to be "contested" enough to watch. Matches the `classifyMarginTier`
 * "safe" boundary (>= 15pp) so nothing tagged "safe" ever shows up in a
 * watchlist named for contested races.
 */
const WATCHLIST_MARGIN_PP = 15;

/**
 * Parse the trailing numeric district label out of a seat id like
 * `"US-house-AZ-7"` → `"7"`. Returns `undefined` when the seat id has no
 * meaningful number (e.g. `"US-house-AZ"` — single-district map cell or a
 * legacy row missing its district number) so the UI falls back to the
 * plain race-type label rather than printing the raw seat id.
 */
function parseDistrictLabel(seatId: string | undefined | null): string | undefined {
  if (!seatId) return undefined;
  const tail = seatId.split("-").pop() ?? "";
  return /^\d+$/.test(tail) ? tail : undefined;
}

/** Convert SenateClass (1 | 2 | 3 | "I" | "II" | "III") to a plain number. */
function senateClassToNumber(value: unknown): number | undefined {
  if (value == null) return undefined;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const upper = value.toUpperCase();
    if (upper === "I") return 1;
    if (upper === "II") return 2;
    if (upper === "III") return 3;
    const n = Number(upper);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

export interface StateOverviewPreloaded {
  partyOrgRows?: StatePartyOrg[];
  parties?: PoliticalParty[];
  stateDoc?: State | null;
  regionalExecutive?: RegionalExecutive | null;
  gameStateDoc?: { _id: string; currentTurn?: number } | null;
}

import { BoundedLruMap, createDbScopedCache } from "@/lib/db/clientScopedCache";
const STATE_OVERVIEW_CACHE_TTL_MS = 30_000;
const MAX_STATE_OVERVIEW_ENTRIES = 256;
const stateOverviewCache = createDbScopedCache(
  () =>
    new BoundedLruMap<string, { expiresAt: number; promise: Promise<StateOverviewResult> }>(
      MAX_STATE_OVERVIEW_ENTRIES
    )
);

export function resetStateOverviewCacheForTests(db?: Db): void {
  if (db) stateOverviewCache.delete(db);
  else stateOverviewCache.clear();
}

/**
 * Drop the cached overview for one region after a mutation so the next render
 * (for example the router refresh straight after a Build Organization click)
 * reads the updated shares instead of the pre-mutation snapshot.
 */
export function invalidateStateOverviewCache(
  db: Db,
  args: { countryId: CountryId; stateId: string }
): void {
  const dbName = typeof db.databaseName === "string" ? db.databaseName : "";
  if (dbName.length === 0) return;
  stateOverviewCache.peek(db)?.delete(`${dbName}:${args.countryId}:${args.stateId}`);
}

export async function getStateOverview(
  db: Db,
  args: { countryId: CountryId; stateId: string },
  preloaded?: StateOverviewPreloaded
): Promise<StateOverviewResult> {
  const dbName = typeof db.databaseName === "string" ? db.databaseName : "";
  if (dbName.length === 0) {
    // Skip caching unnamed mock DB instances used by tests.
    return loadStateOverview(db, args, preloaded);
  }
  const key = `${dbName}:${args.countryId}:${args.stateId}`;
  const now = Date.now();
  const dbCache = stateOverviewCache.get(db);
  const cached = dbCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.promise;
  }
  const promise = loadStateOverview(db, args, preloaded).catch((err) => {
    const cur = stateOverviewCache.peek(db);
    if (cur?.get(key)?.promise === promise) cur.delete(key);
    throw err;
  });
  dbCache.set(key, { expiresAt: now + STATE_OVERVIEW_CACHE_TTL_MS, promise });
  return promise;
}

async function loadStateOverview(
  db: Db,
  args: { countryId: CountryId; stateId: string },
  preloaded?: StateOverviewPreloaded
): Promise<StateOverviewResult> {
  const { countryId, stateId } = args;
  const now = new Date();

  // Fetch only the data dependencies not already preloaded by the caller.
  const [
    partyOrgRows,
    parties,
    stateDoc,
    regionalExecutive,
    activeElections,
    regPool,
    metricsDoc,
    gameStateDoc,
  ] = await Promise.all([
    preloaded?.partyOrgRows !== undefined
      ? Promise.resolve(preloaded.partyOrgRows)
      : statePartyOrgCollection(db)
          .find(
            { countryId, stateId },
            {
              projection: {
                countryId: 1,
                stateId: 1,
                partyId: 1,
                organization: 1,
                registration: 1,
              },
            }
          )
          .toArray(),
    preloaded?.parties !== undefined
      ? Promise.resolve(preloaded.parties)
      : politicalPartiesCollection(db)
          .find(
            { countryId },
            {
              projection: {
                sequentialId: 1,
                name: 1,
                abbreviation: 1,
                color: 1,
                isDefunct: 1,
              },
            }
          )
          .toArray(),
    preloaded?.stateDoc !== undefined
      ? Promise.resolve(preloaded.stateDoc)
      : statesCollection(db).findOne(
          { _id: stateId, countryId },
          { projection: { _id: 1, gdp: 1, topSectorsCache: 1, sectorSpecializations: 1 } }
        ),
    preloaded?.regionalExecutive !== undefined
      ? Promise.resolve(preloaded.regionalExecutive)
      : getRegionalExecutive(db, countryId, stateId),
    electionsCollection(db)
      .find(
        {
          countryId,
          state: stateId,
          status: { $in: ["active", "upcoming"] },
        },
        {
          projection: {
            _id: 1,
            electionType: 1,
            seatId: 1,
            senateClass: 1,
            status: 1,
            primaryEndTime: 1,
            primaryEndTurn: 1,
          },
        }
      )
      .toArray(),
    stateRegistrationPoolCollection(db).findOne({ countryId, stateId }),
    // SP5: merged two-store view.
    findMergedRegionMetrics(db, { _id: stateId, countryId }),
    preloaded?.gameStateDoc !== undefined
      ? Promise.resolve(preloaded.gameStateDoc)
      : gameStateCollection<{ _id: string; currentTurn?: number }>(db).findOne(
          { _id: "current" },
          { projection: { currentTurn: 1 } }
        ),
  ]);

  const currentTurn = gameStateDoc?.currentTurn ?? null;

  // Index parties by `sequentialId` for cheap lookups. `StatePartyOrg.partyId`
  // is the sequentialId (as a string), not the ObjectId — see existing
  // patterns in `getRegionPartyOrg` and `getRegionOfficials`.
  const partyBySequentialId = new Map<string, PoliticalParty>();
  for (const p of parties) partyBySequentialId.set(String(p.sequentialId), p);

  // Build the per-party rows.
  const activePartyOrgRows = partyOrgRows.filter(
    (row) => partyBySequentialId.get(row.partyId)?.isDefunct !== true
  );
  const partyOrg: PartyOrgRow[] = activePartyOrgRows.map((row) => {
    const party = partyBySequentialId.get(row.partyId);
    const abbr = party?.abbreviation ?? row.partyId.toUpperCase();
    return {
      id: row.partyId,
      abbr,
      name: party?.name ?? abbr,
      color: party?.color ?? NEUTRAL_PARTY_COLOR,
      orgPct: row.organization ?? 0,
      regPct: row.registration ?? 0,
    };
  });
  // Sort by Org desc with a deterministic alphabetical tiebreak so equal-Org
  // states render the same row on every fetch.
  partyOrg.sort((a, b) => {
    if (b.orgPct !== a.orgPct) return b.orgPct - a.orgPct;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const sumOrg = partyOrg.reduce((acc, r) => acc + r.orgPct, 0);
  const unaffiliatedPct = Math.max(0, 100 - sumOrg);

  const top = partyOrg[0];
  const topPartyId = top?.id ?? "";
  const topPartyOrgPct = top?.orgPct ?? 0;
  const topPartyRegPct = top?.regPct ?? 0;

  // regSource reflects whether the *top* party has a real Reg field — that's
  // what the KPI strip displays. A tiny third party having a real value
  // doesn't make the headline number "real" if the headline party doesn't.
  const topRow = top ? activePartyOrgRows.find((r) => r.partyId === top.id) : undefined;
  const regSource: "field" | "derived" = topRow?.registration != null ? "field" : "derived";

  const gdp = stateDoc?.gdp ?? 0;

  // ─── Election-derived fields ──────────────────────────────────────────────
  const { contestedPrimaries, hotRaces } = await buildElectionDerived({
    db,
    activeElections,
    partyBySequentialId,
    now,
    currentTurn,
  });

  // Build the Reg pool for the UI. Filter to parties with non-zero Reg —
  // a state-row may have 0 values for parties that aren't seeded for this
  // state's lane (per design doc §4.4 invariant). Independent /
  // Unregistered come from the state-level pool row.
  // Pool existence is the bootstrap gate, as in regDriftDecay. New parties
  // may omit registration (meaning 0), and a seeded pool can contain only
  // Independent / Unregistered voters before any parties exist. Neither
  // case should hide the chart based on the Org leader's field provenance.
  const regSeeded = regPool != null;
  const registrationPool = {
    parties: regSeeded
      ? partyOrg
          .filter((p) => p.regPct > 0)
          .map((p) => ({ id: p.id, abbr: p.abbr, name: p.name, color: p.color, regPct: p.regPct }))
      : [],
    independent: regPool?.independent ?? 0,
    unregistered: regPool?.unregistered ?? 0,
    seeded: regSeeded,
  };

  return {
    stateId,
    countryId,
    kpis: {
      topPartyId,
      topPartyOrgPct,
      topPartyRegPct,
      regSource,
      gdp,
      competitiveRacesCount: hotRaces.length,
    },
    partyOrg,
    unaffiliatedPct,
    registrationPool,
    regionalExecutive,
    hotRaces,
    contestedPrimaries,
    economy: {
      gdp,
      gdpDeltaPct: 0,
      topSectors: buildTopSectors(stateDoc),
      unemployment: metricsDoc?.economic?.unemploymentRate?.value ?? 0,
    },
  };
}

/**
 * Pick the state's top sectors. Prefers the live per-turn `topSectorsCache`
 * (from `processTopSectorsRecompute`) and falls back to seed
 * `sectorSpecializations` when empty, so fresh-reset worlds still populate.
 *
 * `specializationBonus` is `"primary"`/`"secondary"` when a live sector
 * matches the seed spec (and carries its regional margin bonus), else null.
 * `share` stays 0 because the UI only renders the sector list.
 */
function buildTopSectors(
  stateDoc: State | null
): Array<{ id: string; share: number; specializationBonus: "primary" | "secondary" | null }> {
  const cache = stateDoc?.topSectorsCache;
  if (cache && cache.sectors.length > 0) {
    return cache.sectors.map((s) => ({
      id: s.sectorType,
      share: 0,
      specializationBonus: s.specializationBonus,
    }));
  }
  const spec = stateDoc?.sectorSpecializations;
  if (!spec) return [];
  const out: Array<{
    id: string;
    share: number;
    specializationBonus: "primary" | "secondary" | null;
  }> = [];
  if (spec.primary) out.push({ id: spec.primary, share: 0, specializationBonus: "primary" });
  if (spec.secondary && spec.secondary !== spec.primary) {
    out.push({ id: spec.secondary, share: 0, specializationBonus: "secondary" });
  }
  return out;
}

/**
 * Pulls active candidates + vote tallies for the supplied elections,
 * classifies each by primary / general phase, and produces:
 *   - contestedPrimaries: one entry per (election × party) where the party
 *     fields 2+ active candidates in a primary-phase race
 *   - hotRaces: general-phase races where the top-2 candidates' actual
 *     vote share is within `WATCHLIST_MARGIN_PP` percentage points. Each row
 *     carries the leader + runner-up (name, party, vote share) and a
 *     margin tier from `classifyMarginTier` so the UI can show *why* a race
 *     is contested, not just a bare margin number.
 *
 * General-phase classification is strict: an election only counts as
 * "general phase" when its `primaryEndTime` is set AND already past. A
 * missing or future `primaryEndTime` keeps the race out of the watchlist.
 *
 * Vote shares come from `electionVoteTally.totalVotes` — the same source
 * the polling chart on the election detail page uses, so the watchlist's
 * margin matches what the player sees on the polling card.
 */
async function buildElectionDerived(args: {
  db: Db;
  activeElections: Election[];
  partyBySequentialId: Map<string, PoliticalParty>;
  now: Date;
  currentTurn: number | null;
}): Promise<{ contestedPrimaries: ContestedPrimarySummary[]; hotRaces: HotRaceSummary[] }> {
  const { db, activeElections, partyBySequentialId, now, currentTurn } = args;

  if (activeElections.length === 0) {
    return { contestedPrimaries: [], hotRaces: [] };
  }

  const electionIds = activeElections.map((e) => e._id);
  const [candidates, tallies] = await Promise.all([
    electionCandidatesCollection(db)
      .find({ electionId: { $in: electionIds }, status: "active" })
      .toArray(),
    electionVoteTalliesCollection(db)
      .find({ electionId: { $in: electionIds } })
      .toArray(),
  ]);

  const candidatesByElection = new Map<string, ElectionCandidate[]>();
  for (const c of candidates) {
    const key = c.electionId.toString();
    const list = candidatesByElection.get(key) ?? [];
    list.push(c);
    candidatesByElection.set(key, list);
  }

  const tallyByElection = new Map<string, ElectionVoteTally>();
  for (const t of tallies) tallyByElection.set(t.electionId.toString(), t);

  const contestedPrimaries: ContestedPrimarySummary[] = [];
  const hotRaces: HotRaceSummary[] = [];

  for (const election of activeElections) {
    const list = candidatesByElection.get(election._id.toString()) ?? [];
    if (list.length === 0) continue;

    // Turn-first phase classification (drift-immune; matches the engine and
    // the rest of the app) with a wall-clock fallback for legacy rows that
    // pre-date `primaryEndTurn`. Strict gates: a race only counts as
    // primary-phase if it has a primary end still in the future, and only
    // counts as general-phase if its primary end is set AND already past —
    // pre-primary (no primary bound) races are excluded from both lists.
    const primaryEnd = election.primaryEndTime ? new Date(election.primaryEndTime) : null;
    const hasPrimaryBound = typeof election.primaryEndTurn === "number" || primaryEnd != null;
    const primaryEnded =
      typeof election.primaryEndTurn === "number" && currentTurn != null
        ? currentTurn >= election.primaryEndTurn
        : primaryEnd != null && now >= primaryEnd;
    const inPrimary = hasPrimaryBound && !primaryEnded;
    const inGeneral = hasPrimaryBound && primaryEnded && election.status === "active";

    const districtLabel = parseDistrictLabel(election.seatId);
    const senateClass = senateClassToNumber(election.senateClass);

    if (inPrimary) {
      const byParty = new Map<string, ElectionCandidate[]>();
      for (const c of list) {
        const arr = byParty.get(c.party) ?? [];
        arr.push(c);
        byParty.set(c.party, arr);
      }
      for (const [partyId, candList] of byParty) {
        if (candList.length < 2) continue;
        const party = partyBySequentialId.get(partyId);
        contestedPrimaries.push({
          electionId: election._id.toString(),
          electionType: election.electionType,
          district: districtLabel,
          senateClass,
          partyId,
          partyAbbr: party?.abbreviation ?? partyId,
          partyColor: party?.color ?? NEUTRAL_PARTY_COLOR,
          candidateCount: candList.length,
          // Down-ballot races open in Campaign Manager; the presidency keeps its page.
          url: raceHref({
            id: election._id.toString(),
            electionType: election.electionType,
            seatId: election.seatId,
          }),
        });
      }
      continue;
    }

    if (!inGeneral) continue;

    // Use the actual vote tally for vote-share margin (matches the
    // polling chart on the election detail page).
    const tally = tallyByElection.get(election._id.toString());
    if (!tally) continue; // No tally yet → skip rather than fake numbers.

    const candidateById = new Map(list.map((c) => [c._id.toString(), c]));
    const activeVotes = Object.entries(tally.totalVotes)
      .filter(([cid, votes]) => candidateById.has(cid) && votes > 0)
      .map(([cid, votes]) => ({ cid, votes }));
    if (activeVotes.length < 2) continue; // Fewer than 2 viable candidates = walkover, not contested.

    const totalVotes = activeVotes.reduce((sum, v) => sum + v.votes, 0);
    if (totalVotes <= 0) continue;

    // Keep the candidateId attached through the sort so the top-2 rows can
    // carry real names + parties, not just a bare margin number.
    const ranked = activeVotes
      .map((v) => ({ cid: v.cid, pct: (v.votes / totalVotes) * 100 }))
      .sort((a, b) => b.pct - a.pct);
    const topTwoMargin = Math.abs(ranked[0].pct - ranked[1].pct);
    // Nothing at/above the "safe" tier boundary belongs in a *contested*
    // race watchlist — exclude rather than let a blowout sneak in.
    if (topTwoMargin >= WATCHLIST_MARGIN_PP) continue;

    const toContender = (r: { cid: string; pct: number }) => {
      const cand = candidateById.get(r.cid);
      const party = cand ? partyBySequentialId.get(cand.party) : undefined;
      return {
        name: cand?.characterName ?? "?",
        partyAbbr: party?.abbreviation ?? cand?.party ?? "?",
        partyColor: party?.color ?? NEUTRAL_PARTY_COLOR,
        votePct: r.pct,
      };
    };

    hotRaces.push({
      electionId: election._id.toString(),
      electionType: election.electionType,
      district: districtLabel,
      senateClass,
      status: classifyMarginTier(topTwoMargin),
      topTwoMargin,
      leader: toContender(ranked[0]),
      runnerUp: toContender(ranked[1]),
      contenderCount: ranked.length,
      url: raceHref({
        id: election._id.toString(),
        electionType: election.electionType,
        seatId: election.seatId,
      }),
    });
  }

  hotRaces.sort((a, b) => a.topTwoMargin - b.topTwoMargin);
  contestedPrimaries.sort((a, b) => {
    if (a.electionId !== b.electionId) return a.electionId < b.electionId ? -1 : 1;
    return a.partyAbbr < b.partyAbbr ? -1 : a.partyAbbr > b.partyAbbr ? 1 : 0;
  });

  return { contestedPrimaries, hotRaces };
}
