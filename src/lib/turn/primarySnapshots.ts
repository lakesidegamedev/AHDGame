import { withSessionDb } from "@/lib/db/sessionDb";
/**
 * Primary-phase snapshots: each turn records every open primary's standings,
 * accrues non-presidential primary ballots over the ballot window, and writes
 * the presidential per-state polling projection.
 */
import { primeCountryStates } from "@/lib/countryState";
import { buildRegionalBonusMaps, loadRegionalBonusRows } from "@/lib/primaryRegionalBonusLoader";
import { primaryWinMomentumFromTally } from "@/lib/elections/primaryRegional/rules";
import { usesLegacyPresidentialCampaign } from "@/lib/countries/ru/rules/presidentialCampaign";
import { applyStandingAds } from "@/lib/campaignTargeting/standingAds";
import { buildGranularElectorateSubstrate } from "@/lib/demographics/granularElectorate";
import {
  usesCampaignRules,
  usesCampaignAds,
  turnoutForElection,
  targetedAdBonuses,
  meanAdBonus,
  campaignPrimaryScore,
  CAMPAIGN_RULES_VERSION,
} from "@/lib/campaignTargeting/rules";
import {
  loadCampaignProjectionContext,
  loadRegionalCampaignCells,
} from "@/lib/campaignTargeting/audience";
import { getDb } from "@/lib/mongodb";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type {
  Election,
  ElectionCandidate,
  ElectionVoteTally,
  PoliticalParty as PoliticalPartyType,
  PrimarySnapshot,
  PrimarySnapshotEntry,
  State,
  StateDemographics,
  StateDemographicTurnout,
  StatePartyOrg,
} from "@/lib/db/types";
import {
  primarySharePctSoftmax,
  PRIMARY_SHARE_SOFTMAX_TEMPERATURE,
  buildPartyChairMaps,
  resolvePartyChairPrimaryRole,
  scorePrimaryCandidate,
} from "@/lib/primaryScore";
import { parseSeatId } from "@/lib/seats/seatId";
import { type CountryId } from "@/lib/constants/countries";
import { resolveTurnWindow } from "@/lib/elections/engine/voteCalculations";
import { eraYearContextFromGameState } from "@/lib/era/context";
import {
  accruePrimaryBallotTurn,
  ballotSharesWithinParty,
  partyPrimaryPools,
  primaryBallotWindow,
} from "@/lib/turn/primaryBallots";
import {
  summarizePrimaryProjection,
  presidentialPrimaryStanding,
} from "@/lib/elections/presidentialPrimaryDisplay";
import { resolvePartyFamily, getTotalDelegatesForFamily } from "@/lib/constants/primaryCalendar";
import {
  loadCandidateEnrichmentPreload,
  type CandidateEnrichmentPreload,
} from "@/lib/elections/engine/candidateEnrichment";
import { primaryOpenFilter } from "@/lib/elections/electionDeadlineFilters";
import { scopeFilter, type ElectionSweepScope } from "./electionSweepScope";
import { planTurnSlice, type TurnSlicePart } from "@/lib/elections/rules/turnSlice";
import { getElectionsCollection } from "@/lib/db/collections/elections";
import { getStatesCollection } from "@/lib/db/collections/states";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { stateDemographicTurnoutCollection } from "@/lib/db/repositories/stateDemographicTurnout";
import { demographicDefaultsCollection } from "@/lib/db/repositories/demographicDefaults";
import { primarySnapshotsCollection } from "@/lib/db/repositories/primarySnapshots";

const PRIMARY_ORG_PROJECTION = {
  stateId: 1,
  partyId: 1,
  chairId: 1,
  organization: 1,
  registration: 1,
  primarySurge: 1,
} as const;

async function loadOpenPrimaryElections(
  db: Db,
  now: Date,
  currentTurn: number,
  scope?: ElectionSweepScope
) {
  // Elections still in their primary phase, using turn first and Date as a fallback.
  const elections = await getElectionsCollection(db);
  return elections
    .find(
      {
        ...scopeFilter(scope),
        status: { $in: ["upcoming", "active"] },
        ...primaryOpenFilter(currentTurn, now),
      },
      {
        projection: {
          electionType: 1,
          countryId: 1,
          state: 1,
          seatId: 1,
          startTime: 1,
          primaryEndTime: 1,
          endTime: 1,
          startTurn: 1,
          primaryEndTurn: 1,
          endTurn: 1,
          createdAt: 1,
          campaignRulesVersion: 1,
        },
      }
    )
    .toArray();
}

function primaryStaticScope(activeElections: readonly Election[]) {
  const hasPresident = activeElections.some(usesLegacyPresidentialCampaign);
  // Region IDs for state-level alignment lookups (skip presidential).
  const snapshotRegionLookups = activeElections
    .filter((e) => !usesLegacyPresidentialCampaign(e))
    .map((e) => ({
      regionId: e.seatId ? parseSeatId(e.seatId).localRegionId : e.state,
      countryId: (e.countryId ?? "US") as CountryId,
    }))
    .filter((r): r is { regionId: string; countryId: CountryId } => Boolean(r.regionId));
  const uniqueSnapshotRegionKeys = new Set(
    snapshotRegionLookups.map((r) => `${r.countryId}:${r.regionId}`)
  );

  const snapshotRegionIds = [...new Set(snapshotRegionLookups.map((r) => r.regionId))] as string[];

  return { hasPresident, uniqueSnapshotRegionKeys, snapshotRegionIds };
}

