/**
 * Challenger supply fields existing regional NPPs into uncovered primaries.
 * Only non-player countries receive generated replacements, including during
 * Founding. See processChallengerGeneration.
 */
import { buildNppElectionEligiblePartyKeys } from "@/lib/parties/antiAbuseGuards";
import { getDb } from "@/lib/mongodb";
import type {
  Election,
  ElectionCandidate,
  NPP,
  PoliticalParty,
  GameState,
  StatePartyOrg,
} from "@/lib/db/types";
import type { CountryId } from "@/lib/constants/countries";
import {
  calculateQualityBonus,
  openNppCreationBatch,
  type NPPGenerationContext,
} from "@/lib/npp/generator";
import { canPartyFieldInState } from "@/lib/turn/nppEntryLogic";
import { DEFAULT_CANDIDATE_SUPPORT } from "@/lib/elections/engine/electionFormulaFactors";
import { isActiveElectionCandidateDuplicateKey } from "@/lib/elections/duplicateKey";
import { hasReachedExecutiveTermLimit } from "@/lib/elections/executiveTermLimits";
import { isNationwideDirectExecutiveElection } from "@/lib/elections/nationwideExecutive";
import { getAllCountryAccess } from "@/lib/countryAccess";
import { getChallengerSupplyPolicy } from "./rules/challengerSupply";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { isPresidentialRunoff } from "@/lib/elections/rules/generalOnly";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import type { Document } from "mongodb";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { logger } from "@/lib/observability/logger";

/**
 * Directly-elected SINGLE-SEAT offices that need a bench challenger to be
 * contested. Multi-seat chambers normally field both parties via incumbent
 * defense, but a vacant chamber has no incumbent supply.
 */
const CONTESTABLE_SINGLE_SEAT = [
  "governor",
  "special_governor",
  "special_president",
  "senate",
] as const;

/**
 * One-party-state MULTI-SEAT sub-national congress types that also need a
 * direct candidate floor. The "incumbent defense fields the chamber"
 * assumption breaks for a one-party congress with NO seeded incumbents (fresh
 * standup or unseeded preset): with no seat-holders to defend and only scarce
 * priority-ordered generic fill, the primary can close with ZERO candidates
 * and the chamber resolves EMPTY, never populated by an election.
 *
 * RU Supreme Soviet families are tracked separately and intentionally not here.
 */
const CONTESTABLE_MULTI_SEAT_ONEPARTY = ["peoplesCongress", "landAssembly"] as const;

/**
 * Regional chambers whose concurrent cycles can exhaust the whole local NPP
 * pool. These need the same per-party floor as single-seat races even in
 * multi-party countries. Without it, a higher-priority or older overlapping
 * race can claim every eligible NPP and leave the residual chamber empty.
 */
const CONTESTABLE_CONCURRENT_CHAMBERS = ["house", "milletMeclisi", "senato"] as const;

/**
 * Direct contest families observed empty in the 2027 qualification replay.
 * These are not all represented in the generic NPP race-priority list, and a
 * newly spawned cycle can have no incumbent to defend it. Give them the same
 * bounded floor as the established chamber families.
 */
const CONTESTABLE_QUALIFICATION_FAMILIES = [
  "ministerPresident",
  "congresoDiputados",
  "senado",
  "eduskunta",
  "vouli",
  "dail",
  "localCouncil",
  "sangiin",
  "president",
  "regionalCouncil",
  // The 1991 successor parliaments have no incumbent supply at opening.
  "nationalAssembly",
  "sejm",
  "senat",
  "chamberOfDeputies",
  // 1991 Soviet Congress: no seated delegation to defend, so a cycle opened
  // after the Founding needs the same floor.
  "unionCongressDeputy",
] as const;

/** All election types this phase files a floor candidate into. */
const CONTESTABLE = [
  ...CONTESTABLE_SINGLE_SEAT,
  ...CONTESTABLE_MULTI_SEAT_ONEPARTY,
  ...CONTESTABLE_CONCURRENT_CHAMBERS,
  ...CONTESTABLE_QUALIFICATION_FAMILIES,
] as const;

/** Circuit breaker against malformed data — real turns file a handful. */
const MAX_CHALLENGERS_PER_TURN = 400;

