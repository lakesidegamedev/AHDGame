/**
 * Primaries count party ballots and select candidates for the general election.
 * resolvePrimariesIfNeeded retains all registered Russian national list nominees;
 * constituency contests keep their normal party nomination limit.
 */
import { nativeAssemblyPrimaryAdvanceLimit } from "@/lib/elections/resolution/assemblyPrimaryProgression";
import { isUnlimitedPartyCandidatesElection } from "@/lib/elections/rules/generalOnly";
import { isBrazilIndirectPresidentialElection } from "@/lib/countries/br/rules/presidential";
import {
  bindBallotElectorate,
  nationwideBallotCountries,
} from "@/lib/elections/engine/ballotElectoratePreload";

import { usesLegacyPresidentialCampaign } from "@/lib/countries/ru/rules/presidentialCampaign";
import { preloadIncumbentSeatShares } from "@/lib/elections/engine/incumbentSeatShare";
import { preloadLegislativeIncumbencies } from "@/lib/elections/engine/singleSeatIncumbency";
import { applyStandingAds } from "@/lib/campaignTargeting/standingAds";
import {
  usesCampaignRules,
  usesCampaignAds,
  targetedAdBonuses,
  meanAdBonus,
  campaignPrimaryScore,
} from "@/lib/campaignTargeting/rules";
import { loadRegionalCampaignCells } from "@/lib/campaignTargeting/audience";
import { getDb } from "@/lib/mongodb";
import {
  finalizeUsPresidentialNominees,
  findUsPresidentialPairIds,
} from "@/lib/countries/us/usPresidentialNomination";
import { recoverUsNominationWindows } from "@/lib/countries/us/usNominationRecovery";
import { accumulateNGPresidentVoteTurn } from "@/lib/elections/resolution/ngPresidentAccumulation";
import { TALLY_WITH_SNAPSHOT_TURNS_ONLY } from "@/lib/elections/engine/tallyProjections";
import { COUNTRIES_WITH_BESPOKE_PRESIDENTIAL_ELECTIONS } from "@/lib/constants/countries";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type {
  Election,
  ElectionCandidate,
  ElectionVoteTally,
  PoliticalParty as PoliticalPartyType,
  PrimaryResults,
  PrimaryResultEntry,
  State,
  StatePartyOrg,
} from "@/lib/db/types";
import {
  fetchEnrichedCandidates,
  loadCandidateEnrichmentPreload,
} from "@/lib/elections/engine/candidateEnrichment";
import { initElectionVoteTally } from "@/lib/elections/engine/tallyInitialization";
import { accumulateVoteTurn, createVoteTurnMemo } from "@/lib/elections/engine/tallyManagement";
import {
  initPresidentVoteTally,
  accumulatePresidentVoteTurn,
} from "@/lib/elections/presidential/presidentialElectionEngine";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import {
  primarySharePctSoftmax,
  PRIMARY_SHARE_SOFTMAX_TEMPERATURE,
  buildPartyChairMaps,
  resolvePartyChairPrimaryRole,
  scorePrimaryCandidate,
} from "@/lib/primaryScore";
import { parseSeatId } from "@/lib/seats/seatId";
import {
  getAllStateApprovalsForElection,
  loadStateApprovalsForElection,
} from "@/lib/utils/getStateApprovalForElection";
import { formatElectionTypeLabel } from "@/lib/utils/electionLabels";
import {
  COUNTRY_CONFIGS,
  getPrimaryWinnersForElection,
  type CountryId,
} from "@/lib/constants/countries";
import { writeVoteTallies } from "@/lib/elections/resolution/writeVoteTallies";
import { ballotSharesWithinParty, scoreByPrimaryVotes } from "@/lib/turn/primaryBallots";
import { processPrimaryStaggerWaves } from "./primaryStaggerPhase";
import { autoAssignTentativeRunningMates } from "./primaryRunningMates";
import {
  primaryClosedFilter,
  generalPhaseFilter,
  electionOpenFilter,
} from "@/lib/elections/electionDeadlineFilters";
import { voidDebateSessionsForElection } from "@/lib/debate/debateSessionLifecycle";
import { resolvePartyFamily, getPrimaryWaveSchedule } from "@/lib/constants/primaryCalendar";
import { presidentialRulesetFor } from "@/lib/elections/presidentialRuleset";
import {
  resolveNominationForParty,
  type NominationResolutionResult,
} from "@/lib/elections/resolution/conventionResolution";
import { logger } from "../observability/logger";
import { buildNationwideElectoratePreload } from "@/lib/elections/engine/nationwideElectorate";
import { resolveGoverningPartyIds } from "@/lib/government/governingPartyIds";
import { resolvePresidentApproval } from "@/lib/elections/engine/presidentialCoattail";
import {
  isMidtermOppositionBoostEligible,
  resolveEffectiveGoverningPartyIds,
} from "@/lib/elections/engine/midtermOppositionBoost";
import { finaliseManifestosAtElectionCall } from "@/lib/countries/uk/manifesto/manifestoLifecycle";
import {
  loadNationalManifestoLeads,
  manifestoCampaignId,
} from "@/lib/elections/manifestos/campaignId";
import {
  usesNationalManifesto,
  usesPublicCampaignManifestos,
} from "@/lib/elections/manifestos/campaigns";
import { nppAutonomyAtLeast } from "@/lib/nppAutonomy/featureFlag";
import { NPP_ENGINE_6_LEVEL } from "@/lib/nppAutonomy/engineVersion";
import { getStandingPlatformsForCountry } from "@/lib/countries/uk/conference/conferenceCommands";
import { hydrateVoteTurnMemo } from "@/lib/turn/voteAccumulationPreload";
import { capturePrimaryOutcome } from "@/lib/analytics/electionAnalytics";
import { loadEnrichmentCountryConfigsByElection } from "./electionEnrichmentPreload";
import { forEachWithConcurrency } from "@/lib/utils/forEachWithConcurrency";
import {
  loadDemographicsV2Preload,
  loadElectionDemographicsGameState,
} from "@/lib/elections/engine/demographicsV2Preload";

import { scopeFilter, type ElectionSweepScope } from "./electionSweepScope";
import { hasBankedGeneralTurn } from "@/lib/elections/rules/turnSlice";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { getElectionsCollection } from "@/lib/db/collections/elections";
import { getStatesCollection } from "@/lib/db/collections/states";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionsCollection } from "@/lib/db/repositories/elections";
import type { Document } from "mongodb";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { stateDemographicTurnoutCollection } from "@/lib/db/repositories/stateDemographicTurnout";
import { demographicDefaultsCollection } from "@/lib/db/repositories/demographicDefaults";
import { stateRegistrationPoolCollection } from "@/lib/db/repositories/stateRegistrationPool";

export type { ElectionSweepScope } from "./electionSweepScope";
export { recordPrimarySnapshots } from "./primarySnapshots";

const VOTE_ACCUMULATION_CONCURRENCY = 16;