function loadPrimaryImmutableTables(db: Db, scope: ReturnType<typeof primaryStaticScope>) {
  const { uniqueSnapshotRegionKeys, snapshotRegionIds } = scope;
  return Promise.all([
    politicalPartiesCollection<PoliticalPartyType>(db)
      .find(
        {},
        {
          projection: {
            sequentialId: 1,
            countryId: 1,
            chairId: 1,
            abbreviation: 1,
            regimeStatus: 1,
            economicPosition: 1,
            socialPosition: 1,
            primaryCalendar: 1,
          },
        }
      )
      .toArray(),
    uniqueSnapshotRegionKeys.size > 0
      ? getStatesCollection(db).then((states) =>
          states
            .find(
              {
                $or: [...uniqueSnapshotRegionKeys].map((key) => {
                  const [countryId, regionId] = key.split(":");
                  return countryId === regionId
                    ? { countryId: countryId as CountryId }
                    : { _id: regionId, countryId: countryId as CountryId };
                }),
              },
              { projection: { countryId: 1, population: 1, votingEligiblePopulation: 1 } }
            )
            .toArray()
        )
      : Promise.resolve([] as State[]),
    // Ballot-accrual inputs: the same demographic turnout machinery the
    // general's vote engine runs, so a primary's pool and a general's pool
    // come from one source of truth. All of these degrade to "no accrual, keep
    // score-based shares" when a world has not seeded them.
    snapshotRegionIds.length > 0
      ? stateDemographicsCollection(db)
          .find({ _id: { $in: snapshotRegionIds } })
          .toArray()
      : Promise.resolve([] as StateDemographics[]),
  ] as const);
}

function loadPrimaryLiveTables(db: Db, scope: ReturnType<typeof primaryStaticScope>) {
  const { hasPresident, snapshotRegionIds } = scope;
  return Promise.all([
    // The presidential path needs every state's org rows; ballot accrual only
    // needs the rows for the regions actually holding a primary this turn.
    hasPresident
      ? statePartyOrgCollection(db).find({}, { projection: PRIMARY_ORG_PROJECTION }).toArray()
      : snapshotRegionIds.length > 0
        ? statePartyOrgCollection(db)
            .find({ stateId: { $in: snapshotRegionIds } }, { projection: PRIMARY_ORG_PROJECTION })
            .toArray()
        : Promise.resolve([] as StatePartyOrg[]),
    snapshotRegionIds.length > 0
      ? stateDemographicTurnoutCollection(db)
          .find({ _id: { $in: snapshotRegionIds } })
          .toArray()
      : Promise.resolve([] as StateDemographicTurnout[]),
    snapshotRegionIds.length > 0
      ? demographicDefaultsCollection(db)
          .find({ _id: { $in: snapshotRegionIds } })
          .toArray()
      : Promise.resolve([] as StateDemographics[]),
  ] as const);
}

type PrimaryStaticScope = ReturnType<typeof primaryStaticScope>;

function coversPrimaryRegions(loaded: PrimaryStaticScope, current: PrimaryStaticScope): boolean {
  return [...current.uniqueSnapshotRegionKeys].every((key) =>
    loaded.uniqueSnapshotRegionKeys.has(key)
  );
}

export async function preloadPrimarySnapshotRegions(db: Db, now: Date, turn: number) {
  const elections = await loadOpenPrimaryElections(db, now, turn);
  if (!elections.length) return null;
  const scope = primaryStaticScope(elections);
  return { scope, tables: await loadPrimaryImmutableTables(db, scope) };
}

async function loadPrimarySnapshotTables(
  db: Db,
  scope: PrimaryStaticScope,
  regions?: ReturnType<typeof preloadPrimarySnapshotRegions>
) {
  const [[parties, stateDocs, demographics], [orgs, turnout, defaults]] = await Promise.all([
    Promise.resolve(regions).then((preloaded) =>
      preloaded && coversPrimaryRegions(preloaded.scope, scope)
        ? preloaded.tables
        : loadPrimaryImmutableTables(db, scope)
    ),
    loadPrimaryLiveTables(db, scope),
  ]);
  return [parties, orgs, stateDocs, demographics, turnout, defaults] as const;
}

export async function preloadPrimarySnapshotTables(
  db: Db,
  now: Date,
  turn: number,
  regions?: ReturnType<typeof preloadPrimarySnapshotRegions>
) {
  const elections = await loadOpenPrimaryElections(db, now, turn);
  if (!elections.length) return null;
  const scope = primaryStaticScope(elections);
  return { scope, tables: await loadPrimarySnapshotTables(db, scope, regions) };
}

/**
 * Record a primary standings snapshot for every election currently in primary phase.
 * Called each turn so the hourly trend graph stays populated.
 *
 * `slice: "early"` is the half-hour results tick: it banks half of the coming
 * turn's primary ballots for races whose turn-bounded ballot window is open,
 * and the turn banks the rest. Presidential primaries, score-only races and
 * the presidential polling projection stay on the turn.
 */