/**
 * During the pre-iteration FOUNDING phase this phase widens to every cycle-0
 * race, and fields EVERY default party rather than just the top two.
 *
 * The founding phase is the "fresh standup" case above taken to its limit:
 * chambers seed vacant on purpose, so there is not one incumbent anywhere in
 * the world to defend a seat, and the entire field has to come from the scarce
 * priority-ordered generic fill in `electionEntry` — which hands out at most one
 * NPP per (party, home-state) per turn while every race in the world is open at
 * once. Measured on a 1953-default founding sim (3 seeds, turns 1-49):
 *
 *   - 44% of founding races (293/669) closed with ZERO candidates and seated
 *     nobody — AT, DE, FI, FR, GR, IT, SE and TR founded with every single race
 *     empty, plus all 11 DE Landtage, all 12 UK regional councils, both JP
 *     Sangiin classes and every JP/NG regional council;
 *   - a further 22% drew exactly one candidate (a coronation, not an election);
 *   - only 34% were contested at all.
 *
 * Fielding every default party (not the top two) is deliberate: a founding that
 * seats Italy's Camera from a two-way race produces a two-party chamber for a
 * five-party country, and cross-seed outcome variance measured 9% — the founding
 * was replaying the seed file rather than holding an election. One-party states
 * are unaffected: they have exactly one default party, so they still found with
 * a single-party ballot, which is the correct 1953 behaviour.
 */
/**
 * File bench "challenger" candidates into open primaries that would otherwise
 * resolve UNCONTESTED / EMPTY:
 *   - directly-elected single-seat offices (governor, senate),
 *   - one-party multi-seat sub-national congresses (CN peoplesCongress),
 *   - regional chambers vulnerable to concurrent-cycle pool exhaustion.
 *
 * Single-winner races seat exactly one incumbent, so to be a contest the OTHER
 * major party needs a candidate. The generic NPP entry (nppBehavior Phase 2)
 * consumes its scarce free-NPP pool highest-RACE_PRIORITY-first, so governor
 * (LAST in RACE_PRIORITY) is starved and its short primary window closes empty.
 *
 * A one-party congress (CN People's Congress) with no seeded incumbents has no
 * seat-holders to defend, so it too relies entirely on that scarce generic fill
 * and can close with ZERO candidates; filing the approved default parties
 * directly guarantees a non-empty primary so the PR general seats winners.
 *
 * This phase runs just before nppBehavior and files the challenger DIRECTLY into
 * the specific primary (not via the priority-ordered Phase-2 fill), so the
 * lowest-priority race is guaranteed a candidate. It reuses a free NPP from
 * that (party, home-state) bucket when one exists. Only non-player countries
 * may generate a replacement via `createNPP` (positions inherited from the
 * party doc, so a correctly-seeded party yields a correctly-positioned
 * challenger).
 *
 * Bounded and self-extinguishing: only fires for an open single-seat primary
 * that (a) has no candidate for that major party, (b) where the party has
 * genuine regional presence. Once filed, the condition stops, and nppBehavior's
 * Phase-2 (which reloads context after this phase) does not double-fill. Runs
 * in the live engine and the elections-only sim. Returns the number of
 * candidates filed.
 */