/**
 * For elections whose primaryEndTime just passed, eliminate losers per party.
 * Sends win/loss notifications and initialises the general vote tally.
 */
export async function resolvePrimariesIfNeeded(
  now: Date,
  currentTurn: number,
  scope?: ElectionSweepScope
): Promise<void> {
  const db = await getDb();

  // Past-primary but not-yet-ended — turn-first (drift-immune, freezes on
  // pause) with a Date fallback for un-backfilled docs.
  const pastPrimary = await (
    await getElectionsCollection(db)
  )
    .find({
      ...scopeFilter(scope),
      status: { $in: ["active", "upcoming"] },
      $and: [
        primaryClosedFilter(currentTurn, now),
        { $or: [electionOpenFilter(currentTurn, now), { usDualNominationPending: true }] },
      ],
    })
    .toArray();

  if (pastPrimary.length === 0) return;
  const pendingIds = pastPrimary
    .filter((election) => election.usDualNominationPending === true)
    .map((election) => election._id);
  if (pendingIds.length) await recoverUsNominationWindows(db, now, currentTurn, pendingIds);

  const electionIds = pastPrimary.map((e) => e._id as ObjectId);
  const hasPresident = pastPrimary.some((e) => usesLegacyPresidentialCampaign(e));

  // Region IDs needed for state-level primary alignment (skip presidential — national race).
  const regionLookups = pastPrimary
    .filter((e) => !usesLegacyPresidentialCampaign(e))
    .map((e) => ({
      regionId: e.seatId ? parseSeatId(e.seatId).localRegionId : e.state,
      countryId: (e.countryId ?? "US") as CountryId,
    }))
    .filter((r): r is { regionId: string; countryId: CountryId } => Boolean(r.regionId));
  const uniqueRegionKeys = new Set(regionLookups.map((r) => `${r.countryId}:${r.regionId}`));

  // Tallies for every past-primary race (not just presidential): the gate below
  // keys on `primaryResults` so we never re-init a general-phase tally, and the
  // presidential path still reads primaryDelegates from the same map.
  const [parties, allCandidates, statePartyOrgs, pastPrimaryTallies, stateDocs, gameStateDoc] =
    await Promise.all([
      politicalPartiesCollection<PoliticalPartyType>(db).find({}).toArray(),
      electionCandidatesCollection(db)
        .find({ electionId: { $in: electionIds }, status: "active" })
        .toArray(),
      hasPresident
        ? statePartyOrgCollection(db).find({}).toArray()
        : Promise.resolve([] as StatePartyOrg[]),
      electionVoteTalliesCollection(db)
        .find({ electionId: { $in: electionIds } }, { projection: TALLY_WITH_SNAPSHOT_TURNS_ONLY })
        .toArray(),
      uniqueRegionKeys.size > 0
        ? (await getStatesCollection(db))
            .find({
              $or: [...uniqueRegionKeys].map((key) => {
                const [countryId, regionId] = key.split(":");
                return countryId === regionId
                  ? { countryId: countryId as CountryId }
                  : { _id: regionId, countryId: countryId as CountryId };
              }),
            })
            .toArray()
        : Promise.resolve([] as State[]),
      gameStateCollection<{ _id: string; preset?: string; regionMode?: string }>(db).findOne(
        { _id: "current" },
        { projection: { preset: 1, regionMode: 1 } }
      ),
    ]);
  const regionMode = gameStateDoc?.regionMode;
  const presPreset = hasPresident ? gameStateDoc?.preset : undefined;
  const tallyByElection = new Map(pastPrimaryTallies.map((t) => [t.electionId.toString(), t]));
  const pairedPresidentialIds = new Set(
    (await findUsPresidentialPairIds(db, pastPrimary)).map((id) => id.toString())
  );
  const presidentialTallyMap = tallyByElection;
  // Use composite keys to avoid cross-country sequential ID collisions
  const partyMap = new Map(parties.map((p) => [`${p.countryId ?? "US"}:${p.sequentialId}`, p]));
  const partyChairMaps = buildPartyChairMaps(parties, statePartyOrgs);
  const partyOrgByStateParty = new Map<string, number>();
  for (const po of statePartyOrgs) {
    partyOrgByStateParty.set(`${po.stateId}_${po.partyId}`, po.organization ?? 0);
  }
  // Composite key (countryId:stateId) keeps UK/DE region docs from colliding with US.
  const stateMap = new Map(stateDocs.map((s) => [`${s.countryId}:${s._id}`, s]));
  const candidatesByElection = new Map<string, ElectionCandidate[]>();
  for (const c of allCandidates) {
    const eid = c.electionId.toString();
    const list = candidatesByElection.get(eid) ?? [];
    list.push(c);
    candidatesByElection.set(eid, list);
  }

  let totalEliminated = 0;
  const finalizedPending: Array<{
    _id: ObjectId;
    primaryEndTurn: number | null;
    primaryEndTime: Date | null;
  }> = [];
  const queuePendingClear = (election: Election) =>
    finalizedPending.push({
      _id: election._id,
      primaryEndTurn: election.primaryEndTurn ?? null,
      primaryEndTime: election.primaryEndTime ?? null,
    });

  // Gate pre-pass: resolve each past-primary election exactly once.
  // Idempotency is keyed on tally.primaryResults (not "party count ≤ maxAdvancing"):
  // a multi-advance race (UK/JP/DE legislatures, one-party states) can seat
  // fewer candidates than the cap, so the old count gate skipped those races
  // entirely, left co-nominees on the general ballot with no primaryResults,
  // and the districted seat splitter fell back to general-vote shares (#1043).
  // Computing the gate up front lets the character fetch below be ONE batched
  // $in query across every resolving election instead of one per election.
  const resolvingElections: Array<{
    election: (typeof pastPrimary)[number];
    candidates: ElectionCandidate[];
    partyCounts: Map<string, number>;
    maxAdvancing: number;
  }> = [];
  const removeWithdrawnFromRosters = (ids: ObjectId[]) => {
    const withdrawn = new Set(ids.map((id) => id.toString()));
    if (!withdrawn.size) return;
    for (const roster of candidatesByElection.values()) {
      for (let i = roster.length - 1; i >= 0; i--) {
        if (withdrawn.has(roster[i]._id.toString())) roster.splice(i, 1);
      }
    }
    for (const { candidates: roster, partyCounts: counts } of resolvingElections) {
      counts.clear();
      for (const candidate of roster)
        counts.set(candidate.party, (counts.get(candidate.party) ?? 0) + 1);
    }
  };
  const nationalManifestoLeads = await loadNationalManifestoLeads(db, pastPrimary);
  const finalizedManifestoIds: ObjectId[] = [];
  for (const election of pastPrimary) {
    const eid = (election._id as ObjectId).toString();
    const candidates = candidatesByElection.get(eid) ?? [];
    const manifestoCountry = election.countryId ?? COUNTRY_CONFIGS.US.id;
    const manifestoId = manifestoCampaignId(manifestoCountry, election);
    const tally = tallyByElection.get(eid);
    if (
      manifestoId &&
      usesPublicCampaignManifestos(manifestoCountry) &&
      !election.manifestosFinalizedAt &&
      !tally?.primaryResults &&
      (!usesNationalManifesto(manifestoCountry) ||
        nationalManifestoLeads.get(String(manifestoId)) === eid)
    ) {
      const eligibleParties = parties.filter(
        (party) => (party.countryId ?? COUNTRY_CONFIGS.US.id) === manifestoCountry
      );
      const allowNppManifestos =
        eligibleParties.some((party) => !party.chairId) &&
        (await nppAutonomyAtLeast(db, manifestoCountry, NPP_ENGINE_6_LEVEL));
      const manifestoParties = eligibleParties
        .filter((party) => party.chairId || allowNppManifestos)
        .map((party) => ({
          party: String(party.sequentialId),
          isNpp: !party.chairId,
          economic: party.economicPosition ?? 0,
          social: party.socialPosition ?? 0,
        }));
      await finaliseManifestosAtElectionCall(db, {
        countryId: manifestoCountry,
        electionId: manifestoId,
        parties: manifestoParties,
        now,
      });
      finalizedManifestoIds.push(election._id);
    }
    if (candidates.length === 0) {
      const boundary =
        typeof election.primaryEndTurn === "number"
          ? `turn:${election.primaryEndTurn}`
          : `time:${new Date(election.primaryEndTime ?? 0).toISOString()}`;
      if (
        (election.countryId ?? COUNTRY_CONFIGS.US.id) === COUNTRY_CONFIGS.US.id &&
        election.electionType === "president" &&
        election.usPrimaryNomination?.boundary === boundary &&
        !tallyByElection.get(eid)?.primaryResults
      ) {
        await initPresidentVoteTally(election._id, [], { byParty: {}, recordedAt: now });
        if (election.usDualNominationPending) queuePendingClear(election);
      }
      continue;
    }
    const partyCounts = new Map<string, number>();
    for (const c of candidates) partyCounts.set(c.party, (partyCounts.get(c.party) ?? 0) + 1);
    const maxAdvancing = isUnlimitedPartyCandidatesElection(election, regionMode)
      ? Number.POSITIVE_INFINITY
      : (nativeAssemblyPrimaryAdvanceLimit(election, candidates.length) ??
        getPrimaryWinnersForElection(
          (election.countryId ?? "US") as CountryId,
          election.electionType
        ));
    // Already stamped — never re-init (would wipe general-phase vote accumulation).
    if (tally?.primaryResults) continue;
    const needsElimination = [...partyCounts.values()].some((v) => v > maxAdvancing);
    // Mid-general legacy tallies that skipped the one-shot stamp: do not wipe
    // accumulating votes. Districted resolution falls back to vote-share nominees.
    // A tally that only holds primary ballots (recordPrimarySnapshots upserts
    // one during the primary) has no general votes to lose, so it is stamped
    // like a race with no tally at all — otherwise every race whose parties
    // already sat within the cap (UK/JP/DE multi-advance, one-party states)
    // went through the general without a primaryResults record.
    const hasGeneralVotes =
      tally !== undefined &&
      (Object.values(tally.totalVotes ?? {}).some((v) => v > 0) ||
        (tally.turnSnapshots?.length ?? 0) > 0);
    if (!needsElimination && hasGeneralVotes) {
      if (
        (election.countryId ?? COUNTRY_CONFIGS.US.id) === COUNTRY_CONFIGS.US.id &&
        election.electionType === "president" &&
        pairedPresidentialIds.has(election._id.toString())
      ) {
        const nominees = candidates.filter(
          (candidate) =>
            !candidate.isNPP && candidate.candidacyException === "us_presidential_primary"
        );
        if (nominees.some((candidate) => !candidate.presidentialNomineeAt)) {
          const boundary =
            typeof election.primaryEndTurn === "number"
              ? `turn:${election.primaryEndTurn}`
              : `time:${new Date(election.primaryEndTime ?? 0).toISOString()}`;
          try {
            removeWithdrawnFromRosters(
              await finalizeUsPresidentialNominees(
                db,
                election._id,
                nominees.map((candidate) => candidate._id),
                candidates.map((candidate) => candidate._id.toString()),
                boundary,
                {},
                now,
                currentTurn
              )
            );
            if (election.usDualNominationPending) queuePendingClear(election);
          } catch (error) {
            logger.error("Turn", "Could not finalize presidential nominees", error, {
              electionId: election._id.toString(),
            });
          }
        } else if (
          election.usDualNominationPending &&
          election.usPrimaryNomination &&
          candidates.every(
            (candidate) =>
              election.usPrimaryNomination!.winnerIds.includes(candidate._id.toString()) &&
              (candidate.isNPP || candidate.presidentialNomineeAt)
          )
        ) {
          queuePendingClear(election);
        }
      }
      continue;
    }
    resolvingElections.push({ election, candidates, partyCounts, maxAdvancing });
  }

  if (finalizedManifestoIds.length > 0) {
    await (
      await getElectionsCollection(db)
    ).updateMany({ _id: { $in: finalizedManifestoIds } }, { $set: { manifestosFinalizedAt: now } });
  }

  const allResolvingCandidates = resolvingElections.flatMap((r) => r.candidates);
  const [enrichmentPreload, enrichmentCountryConfigByElection] = await Promise.all([
    loadCandidateEnrichmentPreload(
      db,
      allResolvingCandidates,
      resolvingElections.map(({ election }) => election._id as ObjectId),
      hasPresident ? statePartyOrgs : undefined
    ),
    loadEnrichmentCountryConfigsByElection(
      db,
      resolvingElections.map(({ election }) => election)
    ),
  ]);
  const charMap = enrichmentPreload.charactersById;
  applyStandingAds(allResolvingCandidates, charMap);

  const advertisedRegions = new Set(
    resolvingElections
      .filter(
        ({ election, candidates }) =>
          usesCampaignAds(election, candidates) &&
          !usesLegacyPresidentialCampaign(election) &&
          candidates.some((candidate) => candidate.targetedAds?.length)
      )
      .map(({ election }) => `${election.countryId}:${election.state}`)
  );
  const campaignCellsByRegion = advertisedRegions.size
    ? await loadRegionalCampaignCells(
        db,
        stateDocs.filter(
          (state) =>
            advertisedRegions.has(`${state.countryId}:${state._id}`) ||
            advertisedRegions.has(`${state.countryId}:${state.countryId}`)
        ),
        new Set(
          resolvingElections
            .filter(({ election }) => !usesCampaignRules(election))
            .map(({ election }) => `${election.countryId}:${election.state}`)
        )
      )
    : new Map<string, import("@/lib/campaignTargeting/rules").CampaignCell[]>();

  for (const { election, candidates, partyCounts, maxAdvancing } of resolvingElections) {
    try {
      if (candidates.length === 0) continue;
      const electionId = election._id as ObjectId;

      const enriched = await fetchEnrichedCandidates(candidates, {
        countryId: (election.countryId ?? "US") as CountryId,
        parties: parties.filter(
          (party) => (party.countryId ?? "US") === (election.countryId ?? "US")
        ),
        preload: enrichmentPreload,
        countryConfig: enrichmentCountryConfigByElection.get(electionId.toString()),
        db,
      });

      const manifestoCountry = election.countryId;
      const manifestoId = manifestoCampaignId(manifestoCountry, election);
      if (manifestoCountry === COUNTRY_CONFIGS.UK.id && manifestoId) {
        const manifestoParties = [...partyCounts.keys()].map((partyId) => {
          const party = partyMap.get(`${manifestoCountry}:${partyId}`);
          return {
            party: partyId,
            isNpp: !party?.chairId,
            economic: party?.economicPosition ?? 0,
            social: party?.socialPosition ?? 0,
          };
        });
        await finaliseManifestosAtElectionCall(db, {
          countryId: manifestoCountry,
          electionId: manifestoId,
          parties: manifestoParties,
          now,
          standingPlatformByParty: await getStandingPlatformsForCountry(db, manifestoCountry),
        });
      }

      const loserIds: string[] = [];
      const primaryResultsByParty: Record<string, PrimaryResultEntry[]> = {};

      // President-only: nomination resolution (convention/delegate-majority) per
      // party, recorded onto the general tally after it re-inits below. Populated
      // only on convention-enabled rulesets (v3+); v1/v2 keep the plurality pick.
      const nominationResolutionByParty: Record<string, NominationResolutionResult> = {};
      const nominationBoundary =
        typeof election.primaryEndTurn === "number"
          ? `turn:${election.primaryEndTurn}`
          : `time:${new Date(election.primaryEndTime ?? 0).toISOString()}`;
      const pinnedNomination =
        (election.countryId ?? COUNTRY_CONFIGS.US.id) === COUNTRY_CONFIGS.US.id &&
        election.electionType === "president" &&
        election.usPrimaryNomination?.boundary === nominationBoundary
          ? election.usPrimaryNomination
          : null;

      // Resolve state lean for state-level alignment (skip president — national).
      let raceStateEconLean: number | null | undefined;
      let raceStateSocialLean: number | null | undefined;
      if (!usesLegacyPresidentialCampaign(election) && election.seatId) {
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

      for (const [partyId, count] of partyCounts) {
        const partyCandidates = candidates.filter((c) => c.party === partyId);
        const party = partyMap.get(`${election.countryId ?? "US"}:${partyId}`);
        const partyEP = party?.economicPosition ?? 0;
        const partySP = party?.socialPosition ?? 0;
        const hasPlayerInParty = partyCandidates.some((c) => !c.isNPP);

        /*
         * Presidential primary resolution reads the delegate tally produced by the
         * stagger-phase accumulator (final 6 turns of the primary). Non-presidential
         * primaries continue to use calcPrimaryScore — their path is unchanged.
         * The presidential path falls back to score-based ranking only if no delegate
         * data is present (e.g. admin-forced resolution skipping the stagger window).
         */
        const presidentialTally = usesLegacyPresidentialCampaign(election)
          ? presidentialTallyMap.get(electionId.toString())
          : null;
        const partyDelegates = presidentialTally?.primaryDelegates?.[partyId];
        const usePresidentialDelegatePath =
          usesLegacyPresidentialCampaign(election) &&
          partyDelegates &&
          Object.values(partyDelegates).some((v) => v > 0);

        let scored: { candidateId: string; characterName: string; score: number }[];

        // Stagger may record per-state votes before any delegates cross zero.
        // Rank by national sum of real votes so the winner matches the vote
        // engine, not the ideology score.
        const partyStateVotes = usesLegacyPresidentialCampaign(election)
          ? presidentialTally?.primaryStateVotes?.[partyId]
          : undefined;
        const partyNationalVotes: Record<string, number> = {};
        if (partyStateVotes) {
          for (const byCandidate of Object.values(partyStateVotes)) {
            for (const [cid, v] of Object.entries(byCandidate)) {
              partyNationalVotes[cid] = (partyNationalVotes[cid] ?? 0) + v;
            }
          }
        }
        const usePresidentialVoteFallback =
          !usePresidentialDelegatePath &&
          usesLegacyPresidentialCampaign(election) &&
          Object.values(partyNationalVotes).some((v) => v > 0);

        // Down-ballot: cumulative primary ballots accrued turn by turn, when the
        // race has any. Null keeps the legacy score path.
        const downBallotBallots = !usesLegacyPresidentialCampaign(election)
          ? scoreByPrimaryVotes(
              partyCandidates.map((c) => c._id.toString()),
              tallyByElection.get(electionId.toString())?.primaryVotes
            )
          : null;

        if (usePresidentialDelegatePath && partyDelegates) {
          scored = partyCandidates
            .map((c) => ({
              candidateId: c._id.toString(),
              characterName: c.characterName,
              score: partyDelegates[c._id.toString()] ?? 0,
            }))
            .sort((a, b) => b.score - a.score);

          // Convention nomination (v3+ structural): only on a convention-enabled
          // ruleset AND once every stagger wave has run, so partial delegate data
          // can't trigger a premature convention. When gated off (v1/v2, or an
          // admin-forced early resolution) this whole block is skipped and the
          // plurality pick above stands byte-for-byte. When it fires, the winner is
          // reordered to the front so the downstream primaryResults/elimination
          // machinery seats them exactly as it seats a plurality winner.
          const ruleset = presidentialRulesetFor(election);
          const waveCount = getPrimaryWaveSchedule(ruleset).waves.length;
          const wavesRun =
            presidentialTally?.primaryStaggerWavesRun ??
            presidentialTally?.primaryWaveHistory?.length ??
            0;
          if (ruleset.conventionEnabled && wavesRun >= waveCount) {
            const family = resolvePartyFamily(partyId, {
              primaryCalendar: party?.primaryCalendar ?? null,
              economicPosition: party?.economicPosition ?? 0,
            });
            const resolution = resolveNominationForParty({
              partyCandidates: partyCandidates.map((c) => ({ candidateId: c._id.toString() })),
              partyDelegates,
              family,
              preset: presPreset,
              enriched: enriched
                .filter((ec) => partyCandidates.some((c) => c._id.toString() === ec.candidateId))
                .map((ec) => ({
                  candidateId: ec.candidateId,
                  charEP: ec.charEP,
                  charSP: ec.charSP,
                  party: ec.party,
                })),
              nationalVotes: partyNationalVotes,
              ruleset,
              now,
            });
            if (resolution) {
              nominationResolutionByParty[partyId] = resolution;
              const winnerId = resolution.winnerCandidateId;
              scored = [
                ...scored.filter((s) => s.candidateId === winnerId),
                ...scored.filter((s) => s.candidateId !== winnerId),
              ];
            }
          }
        } else if (usePresidentialVoteFallback) {
          scored = partyCandidates
            .map((c) => ({
              candidateId: c._id.toString(),
              characterName: c.characterName,
              score: partyNationalVotes[c._id.toString()] ?? 0,
            }))
            .sort((a, b) => b.score - a.score);
        } else if (downBallotBallots) {
          // Non-presidential race whose primary accrued real ballots (see
          // recordPrimarySnapshots): the nominee is whoever the cumulative count
          // says, exactly as the presidential vote fallback ranks by real
          // per-state votes. Parties with no accrued ballots (missing
          // registration data, legacy races mid-flight) fall through to the
          // score ranking below unchanged.
          scored = partyCandidates
            .map((c) => ({
              candidateId: c._id.toString(),
              characterName: c.characterName,
              score: downBallotBallots[c._id.toString()] ?? 0,
            }))
            .sort((a, b) => b.score - a.score);
        } else {
          scored = partyCandidates
            .map((c) => {
              const ec = enriched.find((e) => e.candidateId === c._id.toString());
              if (!ec)
                return { candidateId: c._id.toString(), characterName: c.characterName, score: 0 };
              let score = scorePrimaryCandidate({
                isPresidential: usesLegacyPresidentialCampaign(election),
                isNPP: Boolean(c.isNPP),
                hasPlayerInParty,
                candidateEcon: ec.charEP,
                candidateSocial: ec.charSP,
                partyEcon: partyEP,
                partySocial: partySP,
                favorability: ec.favorability,
                politicalInfluence: ec.politicalInfluence,
                nationalInfluence: charMap.get(c.characterId.toString())?.nationalInfluence,
                partyInfluence: charMap.get(c.characterId.toString())?.partyInfluence,
                partyChairRole: c.isNPP
                  ? null
                  : resolvePartyChairPrimaryRole(c.characterId.toString(), partyChairMaps),
                infamy: ec.infamy,
                stateEconLean: raceStateEconLean,
                stateSocialLean: raceStateSocialLean,
                support: c.support,
              });
              const campaignCells = campaignCellsByRegion.get(
                `${election.countryId}:${election.state}${usesCampaignRules(election) ? "" : ":0"}`
              );
              if (campaignCells && c.targetedAds?.length) {
                const bonus = meanAdBonus(
                  campaignCells,
                  targetedAdBonuses(
                    campaignCells,
                    { economicLean: ec.charEP, socialLean: ec.charSP },
                    c.targetedAds,
                    election.state,
                    currentTurn
                  )
                );
                score = campaignPrimaryScore(score, bonus, PRIMARY_SHARE_SOFTMAX_TEMPERATURE);
              }
              return { candidateId: c._id.toString(), characterName: c.characterName, score };
            })
            .sort((a, b) => b.score - a.score);
        }

        let advancing = maxAdvancing;
        if (pinnedNomination) {
          const pinned = new Set(pinnedNomination.winnerIds);
          const partyWinners = scored.filter((candidate) => pinned.has(candidate.candidateId));
          advancing = partyWinners.length;
          scored.sort(
            (a, b) => Number(pinned.has(b.candidateId)) - Number(pinned.has(a.candidateId))
          );
        }

        // Advancers per party via getPrimaryWinnersForElection: keyed by
        // government type (presidential 1, parliamentary 3, onePartyState 7
        // e.g. CN/RU/DD), except single-winner executives which always advance 1.
        // Ballot-ranked parties record PROPORTIONAL shares — the softmax exists
        // to decompress clustered scores and would collapse real vote counts to
        // 100/0. Score-ranked parties keep the softmax display shares.
        const ballotResultShares = downBallotBallots
          ? ballotSharesWithinParty(
              scored.map((x) => x.candidateId),
              downBallotBallots
            )
          : null;
        const shares = ballotResultShares
          ? scored.map((x) => ballotResultShares.get(x.candidateId) ?? 0)
          : primarySharePctSoftmax(scored.map((x) => x.score));
        primaryResultsByParty[partyId] = scored.map((s, i) => ({
          candidateId: s.candidateId,
          characterName: s.characterName,
          party: partyId,
          primaryScore: Math.round(s.score * 10) / 10,
          sharePct: shares[i],
          won: i < advancing,
        }));

        if (count > advancing) {
          for (const s of scored.slice(advancing)) loserIds.push(s.candidateId);
        }
      }

      if (pinnedNomination) {
        for (const key of Object.keys(nominationResolutionByParty))
          delete nominationResolutionByParty[key];
        Object.assign(nominationResolutionByParty, pinnedNomination.resolutionByParty);
      }

      const primaryResults: PrimaryResults = {
        byParty: primaryResultsByParty,
        recordedAt: now,
      };

      if (
        (election.countryId ?? COUNTRY_CONFIGS.US.id) === COUNTRY_CONFIGS.US.id &&
        election.electionType === "president" &&
        pairedPresidentialIds.has(election._id.toString())
      ) {
        const eliminated = new Set(loserIds);
        const nominees = candidates.filter(
          (candidate) =>
            !candidate.isNPP &&
            candidate.candidacyException === "us_presidential_primary" &&
            !eliminated.has(candidate._id.toString())
        );
        if (nominees.length) {
          removeWithdrawnFromRosters(
            await finalizeUsPresidentialNominees(
              db,
              electionId,
              nominees.map((c) => c._id),
              pinnedNomination?.winnerIds ??
                Object.values(primaryResultsByParty)
                  .flat()
                  .filter((row) => row.won)
                  .map((row) => row.candidateId),
              nominationBoundary,
              nominationResolutionByParty,
              now,
              currentTurn
            )
          );
        }
      }

      if (loserIds.length > 0) {
        const loserObjectIds = loserIds.map((id) => new ObjectId(id));
        await electionCandidatesCollection<Document>(db).updateMany(
          { _id: { $in: loserObjectIds } },
          { $set: { status: "withdrawn", withdrawnAt: now } }
        );

        // A debate challenge tied to this primary is moot the instant its
        // candidate is eliminated — void any still-pending session rather than
        // letting it live on for up to its own 12h real-time deadline.
        await voidDebateSessionsForElection(db, electionId, now);

        // Archive campaign docs for eliminated candidates instead of deleting
        // them. A primary loser keeps their campaign (hidden from active surfaces)
        // so a re-entry can reactivate it and an accidental wipe can't strand an
        // active candidate without a campaign. Campaigns are only hard-deleted
        // when the election itself resolves (presidentResolution / generalResolution).
        const loserCandidateDocs = await electionCandidatesCollection(db)
          .find(
            { _id: { $in: loserObjectIds } },
            { projection: { characterId: 1, nppId: 1, isNPP: 1 } }
          )
          .toArray();
        const loserCharIds = loserCandidateDocs
          .filter((c) => !c.isNPP && c.characterId)
          .map((c) => c.characterId);
        const loserNppIds = loserCandidateDocs
          .filter((c) => c.isNPP && c.nppId)
          .map((c) => c.nppId!);
        const loserCandidateKeys = [...loserCharIds, ...loserNppIds];
        if (loserCandidateKeys.length > 0) {
          await campaignsCollection(db).updateMany(
            { electionId, candidateId: { $in: loserCandidateKeys }, status: { $ne: "archived" } },
            {
              $set: {
                status: "archived",
                archivedAt: now,
                archivedReason: "primary_loss",
                updatedAt: now,
              },
            }
          );
        }

        totalEliminated += loserIds.length;

        const typeLabel = formatElectionTypeLabel(election.electionType, election.countryId);

        const loserIdSet = new Set(loserIds);
        // Character docs were already fetched in the batched pre-loop query; the
        // per-election re-fetch this replaces was one more round-trip per race.
        const charMapNotify = charMap;
        const notificationInputs: NotificationInput[] = [];
        const achievementPromises: Promise<unknown>[] = [];
        const achievementModule = usesLegacyPresidentialCampaign(election)
          ? import("@/lib/achievements")
          : null;
        for (const c of candidates) {
          if (c.isNPP) continue;
          const char = charMapNotify.get(c.characterId.toString());
          if (!char) continue;
          const isLoser = loserIdSet.has(c._id.toString());
          // Candidates store the party's sequential id; the copy needs its name
          // ("the 12 primary" was the id leaking through).
          const partyName =
            partyMap.get(`${election.countryId ?? "US"}:${c.party}`)?.name ?? "party";
          const where = countryHasFeature("usTurn", election.state) ? "National" : election.state;
          const inWhere = countryHasFeature("usTurn", election.state)
            ? ""
            : ` in ${election.state}`;
          notificationInputs.push({
            userId: char.userId,
            type: isLoser ? "primary_loss" : "primary_win",
            title: isLoser
              ? `Primary lost: ${typeLabel} (${where})`
              : `Primary won: ${typeLabel} (${where})`,
            message: isLoser
              ? `You were eliminated in the ${partyName} primary for ${typeLabel}${inWhere}.`
              : `You won the ${partyName} primary for ${typeLabel}${inWhere} and advance to the general election.`,
            metadata: {
              electionId: electionId.toString(),
              state: election.state,
              electionType: election.electionType,
              party: c.party,
            },
          });
          if (!isLoser && achievementModule) {
            achievementPromises.push(
              achievementModule
                .then(({ awardAchievement }) =>
                  awardAchievement(char.userId, "presidential_nominee", c.characterId)
                )
                .catch((error) =>
                  logger.error("Turn", "Presidential nominee achievement check failed", error, {
                    electionId: String(election._id),
                    characterId: String(c.characterId),
                  })
                )
            );
          }
        }
        await Promise.all([createNotifications(notificationInputs), ...achievementPromises]);
      }

      // Clear primary-phase campaigning state for every candidate in this election —
      // the primary is over, so the badge and ticks should reset before general-phase
      // travel takes over. Only affects presidential (state primaries don't set these).
      if (usesLegacyPresidentialCampaign(election)) {
        await electionCandidatesCollection(db).updateMany(
          { electionId },
          {
            $set: {
              primaryCampaignState: null,
              primaryCampaignTicks: 0,
              primarySurgeUsed: false,
            },
          }
        );

        // Clear primarySurge bumps on every state party org for this country —
        // the surge bonus exists only for the duration of the primary cycle.
        await statePartyOrgCollection(db).updateMany(
          { countryId: election.countryId, primarySurge: { $gt: 0 } },
          { $unset: { primarySurge: "" }, $set: { updatedAt: now } }
        );
      }

      // Always reinitialise the tally so any stale vote snapshots from a previous
      // general-phase window (e.g. after an admin timer reset puts the election back
      // into primary) are wiped clean. The gate above ensures this only runs once
      // per primary close (tally.primaryResults absent); subsequent turns skip.
      if (
        countryHasFeature("ruTurn", election.countryId) &&
        election.electionType === "president" &&
        election.russianPresidentialRound
      ) {
        const { prepareRussianPresidentialTickets } =
          await import("@/lib/countries/ru/presidentialTickets");
        await prepareRussianPresidentialTickets({ db, election, now });
      }
      const generalCandidates = await electionCandidatesCollection(db)
        .find({ electionId, status: "active" })
        .toArray();
      if (usesLegacyPresidentialCampaign(election)) {
        // Auto-pick a tentative running mate for any player nominee who hasn't
        // chosen one yet. Nominees can override via the running-mate UI at any
        // time during the general phase — this is a fallback so a player who wins
        // the primary on the final turn isn't VP-less when votes start accumulating.
        await autoAssignTentativeRunningMates(
          db,
          generalCandidates,
          election.countryId as CountryId
        );
        await initPresidentVoteTally(electionId, generalCandidates, primaryResults);
        if (election.usDualNominationPending) {
          queuePendingClear(election);
        }
        // Persist the nomination resolution AFTER the general re-init (which
        // replaces the whole tally doc), so the audit record survives. Additive
        // and president-only; never written for v1/v2 (map stays empty).
        if (Object.keys(nominationResolutionByParty).length > 0) {
          await electionVoteTalliesCollection(db).updateOne(
            { electionId },
            {
              $set: {
                nominationResolution: { byParty: nominationResolutionByParty },
                updatedAt: now,
              },
            }
          );
        }
      } else {
        await initElectionVoteTally(
          electionId,
          generalCandidates,
          election.state as string,
          primaryResults
        );
      }

      await capturePrimaryOutcome(db, election, candidates, primaryResultsByParty, currentTurn);
    } catch (error) {
      logger.error("Turn", "Primary resolution failed", error, {
        electionId: String(election._id),
      });
    }
  }

  if (finalizedPending.length) {
    await electionsCollection<Document>(db).updateMany(
      { $or: finalizedPending, usDualNominationPending: true },
      { $unset: { usDualNominationPending: "" } }
    );
  }
  if (totalEliminated > 0) {
    logger.info("Turn", "Primaries resolved", { totalEliminated });
  }
}

/**
 * For every general-phase election (past primaryEndTime), accumulate one turn
 * of votes into the ElectionVoteTally.  Auto-creates missing tally documents.
 *
 * Also runs the presidential-primary stagger phase: during the final 6 turns
 * of each presidential primary, one wave of states accumulates real votes +
 * awards delegates per the calendar in `primaryCalendar.ts`.
 */
export async function accumulateGeneralElectionVotes(
  now: Date,
  turn: number,
  scope?: ElectionSweepScope,
  options?: { slice?: "early"; db?: Db }
): Promise<void> {
  const db = options?.db ?? (await getDb());
  // Half-hour results tick (electionHalfTick.ts): early halves of races
  // already counting general turns only; primary stagger waves and new
  // tallies stay on the turn.
  const early = options?.slice === "early";

  const staggerWork = early
    ? Promise.resolve()
    : processPrimaryStaggerWaves(db, now, turn, scope?.electionIds).catch((err) => {
        logger.error("Turn", "Primary stagger failed", err);
      });
  const generalElections = await (
    await getElectionsCollection(db)
  )
    .find({
      ...scopeFilter(scope),
      status: "active",
      // General phase = primary closed OR no primary at all (turn-first).
      ...generalPhaseFilter(turn, now),
    })
    .toArray();
  await staggerWork;

  if (generalElections.length === 0) return;
  const stateElections = generalElections.filter((e) => !usesLegacyPresidentialCampaign(e));
  const loadBallotInputs = async (): Promise<
    readonly [
      Map<string, number> | undefined,
      import("@/lib/elections/engine/types").AccumulateVoteTurnPreload | undefined,
    ]
  > => {
    if (stateElections.length === 0) return [undefined, undefined] as const;
    const uniqueStateIds = [...new Set(stateElections.map((e) => e.state as string))];
    const uniqueCountries = [
      ...new Set(stateElections.map((e) => (e.countryId ?? "US") as CountryId)),
    ];
    const nationwideCountries = nationwideBallotCountries(stateElections);
    const regionalScope =
      nationwideCountries.length > 0
        ? {
            $or: [{ _id: { $in: uniqueStateIds } }, { countryId: { $in: nationwideCountries } }],
          }
        : { _id: { $in: uniqueStateIds } };
    return Promise.all([
      options?.db
        ? loadStateApprovalsForElection(db, { countryIds: uniqueCountries })
        : getAllStateApprovalsForElection({ countryIds: uniqueCountries }),
      (async () => {
        const [
          states,
          demographics,
          statePartyOrgs,
          turnoutDocs,
          registrationPools,
          gsPreset,
          demoDefaults,
        ] = await Promise.all([
          (await getStatesCollection(db))
            .find(regionalScope, {
              projection: {
                _id: 1,
                countryId: 1,
                regionType: 1,
                name: 1,
                population: 1,
                votingEligiblePopulation: 1,
                workingAgePopulation: 1,
                militaryServicePopulation: 1,
                gdp: 1,
                capitalStock: 1,
                houseDistricts: 1,
                stateSenateSeats: 1,
                region: 1,
                votingSystem: 1,
                cachedEconomicLean: 1,
                cachedSocialLean: 1,
                admittedYear: 1,
                parentRegionId: 1,
              },
            })
            .toArray(),
          stateDemographicsCollection(db)
            .find(regionalScope, {
              projection: {
                _id: 1,
                countryId: 1,
                categoryWeights: 1,
                cachedEconomicLean: 1,
                cachedSocialLean: 1,
                lastUpdated: 1,
                layer1PositionOverrides: 1,
                layer1TurnoutOverrides: 1,
              },
            })
            .toArray(),
          statePartyOrgCollection(db)
            .find(
              nationwideCountries.length > 0
                ? {
                    $or: [
                      { stateId: { $in: uniqueStateIds } },
                      { countryId: { $in: nationwideCountries } },
                    ],
                  }
                : { stateId: { $in: uniqueStateIds } },
              {
                projection: {
                  _id: 1,
                  countryId: 1,
                  stateId: 1,
                  partyId: 1,
                  organization: 1,
                  registration: 1,
                  registrationShare: 1,
                  primarySurge: 1,
                  treasury: 1,
                  stateTaxRate: 1,
                  politicalStrength: 1,
                  hasPresence: 1,
                  createdAt: 1,
                  updatedAt: 1,
                },
              }
            )
            .toArray(),
          stateDemographicTurnoutCollection(db)
            .find(regionalScope, {
              projection: {
                _id: 1,
                countryId: 1,
                modifiers: 1,
                campaignModifiers: 1,
                campaignContactModifiers: 1,
                lastDecayApplied: 1,
                lastUpdated: 1,
              },
            })
            .toArray(),
          stateRegistrationPoolCollection(db)
            .find(
              nationwideCountries.length > 0
                ? {
                    $or: [
                      { stateId: { $in: uniqueStateIds } },
                      { countryId: { $in: nationwideCountries } },
                    ],
                  }
                : { stateId: { $in: uniqueStateIds } },
              {
                projection: {
                  _id: 1,
                  countryId: 1,
                  stateId: 1,
                  unregistered: 1,
                },
              }
            )
            .toArray(),
          loadElectionDemographicsGameState(db),
          // Seeded snapshots for the granular substrate's legislation
          // lean-drift fold (only consumed when the flag is on).
          demographicDefaultsCollection(db)
            .find(regionalScope, {
              projection: {
                _id: 1,
                countryId: 1,
                categoryWeights: 1,
                cachedEconomicLean: 1,
                cachedSocialLean: 1,
                lastUpdated: 1,
                layer1PositionOverrides: 1,
                layer1TurnoutOverrides: 1,
              },
            })
            .toArray(),
        ]);
        const cycleCtx = {
          preset: gsPreset?.preset ?? DEFAULT_SEED_PRESET,
          startingYear: gsPreset?.startingYear ?? 2019,
        };
        const midtermCountries = [
          ...new Set(
            stateElections
              .filter((election) => isMidtermOppositionBoostEligible(election, cycleCtx))
              .map((election) => (election.countryId ?? "US") as CountryId)
          ),
        ];
        const governingPartyEntries = await Promise.all(
          midtermCountries.map(async (countryId) => {
            const [pres, ids] = await Promise.all([
              resolvePresidentApproval(db, countryId),
              resolveGoverningPartyIds(db, countryId),
            ]);
            return [
              countryId,
              resolveEffectiveGoverningPartyIds({
                governingPartyIds: ids,
                presidentPartyId: pres?.partyId,
              }),
            ] as const;
          })
        );
        const { regionDemographicsByState, demographicsV2Countries, votingAgeByCountry } =
          await loadDemographicsV2Preload({
            db,
            countries: uniqueCountries,
            regionFilter: regionalScope,
            states,
            nationwideCountries,
            gameState: gsPreset,
          });
        const stateMap = new Map(states.map((s) => [s._id as string, s]));
        const demographicsMap = new Map(demographics.map((d) => [d._id as string, d]));
        const turnoutByState = new Map(turnoutDocs.map((t) => [t._id as string, t]));
        const registrationPoolByState = new Map(
          registrationPools.map((pool) => [pool.stateId, pool])
        );
        const statePartyOrgsByState = new Map<string, typeof statePartyOrgs>();
        for (const po of statePartyOrgs) {
          const list = statePartyOrgsByState.get(po.stateId) ?? [];
          list.push(po);
          statePartyOrgsByState.set(po.stateId, list);
        }
        for (const countryId of nationwideCountries) {
          const national = buildNationwideElectoratePreload(
            countryId,
            states,
            demographics,
            turnoutDocs,
            statePartyOrgs
          );
          if (!national) continue;
          stateMap.set(countryId, national.state);
          demographicsMap.set(countryId, national.demographics);
          turnoutByState.set(countryId, national.turnout);
          statePartyOrgsByState.set(countryId, national.partyOrgs);
        }
        return {
          preset: gsPreset?.preset,
          currentYear: gsPreset?.currentYear,
          startingYear: gsPreset?.startingYear,
          partyRenewalEnabled: gsPreset?.nppPartyRenewalEnabled === true,
          stateMap,
          demographicsMap,
          statePartyOrgsByState,
          turnoutByState,
          registrationPoolByState,
          demographicDefaultsByState: new Map(demoDefaults.map((d) => [d._id as string, d])),
          regionDemographicsByState,
          demographicsV2Countries,
          votingAgeByCountry,
          governingPartyIdsByCountry: new Map(governingPartyEntries),
          turnMemo: createVoteTurnMemo(),
        };
      })(),
    ]);
  };

  const electionIds = generalElections.map((e) => e._id);
  const [existingTallies, allActiveCandidates, [approvalMap, preload]] = await Promise.all([
    electionVoteTalliesCollection(db)
      .find({ electionId: { $in: electionIds } }, { projection: TALLY_WITH_SNAPSHOT_TURNS_ONLY })
      .toArray(),
    electionCandidatesCollection(db)
      .find({ electionId: { $in: electionIds }, status: "active" })
      .toArray(),
    loadBallotInputs(),
  ]);
  const tallyByElection = new Map(existingTallies.map((t) => [t.electionId.toString(), t]));
  const candidatesByElection = new Map<string, ElectionCandidate[]>();
  for (const c of allActiveCandidates) {
    const eid = c.electionId.toString();
    const list = candidatesByElection.get(eid) ?? [];
    list.push(c);
    candidatesByElection.set(eid, list);
  }
  const legacyPairCandidates = generalElections.filter(
    (election) =>
      election.electionType === "president" &&
      !election.usDualNominationPending &&
      !election.usPrimaryNomination &&
      (candidatesByElection.get(election._id.toString()) ?? []).some(
        (candidate) => candidate.candidacyException === "us_presidential_primary"
      )
  );
  const legacyPairIds = new Set(
    (await findUsPresidentialPairIds(db, legacyPairCandidates)).map((id) => id.toString())
  );
  if (preload) {
    preload.db = db;
    const [
      ,
      incumbentSeatShareByElection,
      legislativeIncumbency,
      enrichmentCountryConfigByElection,
    ] = await Promise.all([
      preload.turnMemo
        ? hydrateVoteTurnMemo(
            db,
            preload.turnMemo,
            allActiveCandidates,
            electionIds,
            stateElections
          )
        : Promise.resolve(),
      preloadIncumbentSeatShares(
        generalElections.filter((e) => e.electionType !== "president"),
        db
      ),
      preloadLegislativeIncumbencies(stateElections, candidatesByElection, db),
      loadEnrichmentCountryConfigsByElection(db, stateElections),
    ]);
    preload.incumbentSeatShareByElection = incumbentSeatShareByElection;
    preload.legislativeIncumbentByElection = legislativeIncumbency.singleSeatByElection;
    preload.houseIncumbentTenuresByElection = legislativeIncumbency.houseTenuresByElection;
    preload.enrichmentCountryConfigByElection = enrichmentCountryConfigByElection;
  }

  const legacyPresidentialElections = generalElections.filter(usesLegacyPresidentialCampaign);
  const independentlyAccumulatedElections = generalElections.filter(
    (election) => !usesLegacyPresidentialCampaign(election)
  );

  // Every state-race tally update goes out in one bulk write after the sweep
  // (#2695). Unordered: one failing race does not block the others.
  const tallyWrites: AnyBulkWriteOperation<ElectionVoteTally>[] = [];
  const accumulateElection = async (election: Election): Promise<void> => {
    try {
      if (isBrazilIndirectPresidentialElection(election, preload?.preset)) return;
      const existing = tallyByElection.get(election._id.toString());
      const activeCandidates = candidatesByElection.get(election._id.toString()) ?? [];
      const pin = election.usPrimaryNomination;
      const legacyGeneralReady =
        !!pin &&
        activeCandidates.length > 0 &&
        !!existing &&
        (Object.values(existing.totalVotes ?? {}).some((votes) => votes > 0) ||
          (existing.turnSnapshots?.length ?? 0) > 0) &&
        activeCandidates.every(
          (candidate) =>
            pin.winnerIds.includes(candidate._id.toString()) &&
            (candidate.isNPP || candidate.presidentialNomineeAt)
        );
      if (
        (election.countryId ?? COUNTRY_CONFIGS.US.id) === COUNTRY_CONFIGS.US.id &&
        election.electionType === "president" &&
        !existing?.primaryResults &&
        !legacyGeneralReady &&
        (pin != null ||
          election.usDualNominationPending === true ||
          legacyPairIds.has(election._id.toString()))
      )
        return;

      // The early half only extends a race already counting general turns:
      // a tally holding just primary ballots still has its primary to
      // resolve on the turn, which stamps or resets the tally.
      if (early && !hasBankedGeneralTurn(existing)) return;
      const slice = early ? { slice: "early" as const } : undefined;
      if (usesLegacyPresidentialCampaign(election)) {
        if (!existing && activeCandidates.length > 0) {
          await initPresidentVoteTally(election._id, activeCandidates);
        }
        // Per-country accumulation: US electoral college vs NG/bespoke per-zone.
        if (
          election.countryId != null &&
          COUNTRIES_WITH_BESPOKE_PRESIDENTIAL_ELECTIONS.has(election.countryId)
        ) {
          await accumulateNGPresidentVoteTurn(db, election._id, now, turn, slice);
        } else {
          await accumulatePresidentVoteTurn(
            election._id,
            turn,
            now,
            undefined,
            options?.db ? { ...slice, db } : slice
          );
        }
      } else {
        if (!existing && activeCandidates.length > 0) {
          await initElectionVoteTally(election._id, activeCandidates, election.state as string);
        }
        // A tally created just above is not in `existing`; let the turn read it.
        await accumulateVoteTurn(election._id, turn, now, {
          tallyWrites,
          approvalMap,
          preload: preload ? bindBallotElectorate(election, preload) : preload,
          election,
          tally: existing ?? undefined,
          candidates: activeCandidates,
          ...slice,
        });
      }
    } catch (err) {
      logger.error("Turn", `Error accumulating votes for election ${election._id}`, err);
      if (tallyByElection.get(election._id.toString())?.countingMethod === "pr_stv") throw err;
    }
  };

  // Bespoke presidential engines write directly and remain sequential. The
  // state engine has no live presidential-tally dependency: coattails read the
  // sitting executive and approval, so its independent races can run with a
  // bounded worker pool before their shared unordered bulk write.
  for (const election of legacyPresidentialElections) await accumulateElection(election);
  await forEachWithConcurrency(
    independentlyAccumulatedElections,
    VOTE_ACCUMULATION_CONCURRENCY,
    accumulateElection
  );
  await writeVoteTallies(
    db,
    tallyWrites,
    generalElections.some((e) => tallyByElection.get(e._id.toString())?.countingMethod === "pr_stv")
  );
}