export async function recordPrimarySnapshots(
  now: Date,
  currentTurn: number,
  scope?: ElectionSweepScope,
  options?: {
    slice?: "early";
    db?: Db;
    staticTables?: ReturnType<typeof preloadPrimarySnapshotTables>;
  }
): Promise<number> {
  const rootDb = options?.db ?? (await getDb());
  const db = rootDb;
  const early = options?.slice === "early";

  const openElections = await loadOpenPrimaryElections(db, now, currentTurn, scope);
  // The early slice only banks ballots for turn-bounded regional primaries.
  const activeElections = early
    ? openElections.filter(
        (election) =>
          !usesLegacyPresidentialCampaign(election) &&
          typeof election.startTurn === "number" &&
          typeof election.primaryEndTurn === "number"
      )
    : openElections;

  if (activeElections.length === 0) return 0;

  const electionIds = activeElections.map((e) => e._id);

  const staticScope = primaryStaticScope(activeElections);
  const { hasPresident } = staticScope;

  const presElections = activeElections.filter(usesLegacyPresidentialCampaign);
  const candidatesRead = electionCandidatesCollection(db)
    .find({ electionId: { $in: electionIds }, status: "active" })
    .toArray();
  const preloaded = await options?.staticTables;
  const staticTables =
    preloaded &&
    hasPresident === preloaded.scope.hasPresident &&
    staticScope.uniqueSnapshotRegionKeys.size === preloaded.scope.uniqueSnapshotRegionKeys.size &&
    [...staticScope.uniqueSnapshotRegionKeys].every((key) =>
      preloaded.scope.uniqueSnapshotRegionKeys.has(key)
    )
      ? preloaded.tables
      : loadPrimarySnapshotTables(db, staticScope);
  const [
    [
      parties,
      statePartyOrgs,
      stateDocs,
      regionDemographicsDocs,
      regionTurnoutDocs,
      regionDefaultsDocs,
    ],
    allCandidates,
    snapshotGameState,
    presInputs,
  ] = await Promise.all([
    staticTables,
    candidatesRead,
    gameStateCollection<{
      _id: string;
      preset?: string;
      currentYear?: number;
      startingYear?: number;
    }>(db).findOne(
      { _id: "current" },
      { projection: { preset: 1, currentYear: 1, startingYear: 1 } }
    ),
    loadPresidentialSnapshotInputs(db, presElections, candidatesRead),
  ]);
  // Use composite keys to avoid cross-country sequential ID collisions
  const partyMap = new Map(parties.map((p) => [`${p.countryId ?? "US"}:${p.sequentialId}`, p]));
  const partyChairMaps = buildPartyChairMaps(parties, statePartyOrgs);
  const partyOrgByStateParty = new Map<string, number>();
  for (const po of statePartyOrgs) {
    partyOrgByStateParty.set(`${po.stateId}_${po.partyId}`, po.organization ?? 0);
  }
  const stateMap = new Map(stateDocs.map((s) => [`${s.countryId}:${s._id}`, s]));

  const candidatesByElection = new Map<string, typeof allCandidates>();
  for (const c of allCandidates) {
    const eid = c.electionId.toString();
    const list = candidatesByElection.get(eid) ?? [];
    list.push(c);
    candidatesByElection.set(eid, list);
  }

  const enrichmentPreload =
    allCandidates.length > 0
      ? await loadCandidateEnrichmentPreload(db, allCandidates, electionIds, statePartyOrgs)
      : null;
  if (enrichmentPreload) applyStandingAds(allCandidates, enrichmentPreload.charactersById);

  const advertisedCountries = new Set(
    activeElections
      .filter(
        (e) =>
          !usesLegacyPresidentialCampaign(e) &&
          e.state === e.countryId &&
          candidatesByElection
            .get(e._id.toString())
            ?.some((candidate) => candidate.targetedAds?.length)
      )
      .map((e) => e.countryId)
  );
  const nationalCampaignCells = advertisedCountries.size
    ? await loadRegionalCampaignCells(
        db,
        stateDocs.filter((state) => advertisedCountries.has(state.countryId)),
        new Set(
          activeElections
            .filter((e) => !usesCampaignRules(e))
            .map((e) => `${e.countryId}:${e.state}`)
        )
      )
    : new Map();
  // ── Primary ballot accrual inputs ─────────────────────────────────────────
  // Per-region turnout pool from the same census cells the general vote
  // engine counts, and per-region party registration shares. Regions missing any
  // of the inputs simply never enter these maps, and their races keep the
  // legacy score-share behavior end to end.
  const eraYear = eraYearContextFromGameState(snapshotGameState);
  const demographicsByRegion = new Map(regionDemographicsDocs.map((d) => [d._id as string, d]));
  const turnoutDocByRegion = new Map(regionTurnoutDocs.map((t) => [t._id as string, t]));
  const registrationByRegion = new Map<string, Map<string, number>>();
  for (const po of statePartyOrgs) {
    if (typeof po.registration !== "number") continue;
    const perParty = registrationByRegion.get(po.stateId) ?? new Map<string, number>();
    perParty.set(po.partyId, po.registration);
    registrationByRegion.set(po.stateId, perParty);
  }
  const modernRegionKeys = new Set(
    activeElections
      .filter((e) => usesCampaignAds(e, candidatesByElection.get(e._id.toString()) ?? []))
      .filter((e) => !usesLegacyPresidentialCampaign(e))
      .map(
        (e) =>
          `${e.countryId}:${e.seatId ? parseSeatId(e.seatId).localRegionId : e.state}:${usesCampaignRules(e) ? 1 : 0}`
      )
  );
  const defaultsByRegion = new Map(regionDefaultsDocs.map((doc) => [doc._id, doc]));
  const campaignSubstrates = new Map<
    string,
    Pick<
      NonNullable<ReturnType<typeof buildGranularElectorateSubstrate>>,
      "totalPool" | "campaignCells"
    >
  >();
  for (const key of modernRegionKeys) {
    const [country, regionId, version] = key.split(":");
    const state = stateMap.get(`${country}:${regionId}`);
    const demographics = demographicsByRegion.get(regionId);
    if (!state || !demographics) continue;
    const turnoutDoc = turnoutForElection(turnoutDocByRegion.get(regionId), {
      campaignRulesVersion: Number(version),
    });
    const electorate = state.votingEligiblePopulation ?? state.population;
    const substrate = buildGranularElectorateSubstrate({
      countryId: country,
      stateId: regionId,
      preset: snapshotGameState?.preset,
      ...eraYear,
      campaignRulesVersion: CAMPAIGN_RULES_VERSION,
      currentTurn,
      turnoutDoc,
      statePopulation: electorate,
      demographics,
      enriched: [],
      demographicDefaults: defaultsByRegion.get(regionId),
    });
    if (substrate) {
      campaignSubstrates.set(key, {
        totalPool: substrate.totalPool,
        campaignCells: substrate.campaignCells,
      });
    }
  }
  const baselineRegionKeys = new Set<string>();
  for (const election of activeElections) {
    if (!election.seatId || usesLegacyPresidentialCampaign(election)) continue;
    if (!primaryBallotWindow(election, currentTurn, now)?.open) continue;
    const regionId = parseSeatId(election.seatId).localRegionId;
    if (!regionId) continue;
    const key = `${election.countryId ?? "US"}:${regionId}`;
    if (!usesCampaignRules(election) || !campaignSubstrates.has(`${key}:1`)) {
      baselineRegionKeys.add(key);
    }
  }
  const turnoutPoolByRegionKey = new Map<string, number>();
  for (const key of baselineRegionKeys) {
    const [country, regionId] = key.split(":");
    const stateDoc = stateMap.get(key);
    const demographics = demographicsByRegion.get(regionId);
    if (!stateDoc || !demographics) continue;
    const electorate = stateDoc.votingEligiblePopulation ?? stateDoc.population;
    if (!(electorate > 0)) continue;
    const totalPool =
      buildGranularElectorateSubstrate({
        countryId: country,
        stateId: regionId,
        preset: snapshotGameState?.preset,
        ...eraYear,
        currentTurn,
        turnoutDoc: turnoutDocByRegion.get(regionId),
        statePopulation: electorate,
        demographics,
        enriched: [],
      })?.totalPool ?? 0;
    if (totalPool > 0) turnoutPoolByRegionKey.set(key, totalPool);
  }

  const presPreset = hasPresident ? snapshotGameState?.preset : undefined;
  const charMap = enrichmentPreload?.charactersById;
  const nppMap = enrichmentPreload?.nppsById;
  const projectPresidential =
    enrichmentPreload && presInputs
      ? await preparePresidentialProjections(
          db,
          presElections,
          presInputs,
          candidatesByElection,
          partyMap,
          statePartyOrgs,
          enrichmentPreload,
          presPreset
        )
      : null;
  const presProjections = projectPresidential?.(presInputs?.momentumTallies ?? []);

  const scoreElection = (
    election: Election,
    candidates: typeof allCandidates,
    presProjection?: PresidentialProjection
  ) => {
    const isPresident = usesLegacyPresidentialCampaign(election);
    // Resolve state lean for state-level alignment (skip president).
    let raceStateEconLean: number | null | undefined;
    let raceStateSocialLean: number | null | undefined;
    if (!isPresident && election.seatId) {
      const localRegionId = parseSeatId(election.seatId).localRegionId;
      if (localRegionId) {
        const stateDoc = stateMap.get(`${election.countryId ?? "US"}:${localRegionId}`);
        if (
          stateDoc &&
          typeof stateDoc.cachedEconomicLean === "number" &&
          typeof stateDoc.cachedSocialLean === "number"
        ) {
          raceStateEconLean = stateDoc.cachedEconomicLean;
          raceStateSocialLean = stateDoc.cachedSocialLean;
        }
      }
    }

    const regionIdForAds = election.seatId
      ? parseSeatId(election.seatId).localRegionId
      : election.state;
    const campaignSubstrate = usesCampaignAds(election, candidates)
      ? campaignSubstrates.get(
          `${election.countryId}:${regionIdForAds}:${usesCampaignRules(election) ? 1 : 0}`
        )
      : undefined;
    const regionalAdBonuses: Record<string, number> = {};
    const byParty: Record<string, PrimarySnapshotEntry[]> = {};

    const partiesWithPlayerCandidate = new Set(
      candidates.filter((candidate) => !candidate.isNPP).map((candidate) => candidate.party)
    );
    for (const c of candidates) {
      const party = partyMap.get(`${election.countryId ?? "US"}:${c.party}`);
      const partyEcon = party?.economicPosition ?? 0;
      const partySocial = party?.socialPosition ?? 0;

      let econ = 0,
        social = 0,
        favorability = 50,
        politicalInfluence = 0,
        nationalInfluence: number | undefined,
        candidateInfamy: number | undefined;
      if (c.isNPP && c.nppId) {
        const npp = nppMap?.get(c.nppId.toString());
        if (npp) {
          econ = npp.policies.economic;
          social = npp.policies.social;
          favorability = npp.favorability;
          politicalInfluence = npp.politicalInfluence;
        }
      } else {
        const char = charMap?.get(c.characterId.toString());
        if (char) {
          econ = char.policies.economic;
          social = char.policies.social;
          favorability = char.favorability;
          politicalInfluence = char.politicalInfluence;
          nationalInfluence = char.nationalInfluence;
          candidateInfamy = char.infamy;
        }
      }

      const adCells =
        campaignSubstrate?.campaignCells ??
        nationalCampaignCells.get(
          `${election.countryId}:${election.state}${usesCampaignRules(election) ? "" : ":0"}`
        );
      if (!isPresident && adCells && c.targetedAds?.length) {
        const cells = adCells;
        regionalAdBonuses[c._id.toString()] = meanAdBonus(
          cells,
          targetedAdBonuses(
            cells,
            { economicLean: econ, socialLean: social },
            c.targetedAds,
            regionIdForAds ?? election.state,
            currentTurn
          )
        );
      }

      // Presidential projections use delegate-consistent standings.
      const presStanding = presProjection?.standingByCandidate.get(String(c._id));
      const usePresProjection = presProjection?.partiesWithProjection.has(c.party) ?? false;
      let primaryScore = usePresProjection
        ? (presStanding?.standing ?? 0)
        : scorePrimaryCandidate({
            isPresidential: isPresident,
            isNPP: Boolean(c.isNPP),
            hasPlayerInParty: partiesWithPlayerCandidate.has(c.party),
            candidateEcon: econ,
            candidateSocial: social,
            partyEcon,
            partySocial,
            favorability,
            politicalInfluence,
            nationalInfluence,
            partyInfluence: charMap?.get(c.characterId.toString())?.partyInfluence,
            partyChairRole: c.isNPP
              ? null
              : resolvePartyChairPrimaryRole(c.characterId.toString(), partyChairMaps),
            infamy: candidateInfamy,
            stateEconLean: raceStateEconLean,
            stateSocialLean: raceStateSocialLean,
            support: c.support,
          });
      const adBonus = regionalAdBonuses[c._id.toString()] ?? 0;
      if (adBonus !== 0)
        primaryScore = campaignPrimaryScore(
          primaryScore,
          adBonus,
          PRIMARY_SHARE_SOFTMAX_TEMPERATURE
        );
      if (!byParty[c.party]) byParty[c.party] = [];
      byParty[c.party].push({
        candidateId: c._id.toString(),
        characterName: c.characterName,
        party: c.party,
        primaryScore,
        sharePct: presStanding?.sharePct ?? 0,
      });
    }

    for (const [partyId, entries] of Object.entries(byParty)) {
      // Projection path already set delegate/vote sharePct; just order it.
      if (presProjection?.partiesWithProjection.has(partyId)) {
        entries.sort((a, b) => b.primaryScore - a.primaryScore);
        continue;
      }
      const shares = primarySharePctSoftmax(entries.map((e) => e.primaryScore));
      entries.forEach((entry, i) => {
        entry.sharePct = shares[i];
      });
      entries.sort((a, b) => b.primaryScore - a.primaryScore);
    }

    return byParty;
  };
  const regionalScores = new Map(
    activeElections
      .filter((election) => !usesLegacyPresidentialCampaign(election))
      .map((election) => {
        const id = String(election._id);
        return [id, scoreElection(election, candidatesByElection.get(id) ?? [])] as const;
      })
  );

  return withSessionDb(rootDb, async (txDb) => {
    const txElections = await getElectionsCollection(txDb);
    await txElections.updateMany(
      { _id: { $in: electionIds } },
      { $inc: { primarySnapshotRevision: 1 } }
    );
    const [existingPrimaryTallies, sameTurnSnapshots] = await Promise.all([
      electionVoteTalliesCollection(txDb)
        .find(
          { electionId: { $in: electionIds } },
          {
            projection: {
              electionId: 1,
              primaryVotes: 1,
              ...(hasPresident &&
                !early && {
                  "primaryWaveHistory.statesVoted": 1,
                  primaryStateVotes: 1,
                }),
            },
          }
        )
        .toArray(),
      primarySnapshotsCollection(txDb)
        .find(
          { electionId: { $in: electionIds }, turn: currentTurn },
          { projection: { electionId: 1, slicePart: 1 } }
        )
        .toArray(),
    ]);
    if (!charMap || !nppMap) return 0;
    // A wave can settle between the preload and the election fence.
    const polling =
      presInputs &&
      projectPresidential &&
      presidentialMomentumChanged(presElections, presInputs.momentumTallies, existingPrimaryTallies)
        ? projectPresidential(existingPrimaryTallies)
        : presProjections;
    // An election without a tally has not entered the first voting wave.
    const ballotTallyOps: AnyBulkWriteOperation<ElectionVoteTally>[] = polling?.size
      ? [...polling].map(([electionId, { byParty }]) => ({
          updateOne: {
            filter: {
              electionId: new ObjectId(electionId),
              "primaryStatePollingHistory.turn": { $ne: currentTurn },
            },
            update: {
              $push: {
                primaryStatePollingHistory: {
                  $each: [{ turn: currentTurn, recordedAt: now, byParty }],
                  $slice: -24,
                },
              } as never,
              $set: { updatedAt: now },
            },
          },
        }))
      : [];
    const primaryVotesByElection = new Map<string, Record<string, number>>();
    for (const t of existingPrimaryTallies) {
      if (t.primaryVotes) primaryVotesByElection.set(t.electionId.toString(), t.primaryVotes);
    }
    // Per-turn idempotency: a turn whose later phase stalled (a stuck
    // corporationTurn lock, cleared and re-run) runs this phase again under the
    // SAME turn number. Live turn 460 ran three times and every open general
    // banked three slices; the primary accrual would do the same. A split turn
    // holds an early and a rest snapshot; each half is recorded once.
    const recordedParts = new Map<string, (TurnSlicePart | undefined)[]>();
    for (const s of sameTurnSnapshots) {
      const eid = s.electionId.toString();
      recordedParts.set(eid, [...(recordedParts.get(eid) ?? []), s.slicePart]);
    }

    const snapshots: PrimarySnapshot[] = [];

    for (const election of activeElections) {
      const electionObjectId = election._id as ObjectId;
      const candidates = candidatesByElection.get(electionObjectId.toString()) ?? [];

      if (candidates.length === 0) continue;
      const slicePlan = planTurnSlice(
        recordedParts.get(electionObjectId.toString()) ?? [],
        options?.slice
      );
      if (!slicePlan) continue;

      const isPresident = usesLegacyPresidentialCampaign(election);

      const byParty = isPresident
        ? scoreElection(election, candidates, polling?.get(String(electionObjectId)))
        : structuredClone(regionalScores.get(String(electionObjectId))!);

      // ── Real primary ballots (non-presidential) ───────────────────────────
      // This turn's score shares allocate this turn's slice of each party's
      // registered-voter pool, accumulating actual ballot counts on the tally.
      // The persisted snapshot then shows CUMULATIVE ballot shares - the same
      // figure resolution will pick the nominee from - mirroring how the
      // presidential path keeps its standing delegate-consistent (#3022).
      // Ballots count only inside the closing window of the primary (as long as
      // the race's general window); before it opens the snapshot carries score
      // standings alone. See primaryBallotWindow for why.
      const ballotWindow = !isPresident ? primaryBallotWindow(election, currentTurn, now) : null;
      let bankedBallots = false;
      if (!isPresident && election.seatId && ballotWindow?.open) {
        const accrualRegionId = parseSeatId(election.seatId).localRegionId;
        const regionKey = `${election.countryId ?? "US"}:${accrualRegionId}`;
        const totalPool = accrualRegionId
          ? ((usesCampaignRules(election)
              ? campaignSubstrates.get(`${regionKey}:1`)?.totalPool
              : undefined) ?? turnoutPoolByRegionKey.get(regionKey))
          : undefined;
        const registration = accrualRegionId
          ? registrationByRegion.get(accrualRegionId)
          : undefined;
        if (accrualRegionId && totalPool && registration) {
          // A split turn's half carries its share of the turn's ballots.
          const pools = partyPrimaryPools(
            totalPool * slicePlan.fraction,
            Object.keys(byParty),
            registration
          );
          if (pools.size > 0) {
            const window = resolveTurnWindow({
              startTurn: ballotWindow.startTurn,
              endTurn: ballotWindow.endTurn,
              startTime: ballotWindow.startTime,
              endTime: ballotWindow.endTime,
              createdAt: election.createdAt,
              currentTurn,
              now,
            });
            const eid = electionObjectId.toString();
            const cumulative = accruePrimaryBallotTurn({
              cumulative: primaryVotesByElection.get(eid) ?? {},
              entriesByParty: new Map(
                Object.entries(byParty).map(([p, entries]) => [
                  p,
                  entries.map((e) => ({ candidateId: e.candidateId, sharePct: e.sharePct })),
                ])
              ),
              poolsByParty: pools,
              totalTurns: window.totalTurns,
              turnIndex: window.turnIndex,
            });
            primaryVotesByElection.set(eid, cumulative);
            bankedBallots = true;

            // Display parity: the snapshot standing becomes the cumulative
            // ballot share wherever the party actually has ballots. Parties
            // with no registration data keep their score-softmax shares.
            for (const entries of Object.values(byParty)) {
              const ballotShares = ballotSharesWithinParty(
                entries.map((e) => e.candidateId),
                cumulative
              );
              if (!ballotShares) continue;
              for (const entry of entries) {
                entry.sharePct = ballotShares.get(entry.candidateId) ?? entry.sharePct;
              }
              entries.sort(
                (a, b) => (cumulative[b.candidateId] ?? 0) - (cumulative[a.candidateId] ?? 0)
              );
            }

            // Names/parties refresh every turn so late entrants appear; _id is
            // pinned to the electionId on insert because the general-phase
            // initElectionVoteTally replaceOne writes a doc with that _id.
            const candidateNames: Record<string, string> = {};
            const candidateParties: Record<string, string> = {};
            for (const c of candidates) {
              candidateNames[c._id.toString()] = c.characterName;
              candidateParties[c._id.toString()] = c.party;
            }
            ballotTallyOps.push({
              updateOne: {
                filter: { electionId: electionObjectId },
                update: {
                  $set: {
                    primaryVotes: cumulative,
                    candidateNames,
                    candidateParties,
                    updatedAt: now,
                  },
                  $setOnInsert: {
                    _id: electionObjectId,
                    electionId: electionObjectId,
                    state: (election.state ?? accrualRegionId) as string,
                    totalVotes: {},
                    turnSnapshots: [],
                    finalized: false,
                    createdAt: now,
                  },
                },
                upsert: true,
              },
            });
          }
        }
      }

      // A score-only race has no ballots to split; it keeps the hourly snapshot.
      if (early && !bankedBallots) continue;
      snapshots.push({
        _id: new ObjectId(),
        electionId: electionObjectId,
        recordedAt: now,
        turn: currentTurn,
        ...(slicePlan.slicePart ? { slicePart: slicePlan.slicePart } : {}),
        byParty,
      });
    }

    if (snapshots.length > 0) {
      await primarySnapshotsCollection(txDb).insertMany(snapshots, { ordered: false });
    }
    if (ballotTallyOps.length > 0) {
      await electionVoteTalliesCollection(txDb).bulkWrite(ballotTallyOps, { ordered: false });
    }

    return snapshots.length;
  });
}