export async function processChallengerGeneration(now: Date): Promise<number> {
  const db = await getDb();

  const gs = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: { currentTurn: 1, preIteration: 1, regionMode: 1 } }
  );
  const currentTurn = gs?.currentTurn;
  const founding = gs?.preIteration?.active === true;
  const isRpMode = gs?.regionMode === "rp";

  // Open covered primaries: active AND still in the primary window
  // (turn-first, drift-immune, mirrors loadNPPContext's electionFilter).
  // General-only races (primaryDurationHours: 0) stay open for filing until end.
  const primaryOpen =
    typeof currentTurn === "number"
      ? [
          { primaryEndTurn: { $gt: currentTurn } },
          { primaryEndTurn: { $exists: false }, primaryEndTime: { $gt: now } },
          { primaryDurationHours: 0, endTurn: { $gt: currentTurn } },
        ]
      : [{ primaryEndTime: { $gt: now } }, { primaryDurationHours: 0, endTime: { $gt: now } }];
  const openRaces = await electionsCollection(db)
    .find(
      founding
        ? {
            status: "active",
            cycle: 0,
            $or: primaryOpen,
          }
        : {
            status: "active",
            electionType: { $in: [...CONTESTABLE] },
            $or: primaryOpen,
          },
      {
        projection: {
          _id: 1,
          electionType: 1,
          state: 1,
          countryId: 1,
          primaryDurationHours: 1,
          totalSeats: 1,
          specialPresidentRound: 1,
          brazilPresidentialRound: 1,
          russianPresidentialRound: 1,
        },
      }
    )
    .toArray();
  const openPrimaries = openRaces.filter((race) => !isPresidentialRunoff(race));
  if (openPrimaries.length === 0) return 0;
  // Runtime access overrides matter: a country can be opened to players without
  // a deploy. Resolve once for the phase, never once per race or party.
  const countryAccess = await getAllCountryAccess(db);

  // Top-2 default ("major") parties per country — same convention as the admin
  // generator and the party-fielding gate.
  const partyDocs = await politicalPartiesCollection(db)
    .find(
      { isDefunct: { $ne: true }, regimeStatus: { $ne: "banned" } },
      {
        projection: {
          sequentialId: 1,
          countryId: 1,
          isDefault: 1,
          tier: 1,
          createdTurn: 1,
          nppElectionMatureAtTurn: 1,
          createdAt: 1,
          economicPosition: 1,
          socialPosition: 1,
        },
      }
    )
    .toArray();
  const eligibleKeys = buildNppElectionEligiblePartyKeys(partyDocs, now, currentTurn);
  const defaultsByCountry = new Map<string, number>();
  const majorsByCountry = new Map<string, string[]>();
  const largePartyKeys = new Set<string>();
  const standardPartyKeys = new Set<string>();
  for (const p of partyDocs) {
    const cty = String(p.countryId ?? "US");
    const list = majorsByCountry.get(cty) ?? [];
    // Founding: field the country's WHOLE default roster so the chamber it
    // seats reflects the era's real party system. Steady state: top-2 only,
    // which is all a single-seat race needs to become a contest. RP
    // general-only races also consider every eligible party.
    const defaultCount = defaultsByCountry.get(cty) ?? 0;
    const partyKey = `${cty}:${p.sequentialId}`;
    if (!eligibleKeys.has(partyKey)) continue;
    const isTopTwoDefault = Boolean(p.isDefault && defaultCount < 2);
    if (isTopTwoDefault || p.tier === "major") {
      largePartyKeys.add(partyKey);
    }
    const inStandardRoster = !p.isDefault || founding || defaultCount < 2;
    if (inStandardRoster) {
      standardPartyKeys.add(partyKey);
    }
    if (inStandardRoster || isRpMode) {
      if (p.isDefault) defaultsByCountry.set(cty, defaultCount + 1);
      list.push(String(p.sequentialId));
      majorsByCountry.set(cty, list);
    }
  }

  // Count active candidates per (election, party) so standard races keep a
  // 1-candidate floor and RP general-only races fill up to their party target.
  const cands = await electionCandidatesCollection<Document>(db)
    .aggregate<{ _id: { e: unknown; p: string }; nppIds: unknown[]; count?: number }>([
      { $match: { status: "active" } },
      {
        $group: {
          _id: { e: "$electionId", p: "$party" },
          nppIds: { $addToSet: "$nppId" },
          count: { $sum: 1 },
        },
      },
    ])
    .toArray();
  const candidateCountByKey = new Map<string, number>();
  const electionsWithCandidate = new Set<string>();
  const nppsInActiveCandidacy = new Set<string>();
  for (const c of cands) {
    const key = `${String(c._id.e)}_${c._id.p}`;
    const groupCount = typeof c.count === "number" ? c.count : Math.max(1, c.nppIds.length);
    candidateCountByKey.set(key, (candidateCountByKey.get(key) ?? 0) + groupCount);
    electionsWithCandidate.add(String(c._id.e));
    for (const id of c.nppIds) if (id != null) nppsInActiveCandidacy.add(String(id));
  }

  // Incumbents (hold a seat) are not "free". Reusable free NPPs = non-retired,
  // non-technocrat, non-incumbent, not already an active candidate — grouped by
  // (country:party:home-state) so we can hand one to a primary in its own state.
  const incumbentNppIds = new Set(
    (
      await electedOfficialsCollection<{ nppId?: unknown }>(db)
        .find({ nppId: { $exists: true, $ne: null } }, { projection: { nppId: 1 } })
        .toArray()
    ).map((o) => String(o.nppId))
  );
  const freeNpps = await nppsCollection(db)
    .find(
      { retiredAt: null, isTechnocrat: { $ne: true } },
      {
        projection: {
          _id: 1,
          name: 1,
          party: 1,
          countryId: 1,
          homeState: 1,
          executiveTermsServed: 1,
        },
      }
    )
    .toArray();
  const freeByBucket = new Map<string, NPP[]>();
  const freeByCountryParty = new Map<string, NPP[]>();
  // Generated challengers take their positions from the party rows read
  // above instead of one party read each. Rows without a stored countryId
  // are left out: the per-NPP read matches on countryId and would miss them.
  const generationContext: NPPGenerationContext = {
    existingNames: new Set(freeNpps.map((n) => n.name)),
    partyPositions: new Map(
      partyDocs
        .filter((p) => p.countryId)
        .map((p) => [`${String(p.countryId)}:${String(p.sequentialId)}`, p])
    ),
  };
  for (const n of freeNpps) {
    const id = String(n._id);
    if (incumbentNppIds.has(id) || nppsInActiveCandidacy.has(id)) continue;
    const countryKey = n.countryId ?? "US";
    const k = `${countryKey}:${n.party}:${n.homeState ?? ""}`;
    (freeByBucket.get(k) ?? freeByBucket.set(k, []).get(k)!).push(n);
    const cp = `${countryKey}:${n.party}`;
    (freeByCountryParty.get(cp) ?? freeByCountryParty.set(cp, []).get(cp)!).push(n);
  }

  // Same order as a plain pop(), but a term-limited NPP is never fielded for
  // the nationwide executive (executiveTermLimits.ts).
  const takeFromPool = (pool: NPP[] | undefined, primary: Election): NPP | undefined => {
    if (!pool) return undefined;
    const country = (primary.countryId ?? "US") as CountryId;
    const executive = isNationwideDirectExecutiveElection(
      primary.electionType,
      primary.state,
      country
    );
    for (let i = pool.length - 1; i >= 0; i--) {
      const candidate = pool[i]!;
      if (nppsInActiveCandidacy.has(String(candidate._id))) continue;
      if (executive && hasReachedExecutiveTermLimit(candidate, country)) continue;
      pool.splice(i, 1);
      nppsInActiveCandidacy.add(String(candidate._id));
      return candidate;
    }
    return undefined;
  };
  const takeFreeForRace = (
    country: string,
    party: string,
    state: string,
    primary: Election
  ): NPP | undefined => {
    const exact = takeFromPool(freeByBucket.get(`${country}:${party}:${state}`), primary);
    if (exact) return exact;
    if (state === country) {
      return takeFromPool(freeByCountryParty.get(`${country}:${party}`), primary);
    }
    return undefined;
  };

  // Prioritize nationwide races (e.g. UKR-president, US-president) so a per-turn
  // cap never starves direct executive contests, and give RP founding passes
  // enough headroom to populate all active races in one sweep.
  const orderedPrimaries = [...openPrimaries].sort((a, b) => {
    const aNational = a.state === String(a.countryId ?? "US") ? 0 : 1;
    const bNational = b.state === String(b.countryId ?? "US") ? 0 : 1;
    return aNational - bNational;
  });
  const challengerCap = isRpMode && founding ? 600 : MAX_CHALLENGERS_PER_TURN;

  // statePartyOrg presence + org (for the challenger's quality bonus).
  const spoRows = await statePartyOrgCollection(db)
    .find(
      {},
      { projection: { countryId: 1, stateId: 1, partyId: 1, hasPresence: 1, organization: 1 } }
    )
    .toArray();
  const spoByKey = new Map<string, { hasPresence?: boolean; organization?: number }>();
  const statesWithOrg = new Set<string>();
  for (const r of spoRows) {
    spoByKey.set(`${r.countryId ?? "US"}:${r.stateId}:${r.partyId}`, {
      hasPresence: r.hasPresence,
      organization: r.organization,
    });
    statesWithOrg.add(`${r.countryId ?? "US"}:${r.stateId}`);
  }

  // One territory hold for the pass: each country's fielding parties are
  // claimed and read once, not once per generated challenger.
  const nppBatch = openNppCreationBatch(db, majorsByCountry);
  let filed = 0;
  try {
    for (const primary of orderedPrimaries) {
      if (filed >= challengerCap) break;
      const country = String(primary.countryId ?? "US");
      const supply = getChallengerSupplyPolicy(
        countryAccess[country as CountryId],
        primary.electionType,
        isRpMode
      );
      if (!supply.canReuse) continue;
      const state = primary.state;
      const countryParties = majorsByCountry.get(country) ?? [];
      const rpGeneralOnly = isRpMode && primary.primaryDurationHours === 0;
      const totalSeats = primary.totalSeats ?? 1;
      let raceHasCandidate = electionsWithCandidate.has(String(primary._id));
      for (const party of countryParties) {
        if (filed >= challengerCap) break;
        const partyKey = `${country}:${party}`;
        if (!rpGeneralOnly && !standardPartyKeys.has(partyKey)) continue;
        const isLargeParty = largePartyKeys.has(partyKey);
        const targetCount = rpGeneralOnly
          ? isLargeParty
            ? totalSeats > 1
              ? 3
              : 2
            : totalSeats > 1
              ? totalSeats > 20
                ? 2
                : 1
              : 1
          : 1;
        const candKey = `${String(primary._id)}_${party}`;
        let currentCount = candidateCountByKey.get(candKey) ?? 0;
        if (currentCount >= targetCount) continue;
        const spo = spoByKey.get(`${country}:${state}:${party}`);
        const partyDoc = partyDocs.find(
          (p) => String(p.countryId ?? "US") === country && String(p.sequentialId) === party
        );
        if (!partyDoc?.isDefault) {
          const nationalPresence =
            state === country &&
            spoRows.some(
              (row) => row.countryId === country && row.partyId === party && row.hasPresence
            );
          if (!spo?.hasPresence && !nationalPresence) continue;
        }

        if (!canPartyFieldInState(spo, statesWithOrg.has(`${country}:${state}`), party)) continue; // regional presence

        // Reuse a free NPP from this (country,party,state) bucket if available,
        // else generate one only in a non-player country. Paid recruitment and
        // roster limits must not be bypassed by empty races in player countries.
        while (currentCount < targetCount && filed < challengerCap) {
          let npp = takeFreeForRace(country, party, state, primary);
          const reused = npp !== undefined;
          if (!npp) {
            if (!supply.canGenerate) break;
            npp = await nppBatch.create(
              {
                state,
                party,
                countryId: country as CountryId,
                quality: calculateQualityBonus(spo?.organization ?? 0),
              },
              generationContext
            );
          }

          const candidateDoc: Omit<ElectionCandidate, "_id"> = {
            electionId: primary._id,
            countryId: (primary.countryId ??
              npp.countryId ??
              "US") as ElectionCandidate["countryId"],
            characterId: npp._id,
            characterName: npp.name,
            party: npp.party,
            status: "active",
            support: DEFAULT_CANDIDATE_SUPPORT,
            enteredAt: now,
            isNPP: true,
            nppId: npp._id,
          };
          try {
            await electionCandidatesCollection(db).insertOne(candidateDoc as ElectionCandidate);
            currentCount++;
            candidateCountByKey.set(candKey, currentCount);
            electionsWithCandidate.add(String(primary._id));
            nppsInActiveCandidacy.add(String(npp._id));
            raceHasCandidate = true;
            filed++;
          } catch (error) {
            // Partial unique index: one active candidacy per character. A reused free
            // NPP that was claimed elsewhere this pass just gets skipped for this race.
            if (!isActiveElectionCandidateDuplicateKey(error)) throw error;
            if (!reused) break;
          }
        }
      }

      // AI-only Founding cannot converge while a cycle-0 race has no candidate or vote
      // coverage. Regional presence still controls which parties normally field,
      // but incomplete seed org data must not strand the office forever. Give a
      // wholly-empty founding race one fallback candidate from the country's first
      // default party. This also covers national executive races, whose state is
      // the country code and therefore has no statePartyOrg row by design.
      if (founding && supply.canGenerate && !raceHasCandidate && filed < challengerCap) {
        const party = countryParties.find((id) =>
          partyDocs.some(
            (p) =>
              p.isDefault &&
              String(p.countryId ?? "US") === country &&
              String(p.sequentialId) === id
          )
        );
        if (party) {
          let npp = takeFreeForRace(country, party, state, primary);
          if (!npp) {
            npp = await nppBatch.create(
              { state, party, countryId: country as CountryId, quality: 0 },
              generationContext
            );
          }
          const candidateDoc: Omit<ElectionCandidate, "_id"> = {
            electionId: primary._id,
            countryId: (primary.countryId ??
              npp.countryId ??
              "US") as ElectionCandidate["countryId"],
            characterId: npp._id,
            characterName: npp.name,
            party: npp.party,
            status: "active",
            support: DEFAULT_CANDIDATE_SUPPORT,
            enteredAt: now,
            isNPP: true,
            nppId: npp._id,
          };
          try {
            await electionCandidatesCollection(db).insertOne(candidateDoc as ElectionCandidate);
            const candKey = `${String(primary._id)}_${party}`;
            candidateCountByKey.set(candKey, (candidateCountByKey.get(candKey) ?? 0) + 1);
            electionsWithCandidate.add(String(primary._id));
            nppsInActiveCandidacy.add(String(npp._id));
            filed++;
          } catch (error) {
            if (!isActiveElectionCandidateDuplicateKey(error)) throw error;
          }
        }
      }
    }
  } finally {
    await nppBatch.close();
  }

  if (filed > 0) {
    logger.info(
      "Turn",
      `generateChallengers: filed ${filed} floor candidate(s) into uncovered primaries`
    );
  }
  return filed;
}