type PresidentialProjection = {
  byParty: Record<string, Record<string, Record<string, number>>>;
  standingByCandidate: Map<string, { standing: number; sharePct: number }>;
  partiesWithProjection: Set<string>;
};

async function loadPresidentialSnapshotInputs(
  db: Db,
  presElections: Election[],
  candidatesRead: Promise<ElectionCandidate[]>
) {
  if (presElections.length === 0) return null;
  const { ELECTORAL_VOTE_UNITS } = await import("@/lib/constants/states");
  const stateIds = [...new Set(ELECTORAL_VOTE_UNITS.map((unit) => unit.stateId))];
  const electionIds = presElections.map((election) => election._id);
  const electionIdKeys = new Set(electionIds.map(String));
  const [statesDocs, demographicsDocs, campaignContext, stateOrgRows, momentumTallies] =
    await Promise.all([
      statesCollection(db)
        .find({ _id: { $in: stateIds } }, { projection: { population: 1 } })
        .toArray(),
      stateDemographicsCollection(db)
        .find({ _id: { $in: stateIds } })
        .toArray(),
      loadCampaignProjectionContext(db, stateIds),
      candidatesRead.then((candidates) =>
        loadRegionalBonusRows(
          db,
          candidates.filter((candidate) => electionIdKeys.has(String(candidate.electionId)))
        )
      ),
      electionVoteTalliesCollection(db)
        .find(
          { electionId: { $in: electionIds } },
          {
            projection: {
              electionId: 1,
              "primaryWaveHistory.statesVoted": 1,
              primaryStateVotes: 1,
            },
          }
        )
        .toArray(),
      primeCountryStates(db, [
        ...new Set(presElections.map((election) => election.countryId ?? "US")),
      ]),
    ]);
  return { stateIds, statesDocs, demographicsDocs, campaignContext, stateOrgRows, momentumTallies };
}

function presidentialMomentumChanged(
  elections: readonly Election[],
  preloaded: readonly ElectionVoteTally[],
  current: readonly ElectionVoteTally[]
): boolean {
  const priorByElection = new Map(preloaded.map((tally) => [String(tally.electionId), tally]));
  const currentByElection = new Map(current.map((tally) => [String(tally.electionId), tally]));
  return elections.some(({ _id }) => {
    const id = String(_id);
    const prior = primaryWinMomentumFromTally(priorByElection.get(id));
    const next = Object.entries(primaryWinMomentumFromTally(currentByElection.get(id)));
    return (
      next.length !== Object.keys(prior).length ||
      next.some(([candidate, value]) => prior[candidate] !== value)
    );
  });
}

async function preparePresidentialProjections(
  db: Db,
  presElections: Election[],
  presInputs: NonNullable<Awaited<ReturnType<typeof loadPresidentialSnapshotInputs>>>,
  candidatesByElection: Map<string, ElectionCandidate[]>,
  partyMap: Map<string, PoliticalPartyType>,
  statePartyOrgs: StatePartyOrg[],
  enrichmentPreload: CandidateEnrichmentPreload,
  preset?: string
) {
  const charMap = enrichmentPreload.charactersById;
  const nppMap = enrichmentPreload.nppsById;
  const { projectPrimaryByState } = await import("@/lib/primaryProjection");
  const { fetchEnrichedCandidates } = await import("@/lib/elections/engine/candidateEnrichment");
  const { stateIds, statesDocs, demographicsDocs, campaignContext, stateOrgRows } = presInputs;
  const stateMap = new Map(statesDocs.map((s) => [s._id as string, s]));
  const demographicsMap = new Map(demographicsDocs.map((d) => [d._id as string, d]));

  const orgMap = new Map<string, number>();
  for (const po of statePartyOrgs) {
    orgMap.set(`${po.stateId}_${po.partyId}`, (po.organization ?? 0) + (po.primarySurge ?? 0));
  }

  type PartyProjectionInput = {
    votes: Parameters<typeof projectPrimaryByState>[0];
    family: ReturnType<typeof resolvePartyFamily>;
    candidateIds: string[];
  };
  const inputsByElection = new Map<string, Map<string, PartyProjectionInput>>();

  for (const election of presElections) {
    const candidates = candidatesByElection.get(election._id.toString()) ?? [];
    if (candidates.length === 0) continue;
    const uniqueParties = [...new Set(candidates.map((c) => c.party))];
    const byParty = new Map<string, PartyProjectionInput>();
    // Scope the party lookup by countryId so sequentialId collisions across
    // countries cannot invert candidate party positions.
    const enrichedAll = await fetchEnrichedCandidates(candidates, {
      includePartyPositions: true,
      countryId: (election.countryId ?? "US") as CountryId,
      parties: [...partyMap.values()].filter(
        (party) => (party.countryId ?? "US") === (election.countryId ?? "US")
      ),
      preload: enrichmentPreload,
      db,
    });

    // Regional bases L1+C - mirror primaryStaggerPhase wiring so the
    // snapshot projection matches what the live stagger produced.
    const homeStateByCharacterIdForBonuses = new Map<string, string | null>();
    const homeStateByNppIdForBonuses = new Map<string, string | null>();
    for (const c of candidates) {
      if (c.isNPP && c.nppId) {
        const npp = nppMap.get(c.nppId.toString());
        homeStateByNppIdForBonuses.set(c.nppId.toString(), npp?.homeState ?? null);
      } else if (!c.isNPP && c.characterId) {
        const char = charMap.get(c.characterId.toString());
        homeStateByCharacterIdForBonuses.set(c.characterId.toString(), char?.homeState ?? null);
      }
    }
    const regionalBonuses = buildRegionalBonusMaps(
      {
        candidates,
        homeStateByCharacterId: homeStateByCharacterIdForBonuses,
        homeStateByNppId: homeStateByNppIdForBonuses,
      },
      stateOrgRows
    );

    for (const partyId of uniqueParties) {
      const partyCandidates = candidates.filter((c) => c.party === partyId);
      if (partyCandidates.length === 0) continue;
      const partyDoc = partyMap.get(`${election.countryId ?? "US"}:${partyId}`);
      const enriched = enrichedAll.filter((ec) => ec.party === partyId);
      const candidateMeta = partyCandidates.map((c) => {
        const homeState = c.isNPP
          ? c.nppId
            ? (nppMap.get(c.nppId.toString())?.homeState ?? null)
            : null
          : (charMap.get(c.characterId.toString())?.homeState ?? null);
        return {
          candidateId: c._id.toString(),
          isNPP: Boolean(c.isNPP),
          homeState,
          primaryCampaignState: c.primaryCampaignState ?? null,
          primaryCampaignTicks: c.primaryCampaignTicks ?? 0,
          primarySurgeUsed: c.primarySurgeUsed ?? false,
          primarySurgeBoost: c.primarySurgeBoost,
        };
      });
      byParty.set(partyId, {
        family: resolvePartyFamily(partyId, {
          primaryCalendar: partyDoc?.primaryCalendar ?? null,
          economicPosition: partyDoc?.economicPosition ?? 0,
        }),
        candidateIds: partyCandidates.map((candidate) => String(candidate._id)),
        votes: {
          // Same seed as the live wave, so the projection sees the same state swing.
          regionalSeed: String(election._id),
          campaignContext: {
            ...campaignContext,
            campaignRulesVersion: election.campaignRulesVersion ?? 0,
          },
          candidates: enriched,
          candidateMeta,
          stateIds,
          stateMap,
          demographicsMap,
          statePartyOrgs: orgMap,
          partyPosition: {
            economicPosition: partyDoc?.economicPosition ?? 0,
            socialPosition: partyDoc?.socialPosition ?? 0,
          },
          stateOrgByStateAndCandidate: regionalBonuses.stateOrgByStateAndCandidate,
          homeStateByCandidate: regionalBonuses.homeStateByCandidate,
          countryId: (election.countryId ?? "US") as CountryId,
        },
      });
    }
    inputsByElection.set(String(election._id), byParty);
  }

  return (tallies: readonly ElectionVoteTally[]): Map<string, PresidentialProjection> => {
    const momentum = new Map(
      tallies.map((tally) => [String(tally.electionId), primaryWinMomentumFromTally(tally)])
    );
    const projections = new Map<string, PresidentialProjection>();
    for (const [id, parties] of inputsByElection) {
      const byParty: PresidentialProjection["byParty"] = {};
      const standingByCandidate: PresidentialProjection["standingByCandidate"] = new Map();
      const partiesWithProjection = new Set<string>();
      for (const [partyId, { votes, family, candidateIds }] of parties) {
        const { byState } = projectPrimaryByState({ ...votes, winMomentum: momentum.get(id) });
        byParty[partyId] = byState;
        const summary = summarizePrimaryProjection({
          stateIds: Object.keys(byState),
          family,
          candidateIds,
          totalDelegates: getTotalDelegatesForFamily(family, preset),
          projectedVotesByState: byState,
          preset,
        });
        const totalVotes = Object.values(summary.nationalVotesByCandidate).reduce(
          (s, v) => s + v,
          0
        );
        if (totalVotes <= 0) continue;
        partiesWithProjection.add(partyId);
        const totalDelegates = Object.values(summary.delegatesByCandidate).reduce(
          (s, v) => s + v,
          0
        );
        for (const id of candidateIds) {
          const standing = presidentialPrimaryStanding(
            summary.delegatesByCandidate[id] ?? 0,
            (summary.nationalVoteSharePct[id] ?? 0) / 100
          );
          const sharePct =
            totalDelegates > 0
              ? (summary.nationalDelegateSharePct[id] ?? 0)
              : (summary.nationalVoteSharePct[id] ?? 0);
          standingByCandidate.set(id, { standing, sharePct });
        }
      }
      projections.set(id, { byParty, standingByCandidate, partiesWithProjection });
    }
    return projections;
  };
}
