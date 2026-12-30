import { logger } from "@/lib/observability/logger";
import { freezeCanadianRidingResult } from "@/lib/countries/ca/ridingResult";
/**
 * Ordinary completed elections assign winners and advance their next cycle.
 * resolveOneGeneralElection leaves bound Assembly ballots to cohort certification,
 * which prevents a district from replacing Congress before chamber handover.
 */
import { isHu1991AssemblyCampaign } from "@/lib/countries/hu/rules/assemblyCampaign1991";
import { isBgFoundingCampaign } from "@/lib/countries/bg/rules/foundingCampaign1990";
import { isNativeRussianAssemblyElection } from "@/lib/countries/ru/rules/assemblyElection";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { OfficeType, CareerEvent } from "@/lib/db/types/character";
import type { Election, ElectionStatus } from "@/lib/db/types/election";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { ElectionVoteTally } from "@/lib/db/types/voteTally";
import { createNotifications, type NotificationInput } from "@/lib/notifications";
import {
  ELECTION_TYPE_SHORT_LABEL,
  isCommonsGeneralElection,
  isSpecialCommonsElection,
  officeKeyForElectionType,
} from "@/lib/utils/electionLabels";
import { getOfficeLabel } from "@/lib/utils/officeTitle";
import { resolvePresidentElection } from "@/lib/elections/resolution/presidentResolution";
import { usesTwoRoundSpecialPresident } from "@/lib/elections/rules/twoRoundPresident";
import { usesNationalUsPresidentialVote } from "@/lib/countries/us/elections/presidentialAmendment";
import { resolveNGPresidentElection } from "@/lib/elections/resolution/ngPresidentResolution";
import { resolveDirectNationalPresidentElection } from "@/lib/elections/resolution/directNationalPresidentResolution";
import { COUNTRIES_WITH_BESPOKE_PRESIDENTIAL_ELECTIONS } from "@/lib/constants/countries";
import {
  spawnHouseElection,
  spawnCommonsElection,
} from "@/lib/elections/resolution/electionSpawning";
import { validateRankedBallots } from "@/lib/elections/rules/prStv";
import { getGameStateCollection } from "@/lib/db/collections";
import { notifyGovernorOfSenateVacancy } from "@/lib/governors/senateVacancy";
import { type FirstMinisterBonusContext } from "@/lib/elections/resolution/independenceDesireHook";
import { isNationalLegislativeElection } from "@/lib/elections/rules/legislativeAbstention";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { getExecutiveOfficeKeys } from "@/lib/elections/executiveOffice";
import { getElectionMethod } from "@/lib/elections/electionMethod";
import type { ElectionNewsOutcome } from "./electionNotifications";
import { voidDebateSessionsForElection } from "@/lib/debate/debateSessionLifecycle";
import {
  carryForwardCommonsConstituency,
  preserveExecutiveOffice,
  resolveElectionWithNoRankedCandidates,
  resolveElectionWithNoTally,
  resolveElectionWithZeroVotes,
  electionAlreadySeated,
  retireClasslessIncumbents,
  type OneElectionResult,
} from "./generalResolutionHelpers";
import { resolutionClaimFilter, resolutionReleaseFilter } from "./resolutionLease";
import { finishFinalizedElectionCleanup } from "./finalizedElectionCleanup";
import {
  recordJapanShugiinRegionalCapacity,
  reconcileGermanElection,
  applyGeneralElectionAftermath,
} from "./generalResolutionAftermath";
import { loadGeneralElectionCandidates } from "./generalResolutionCandidates";
import { selectGeneralElectionWinners } from "./generalResolutionWinners";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";

export type { OneElectionResult } from "./generalResolutionHelpers";

/**
 * Resolves a single completed election — determines winners, writes elected
 * officials, sends notifications, spawns the next cycle, and finalises the
 * tally. Extracted from resolveGeneralElections for clarity.
 */
export async function resolveOneGeneralElection(
  db: Db,
  election: Election,
  tally: ElectionVoteTally | null | undefined,
  currentTurn: number,
  now: Date,
  bgEligibleParties: ReadonlySet<string> | null = null,
  huMixedCandidateSeats?: Readonly<Record<string, number>>,
  bgOrdinaryCandidateSeats?: Readonly<Record<string, number>>,
  devolutionBonusContext?: FirstMinisterBonusContext | null,
  activeAbstentionParties?: ReadonlySet<string>
): Promise<OneElectionResult> {
  if (
    isNativeRussianAssemblyElection(election) ||
    isHu1991AssemblyCampaign(election) ||
    isBgFoundingCampaign(election)
  )
    return { resolved: false, newsOutcomes: [] };
  const newsOutcomes: ElectionNewsOutcome[] = [];
  const snapshotAbstention =
    activeAbstentionParties !== undefined &&
    election.legislativeAbstentionPartyIds === undefined &&
    isNationalLegislativeElection(election)
      ? [...activeAbstentionParties]
      : undefined;
  const abstentionParties = new Set(election.legislativeAbstentionPartyIds ?? snapshotAbstention);

  // Atomic lease: only one process resolves an election at a time, and a claim
  // left behind by a dead process becomes retakeable after the stale cutoff.
  const claimed = await electionsCollection(db).updateOne(
    resolutionClaimFilter(election._id, now),
    {
      $set: {
        resolving: true,
        resolvingAt: now,
        updatedAt: now,
        ...(snapshotAbstention ? { legislativeAbstentionPartyIds: snapshotAbstention } : {}),
      },
    }
  );
  if (claimed.modifiedCount === 0) {
    logger.info(
      "Turn",
      `Election ${election._id} (${election.electionType}/${election.state ?? "?"}) already being resolved by another process — skipping`,
      { electionId: election._id, electionType: election.electionType, state: election.state }
    );
    return { resolved: true, newsOutcomes: [] };
  }

  try {
    if (
      tally?.countingMethod === "pr_stv" &&
      (!countryHasFeature("ieElections", election.countryId) ||
        !["dail", "localCouncil"].includes(election.electionType))
    )
      throw new Error("Ranked PR-STV is supported only for Irish Dail and local council races");
    if (
      countryHasFeature("brElections", election.countryId) &&
      (election.electionType === "president" || election.electionType === "special_president")
    ) {
      const { resolveBrazilPresidentialElection } =
        await import("@/lib/countries/br/resolvePresidentialElection");
      const resolved = await resolveBrazilPresidentialElection(
        db,
        election,
        tally ?? null,
        now,
        currentTurn
      );
      if (resolved) {
        await electionsCollection(db).updateOne(
          { _id: election._id },
          { $set: { status: "resolved", updatedAt: now } }
        );
        await voidDebateSessionsForElection(db, election._id, now);
      }
      return { resolved, newsOutcomes: [] };
    }
    if (tally?.countingMethod === "pr_stv" && election.conversionTerms)
      throw new Error(
        "Ranked PR-STV does not support conversion vote penalties or reserved seat floors"
      );
    // BG changes from the 1991 transitional assembly to modern party-list PR.
    // The base config is the 1979 single-party FPTP chamber, so read the live
    // preset before method dispatch instead of silently using that default.
    const bgPreset = countryHasFeature("bgElections", election.countryId)
      ? (await (await getGameStateCollection(db)).findOne({ _id: "current" }))?.preset
      : undefined;
    if (countryHasFeature("bgElections", election.countryId) && !bgPreset) {
      throw new Error("Bulgaria election resolution requires the active preset");
    }
    const electionMethod = getElectionMethod(election.countryId, election.electionType, bgPreset);
    if (
      countryHasFeature("bgElections", election.countryId) &&
      election.electionType === "nationalAssembly" &&
      bgPreset === "2027-default" &&
      electionMethod !== "pr_hareQuota"
    ) {
      throw new Error("Bulgaria 2027 Assembly requires parliamentary proportional representation");
    }
    if (
      countryHasFeature("bgElections", election.countryId) &&
      election.electionType === "nationalAssembly" &&
      election.cycle >= 1 &&
      bgPreset === "1991-default" &&
      !tally?.finalized &&
      !bgOrdinaryCandidateSeats
    ) {
      throw new Error("Bulgarian ordinary Assembly requires its frozen national allocation");
    }
    // Phase 4: Sainte-Laguë chambers (DE Landtag) use proportional allocation
    // (5% Land-level threshold) instead of FPTP. Dispatch on the configured
    // method — `pr_sainteLague` is unique to the DE Landtag — before any other
    // logic runs.
    if (electionMethod === "pr_sainteLague") {
      const { resolveDELandtagElection } =
        await import("../../countries/de/elections/germanyLandtag");
      if (!tally?.finalized) {
        await resolveDELandtagElection(db, election, now, currentTurn);
      }
      await electionsCollection(db).updateOne(
        { _id: election._id },
        { $set: { status: "resolved", updatedAt: now } }
      );
      await voidDebateSessionsForElection(db, election._id, now);
      if (tally) {
        await electionVoteTalliesCollection(db).updateOne(
          { _id: tally._id },
          {
            $set: {
              finalized: true,
              resolutionPath: "sainte_lague",
              resolvedAtTurn: currentTurn,
            },
          }
        );
      }
      return { resolved: true, newsOutcomes };
    }

    if (
      countryHasFeature("ruElections", election.countryId) &&
      election.electionType === "president" &&
      election.russianPresidentialRound
    ) {
      const { resolveRussianPresidentialElection } =
        await import("@/lib/countries/ru/resolvePresidentialElection");
      await resolveRussianPresidentialElection({
        db,
        electionId: election._id,
        turn: currentTurn,
        now,
      });
      await voidDebateSessionsForElection(db, election._id, now);
      return { resolved: true, newsOutcomes: [] };
    }

    if (
      (election.electionType === "special_president" &&
        usesTwoRoundSpecialPresident(election.countryId)) ||
      usesNationalUsPresidentialVote(election.usPresidentialMethod)
    ) {
      const { resolveSpecialPresidentElection } =
        await import("@/lib/elections/resolution/specialPresidentResolution");
      const certified = await resolveSpecialPresidentElection(
        db,
        election,
        tally ?? null,
        now,
        currentTurn
      );
      if (certified) {
        await voidDebateSessionsForElection(db, election._id, now);
        return { resolved: true, newsOutcomes: [] };
      }
    }

    if (tally?.finalized && election.electionType !== "president") {
      await finishFinalizedElectionCleanup(db, election, tally, now);
      // Tally already finalized (officials already written) but the election
      // was never marked "resolved" (e.g. spawnCommonsElection threw a
      // duplicate-key error on a previous turn). Recover by spawning the next
      // cycle (a no-op if it already exists) and marking this election resolved.
      if (isCommonsGeneralElection(election.electionType) && election.state) {
        await spawnCommonsElection(db, election, now);
      }
      if (election.electionType === "house") {
        await spawnHouseElection(db, election, now);
      }
      await recordJapanShugiinRegionalCapacity(db, election, currentTurn, now);
      await electionsCollection(db).updateOne(
        { _id: election._id },
        { $set: { status: "resolved" satisfies ElectionStatus, updatedAt: now } }
      );
      await voidDebateSessionsForElection(db, election._id, now);
      await reconcileGermanElection(db, election, now);
      logger.info(
        "Turn",
        `Election ${election._id} (${election.electionType}/${election.state}) recovered — tally was already finalized`,
        { electionId: election._id, electionType: election.electionType, state: election.state }
      );
      return { resolved: true, newsOutcomes: [] };
    }

    if (!tally) {
      // No votes were recorded — clear stale officials / vacate single-seat
      // incumbents and open the next race. See resolveElectionWithNoTally.
      const result = await resolveElectionWithNoTally(db, election, now, currentTurn);
      await recordJapanShugiinRegionalCapacity(db, election, currentTurn, now);
      return result;
    }

    // ── President: per-country resolution (US electoral college; NG/bespoke
    // national popular vote + spread + run-off) ─────────────────────────────
    // Kept on electionType (not electionSystems method): this routes to a
    // per-country executive resolver that internally selects EC vs bespoke, and
    // the `headOfState` method alone cannot separate an executive `president`
    // from a ceremonial `uachtaran` (both are `fptp`/direct at that position).
    if (election.electionType === "president" || election.electionType === "special_president") {
      const countryId = election.countryId ?? "US";
      const presidentResolved = countryHasFeature("usLib", countryId)
        ? await resolvePresidentElection(db, election, tally, now, currentTurn)
        : COUNTRIES_WITH_BESPOKE_PRESIDENTIAL_ELECTIONS.has(countryId)
          ? await resolveNGPresidentElection(db, election, tally, now, currentTurn)
          : await resolveDirectNationalPresidentElection(db, election, tally, now, currentTurn);
      if (presidentResolved) {
        await electionsCollection(db).updateOne(
          { _id: election._id },
          { $set: { status: "resolved" satisfies ElectionStatus, updatedAt: now } }
        );
        await voidDebateSessionsForElection(db, election._id, now);
      }
      return { resolved: presidentResolved, newsOutcomes: [] };
    }

    // Fallback: if totalVotes is empty but snapshots have data, recover from
    // the last snapshot's cumulativeVotes. This guards against any process
    // that clears totalVotes between the final accumulation and resolution.
    const isPrStv = tally.countingMethod === "pr_stv";
    const isJapanMixedShugiin =
      countryHasFeature("jpElections", election.countryId) &&
      (election.electionType === "shugiin" || election.electionType === "snap_shugiin") &&
      election.japanShugiinRules?.ruleVersion === "mixed-1994-v1";
    if (isPrStv) {
      if (
        !countryHasFeature("ieElections", election.countryId) ||
        !["dail", "localCouncil"].includes(election.electionType)
      )
        throw new Error("Ranked PR-STV is supported only for Irish Dail and local council races");
      validateRankedBallots(tally.rankedBallots, tally.totalVotes);
    }
    let effectiveVotes = tally.totalVotes;
    if (Object.keys(effectiveVotes).length === 0 && tally.turnSnapshots?.length > 0) {
      const lastSnapshot = tally.turnSnapshots[tally.turnSnapshots.length - 1];
      if (lastSnapshot.cumulativeVotes && Object.keys(lastSnapshot.cumulativeVotes).length > 0) {
        effectiveVotes = lastSnapshot.cumulativeVotes;
        logger.warn(
          "Turn",
          `Election ${election._id} (${election.electionType}/${election.state}): ` +
            `totalVotes was empty — recovered ${Object.keys(effectiveVotes).length} candidates from last snapshot (turn ${lastSnapshot.turn})`,
          { electionId: election._id, electionType: election.electionType, state: election.state }
        );
      }
    }

    let totalVotesCast = Object.values(effectiveVotes).reduce((s, v) => s + v, 0);
    const japanMixedHasBallotVotes =
      isJapanMixedShugiin &&
      (Object.values(tally.japanShugiinConstituencyVotes ?? {}).some((votesByCandidate) =>
        Object.values(votesByCandidate).some((votes) => votes > 0)
      ) ||
        Object.values(tally.japanShugiinListVotes ?? {}).some((votes) => votes > 0));

    if (totalVotesCast === 0 && !japanMixedHasBallotVotes) {
      if (isPrStv) throw new Error("PR-STV cannot resolve without cast ranked ballots");
      // Tally exists but zero votes were cast — finalize, withdraw candidates,
      // vacate stale seats and respawn. See resolveElectionWithZeroVotes.
      const result = await resolveElectionWithZeroVotes(db, election, now, currentTurn);
      await recordJapanShugiinRegionalCapacity(db, election, currentTurn, now);
      return result;
    }

    // Closed lists can seat a registered replacement with zero personal votes.
    // Preserve that nominee in the candidate load and saved result, rather than
    // discarding their national mandate because they had no tally key.
    const loadGeneralElectionCandidatesResult = await loadGeneralElectionCandidates({
      bgOrdinaryCandidateSeats,
      effectiveVotes,
      isJapanMixedShugiin,
      tally,
      db,
      election,
      totalVotesCast,
      isPrStv,
      devolutionBonusContext,
    });
    effectiveVotes = loadGeneralElectionCandidatesResult.effectiveVotes;
    totalVotesCast = loadGeneralElectionCandidatesResult.totalVotesCast;
    const { candidateIds, candidateMap, ineligibleCandidateIds, survivingParty, candidates } =
      loadGeneralElectionCandidatesResult;

    const ranked = candidateIds
      // `party` lets allocateSeats compute its minimum-share eligibility on the
      // PARTY aggregate share (same-party candidates pooled) instead of the
      // per-candidate share — see RankedCandidate.party.
      .map((id) => ({
        id,
        votes: effectiveVotes[id] ?? 0,
        party: candidateMap.get(id)?.party,
        isNPP: candidateMap.get(id)?.isNPP,
      }))
      .filter(({ id }) => candidateMap.has(id) && !ineligibleCandidateIds.has(id))
      .sort((a, b) => b.votes - a.votes);

    // Dropped candidates must not inflate the share-eligibility denominator or
    // reach the district allocator used by multi-seat elections.
    if (ineligibleCandidateIds.size > 0) {
      effectiveVotes = Object.fromEntries(
        Object.entries(effectiveVotes).filter(([id]) => !ineligibleCandidateIds.has(id))
      );
      totalVotesCast = ranked.reduce((sum, { votes }) => sum + votes, 0);
    }

    if (ranked.length === 0) {
      if (isPrStv) throw new Error("PR-STV cannot resolve without eligible candidates");
      // Every ranked candidate was dropped (missing docs / deleted characters)
      // — same cleanup as zero votes. See resolveElectionWithNoRankedCandidates.
      const result = await resolveElectionWithNoRankedCandidates(db, election, now, currentTurn);
      await recordJapanShugiinRegionalCapacity(db, election, currentTurn, now);
      return result;
    }

    const abstainingCandidates = new Set(
      candidates
        .filter((candidate) => abstentionParties.has(candidate.party))
        .map((candidate) => candidate._id.toString())
    );

    const {
      winners,
      isMultiSeat,
      losers,
      seatsEstimate,
      prStvResult,
      bgOrdinaryAllocation,
      districted,
      runtimeBlocQuota,
      priorSeating,
      classlessRetireSeats,
    } = await selectGeneralElectionWinners({
      election,
      db,
      effectiveVotes,
      candidateMap,
      tally,
      now,
      isPrStv,
      ranked,
      bgOrdinaryCandidateSeats,
      bgEligibleParties,
      huMixedCandidateSeats,
      isJapanMixedShugiin,
      ineligibleCandidateIds,
      survivingParty,
      candidates,
      totalVotesCast,
      abstainingCandidates,
    });

    const canadianRidingResult = await freezeCanadianRidingResult({
      election,
      tally,
      votes: effectiveVotes,
      seats: seatsEstimate,
      candidateParties: Object.fromEntries(
        [...candidateMap].map(([id, c]) => [id, c.party ?? "independent"])
      ),
      parties: loadGeneralElectionCandidatesResult.ridingParties,
    });

    const officeAnalytics: Array<{
      officeType: string;
      transitionType: "gained" | "left" | "lost";
      partyId: string;
      careerStage: number;
      nationId: string;
    }> = [];

    // For generic single-seat elections, clear the incumbent's currentOffice if
    // they are not the winner. This includes incumbents who do not run again.
    const singleSeatTypes = ["governor", "senate", "uachtaran"];
    if (singleSeatTypes.includes(election.electionType) && winners.length > 0) {
      const winnerCandidate = candidateMap.get(winners[0][0]);

      // Build filter for finding the incumbent
      const incumbentFilter: Record<string, unknown> = {
        ...officialsCountryScope(election.countryId ?? "US"),
        officeType: election.electionType,
        state: election.state,
      };
      if (election.electionType === "senate" && election.senateClass) {
        incumbentFilter.senateClass = election.senateClass;
      }

      const incumbent = await electedOfficialsCollection(db).findOne(incumbentFilter);

      if (incumbent) {
        const incumbentCharId = incumbent.characterId?.toString();
        const incumbentNppId = incumbent.nppId?.toString();
        const winnerCharId = winnerCandidate?.characterId?.toString();
        const winnerNppId = winnerCandidate?.nppId?.toString();
        const isSamePerson =
          (incumbentCharId && incumbentCharId === winnerCharId) ||
          (incumbentNppId && incumbentNppId === winnerNppId);

        if (!isSamePerson || abstainingCandidates.has(winners[0][0])) {
          // Build currentOffice filter for character/NPP update
          const officeFilter: Record<string, unknown> = {
            "currentOffice.type": election.electionType,
            "currentOffice.state": election.state,
          };
          if (election.electionType === "senate" && election.senateClass) {
            officeFilter["currentOffice.senateClass"] = election.senateClass;
          }

          if (incumbent.characterId) {
            await charactersCollection(db).updateOne(
              { _id: incumbent.characterId, ...officeFilter },
              { $set: { currentOffice: null, updatedAt: now } }
            );
            officeAnalytics.push({
              officeType: incumbent.officeType,
              transitionType: "lost",
              partyId: incumbent.party ?? "unknown",
              careerStage: 0,
              nationId: election.countryId ?? "US",
            });
            logger.info(
              "Turn",
              `Cleared currentOffice for character ${incumbent.characterName} ` +
                `(${election.electionType}/${election.state}${election.senateClass ? ` Class ${election.senateClass}` : ""}) — did not win re-election`,
              {
                electionId: election._id,
                electionType: election.electionType,
                state: election.state,
              }
            );
          }
          if (incumbent.nppId) {
            await nppsCollection(db).updateOne(
              { _id: incumbent.nppId, ...officeFilter },
              { $set: { currentOffice: null, updatedAt: now } }
            );
            logger.info(
              "Turn",
              `Cleared currentOffice for NPP ${incumbent.characterName} ` +
                `(${election.electionType}/${election.state}${election.senateClass ? ` Class ${election.senateClass}` : ""}) — did not win re-election`,
              {
                electionId: election._id,
                electionType: election.electionType,
                state: election.state,
              }
            );
          }
        }
      }
    }

    // ── Pre-fetch character/NPP data for winners and losers ─────────────
    // NOTE: These lookups return pre-mutation snapshots. In-loop code that
    // only reads immutable fields (e.g. userId for notifications) is safe.
    // Fields mutated during the loop (e.g. currentOffice) should not be
    // trusted from this cache — use fresh DB reads if needed.
    const allCandidateCharIds = candidates
      .filter((c): c is typeof c & { characterId: ObjectId } => !c.isNPP && !!c.characterId)
      .map((c) => c.characterId);
    const allCandidateNppIds = candidates
      .filter((c): c is typeof c & { nppId: ObjectId } => !!c.isNPP && !!c.nppId)
      .map((c) => c.nppId);

    const [prefetchedChars, prefetchedNpps] = await Promise.all([
      allCandidateCharIds.length > 0
        ? charactersCollection(db)
            .find({ _id: { $in: allCandidateCharIds } })
            .toArray()
        : Promise.resolve([]),
      allCandidateNppIds.length > 0
        ? nppsCollection(db)
            // Seat resolution reads the office, never the 30KB stance map.
            .find(
              { _id: { $in: allCandidateNppIds }, retiredAt: null },
              { projection: { "policies.domainPositions": 0 } }
            )
            .toArray()
        : Promise.resolve([]),
    ]);
    const charLookup = new Map(prefetchedChars.map((c) => [c._id.toString(), c]));
    const nppLookup = new Map(prefetchedNpps.map((n) => [n._id.toString(), n]));
    const winnerNotifInputs: NotificationInput[] = [];
    const loserNotifInputs: NotificationInput[] = [];
    const winnerAnalytics: Array<{
      accountId?: string;
      electionId: string;
      electionType: string;
      partyId: string;
      seatCount: number;
      voteSharePct: number;
      marginPct: number;
      incumbent: boolean;
      nationId: string;
      turn: number;
      winnerOrdinal: number;
    }> = [];
    const rankedVotes = Object.entries(effectiveVotes).sort((a, b) => b[1] - a[1]);
    // Effects that cannot be undone (notifications, achievements, analytics) fire
    // only for the run that first records the career event for this election.
    // The lease makes this the only run, so the prefetched characters show
    // whether an earlier run already recorded this election on a career.
    const careerEventRecorded = (type: CareerEvent["type"], characterId: unknown) =>
      !!charLookup
        .get(String(characterId ?? ""))
        ?.careerHistory?.some((e) => e.type === type && e.electionId === election._id.toString());
    const seatedThisElection =
      priorSeating && isSpecialCommonsElection(election.electionType)
        ? new Set(
            (
              await electedOfficialsCollection(db)
                .find(
                  { state: election.state, electionId: election._id },
                  { projection: { nppId: 1, characterId: 1, legislativeAbstention: 1 } }
                )
                .toArray()
            ).map(
              (o) => o.legislativeAbstention?.candidateId ?? (o.nppId ?? o.characterId)?.toString()
            )
          )
        : null;
    let classlessToRetire = classlessRetireSeats;

    for (const [winnerOrdinal, [candidateId, seats]] of winners.entries()) {
      const candidate = candidateMap.get(candidateId);
      if (!candidate) continue;

      let officeType: OfficeType;
      switch (election.electionType) {
        case "senate":
          officeType = {
            type: "senate",
            state: election.state,
            senateClass: election.senateClass,
          };
          break;
        case "governor":
        case "special_governor":
          // By-election winners seat as regular governors — same office, they
          // serve out the remainder of the term until the next regular cycle.
          officeType = { type: "governor", state: election.state };
          break;
        case "house":
          officeType = { type: "house", state: election.state, seatsHeld: seats };
          break;
        case "stateSenate":
          officeType = { type: "stateSenate", state: election.state, seatsHeld: seats };
          break;
        case "commons":
        case "snap_commons":
        case "special_commons":
          // Snap and by-election winners become regular Commons MPs — same
          // seat, same officeType. By-election winners serve out the remainder
          // of the vacated term until the next regular cycle.
          officeType = { type: "commons", state: election.state, seatsHeld: seats };
          break;
        case "regionalCouncil":
          officeType = { type: "regionalCouncil", state: election.state, seatsHeld: seats };
          break;
        case "shugiin":
        case "snap_shugiin":
          // Snap winners become regular Shūgiin members — same seat, same officeType.
          officeType = { type: "shugiin", state: election.state, seatsHeld: seats };
          break;
        case "sangiin":
          officeType = {
            type: "sangiin",
            state: election.state,
            seatsHeld: seats,
            chamberClass: election.chamberClass,
          };
          break;
        case "npcDelegate":
          officeType = { type: "npcDelegate", state: election.state, seatsHeld: seats };
          break;
        case "peoplesCongress":
          officeType = { type: "peoplesCongress", state: election.state, seatsHeld: seats };
          break;
        default:
          // Persist the same country-specific office key used by the official
          // row. A chamber key such as BG nationalAssembly is not itself the
          // holder's assemblyDeputy office type.
          officeType = {
            type: officeKeyForElectionType(election.electionType, election.countryId),
            state: election.state,
            seatsHeld: seats,
          };
      }

      const abstaining = abstainingCandidates.has(candidateId);
      let firstRecording = true;
      if (abstaining) {
        // The winner keeps any other office, including a different staggered seat.
        const holderId = candidate.isNPP ? candidate.nppId : candidate.characterId;
        if (holderId && !isSpecialCommonsElection(election.electionType)) {
          const holders = candidate.isNPP ? nppsCollection(db) : charactersCollection(db);
          await holders.updateOne(
            {
              _id: holderId,
              "currentOffice.type": officeType.type,
              "currentOffice.state": election.state,
              ...(election.senateClass
                ? { "currentOffice.senateClass": election.senateClass }
                : {}),
              ...(election.chamberClass
                ? { "currentOffice.chamberClass": election.chamberClass }
                : {}),
            },
            { $set: { currentOffice: null, updatedAt: now } }
          );
        }
      } else if (candidate.isNPP && candidate.nppId) {
        // Clear previous position from electedOfficials if held a different office
        const npp = nppLookup.get(candidate.nppId.toString());
        officeType = carryForwardCommonsConstituency(officeType, npp?.currentOffice ?? null);
        if (npp?.currentOffice) {
          const currentOffice = npp.currentOffice;
          const sameType = currentOffice.type === officeType.type;
          const currentState = "state" in currentOffice ? currentOffice.state : undefined;
          const newState = "state" in officeType ? officeType.state : undefined;
          const sameState = currentState === newState;
          const currentSenateClass =
            "senateClass" in currentOffice ? currentOffice.senateClass : undefined;
          const sameSenateClass =
            election.electionType !== "senate" || currentSenateClass === election.senateClass;
          const currentChamberClass =
            "chamberClass" in currentOffice ? currentOffice.chamberClass : undefined;
          const sameChamberClass =
            election.electionType !== "sangiin" || currentChamberClass === election.chamberClass;
          const isSameSeat = sameType && sameState && sameSenateClass && sameChamberClass;

          if (!isSameSeat) {
            await electedOfficialsCollection(db).updateMany(
              {
                nppId: candidate.nppId,
                officeType: { $nin: [...getExecutiveOfficeKeys()] },
              },
              {
                $set: {
                  nppId: undefined,
                  characterName: undefined,
                  party: undefined,
                  isNPP: false,
                  updatedAt: now,
                } as Partial<ElectedOfficial>,
                // Multi-seat blocs (commons/bundestag/seanad) carry seatsHeld.
                // Vacating only nulls the holder identity, so without this the
                // seat count survives as a phantom `party:null seatsHeld>0`
                // orphan that the seat tallies skip — silently deleting the
                // party's representation. Clear it so vacancy = absence.
                $unset: { seatsHeld: "" },
              }
            );
            if (
              currentOffice.type === "senate" &&
              (currentSenateClass === 1 || currentSenateClass === 2 || currentSenateClass === 3)
            ) {
              await notifyGovernorOfSenateVacancy(db, currentState, currentSenateClass);
            }
            logger.info(
              "Turn",
              `NPP ${candidate.characterName} vacated ${currentOffice.type}${currentSenateClass ? ` Class ${currentSenateClass}` : ""} (${currentState}) for new ${officeType.type}${election.senateClass ? ` Class ${election.senateClass}` : ""} (${newState})`,
              {
                electionId: election._id,
                electionType: election.electionType,
                state: election.state,
              }
            );
          }
        }
        const nppFinalOfficeType = preserveExecutiveOffice(officeType, npp?.currentOffice ?? null);
        await nppsCollection(db).updateOne(
          { _id: candidate.nppId },
          { $set: { currentOffice: nppFinalOfficeType, party: candidate.party, updatedAt: now } }
        );
      } else {
        // Clear previous position from electedOfficials if held a different office
        const char = charLookup.get(candidate.characterId?.toString() ?? "");
        officeType = carryForwardCommonsConstituency(officeType, char?.currentOffice ?? null);
        if (char?.currentOffice) {
          const currentOffice = char.currentOffice;
          const sameType = currentOffice.type === officeType.type;
          const currentState = "state" in currentOffice ? currentOffice.state : undefined;
          const newState = "state" in officeType ? officeType.state : undefined;
          const sameState = currentState === newState;
          const currentSenateClass =
            "senateClass" in currentOffice ? currentOffice.senateClass : undefined;
          const sameSenateClass =
            election.electionType !== "senate" || currentSenateClass === election.senateClass;
          const currentChamberClass =
            "chamberClass" in currentOffice ? currentOffice.chamberClass : undefined;
          const sameChamberClass =
            election.electionType !== "sangiin" || currentChamberClass === election.chamberClass;
          const isSameSeat = sameType && sameState && sameSenateClass && sameChamberClass;

          if (!isSameSeat) {
            await electedOfficialsCollection(db).updateMany(
              {
                characterId: candidate.characterId,
                officeType: { $nin: [...getExecutiveOfficeKeys()] },
              },
              {
                $set: {
                  characterId: undefined,
                  characterName: undefined,
                  party: undefined,
                  isNPP: false,
                  updatedAt: now,
                } as Partial<ElectedOfficial>,
                // See NPP branch above: clear seatsHeld so a vacated multi-seat
                // bloc doesn't linger as a phantom `party:null seatsHeld>0` orphan.
                $unset: { seatsHeld: "" },
              }
            );
            if (
              currentOffice.type === "senate" &&
              (currentSenateClass === 1 || currentSenateClass === 2 || currentSenateClass === 3)
            ) {
              await notifyGovernorOfSenateVacancy(db, currentState, currentSenateClass);
            }
            if (!getExecutiveOfficeKeys().has(currentOffice.type)) {
              officeAnalytics.push({
                officeType: currentOffice.type,
                transitionType: "left",
                partyId: char.party ?? "unknown",
                careerStage: char.careerHistory?.length ?? 0,
                nationId: election.countryId ?? "US",
              });
            }
            logger.info(
              "Turn",
              `${candidate.characterName} vacated ${currentOffice.type}${currentSenateClass ? ` Class ${currentSenateClass}` : ""} (${currentState}) for new ${officeType.type}${election.senateClass ? ` Class ${election.senateClass}` : ""} (${newState})`,
              {
                electionId: election._id,
                electionType: election.electionType,
                state: election.state,
              }
            );
          }
        }
        const charFinalOfficeType = preserveExecutiveOffice(
          officeType,
          char?.currentOffice ?? null
        );
        const careerEvent: CareerEvent = {
          type: "elected",
          office: officeType,
          officeLabel: getOfficeLabel(officeType, election.countryId),
          party: candidate.party,
          partyCountryId: election.countryId,
          electionId: election._id.toString(),
          date: now,
        };
        // Office and career entry land in one write, so a recorded entry means
        // an earlier run already set the office too.
        firstRecording = !careerEventRecorded("elected", candidate.characterId);
        if (firstRecording) {
          await charactersCollection(db).updateOne(
            { _id: candidate.characterId },
            {
              $set: { currentOffice: charFinalOfficeType, updatedAt: now },
              $push: { careerHistory: careerEvent },
            }
          );
        }
      }

      // Snap winners store as regular officials — normalize snap_commons → commons,
      // snap_shugiin → shugiin. All downstream queries look for the regular type.
      const officialOfficeKey = officeKeyForElectionType(election.electionType, election.countryId);
      const officialFilter: Record<string, unknown> = {
        ...officialsCountryScope(election.countryId ?? "US"),
        officeType: officialOfficeKey,
        state: election.state,
      };
      if (election.electionType === "senate" && election.senateClass) {
        officialFilter.senateClass = election.senateClass;
      }
      if (election.electionType === "sangiin" && election.chamberClass) {
        officialFilter.chamberClass = election.chamberClass;
      }

      const officialDoc: Partial<ElectedOfficial> = {
        officeType: officialOfficeKey as ElectedOfficial["officeType"],
        countryId: election.countryId,
        state: election.state,
        isAppointment: false,
        ...(election.senateClass ? { senateClass: election.senateClass } : {}),
        ...(election.electionType === "sangiin" && election.chamberClass
          ? { chamberClass: election.chamberClass }
          : {}),
        ...(isMultiSeat && !abstaining ? { seatsHeld: seats } : {}),
        electionId: election._id,
        ...("constituency" in officeType && officeType.constituency
          ? { constituency: officeType.constituency }
          : {}),
        ...("constituencyId" in officeType && officeType.constituencyId
          ? { constituencyId: officeType.constituencyId }
          : {}),
        ...(abstaining
          ? {
              characterId: null,
              legislativeAbstention: { partyId: candidate.party, candidateId, seats },
            }
          : {
              characterId: candidate.isNPP ? null : candidate.characterId,
              characterName: candidate.characterName,
              party: candidate.party,
              isNPP: candidate.isNPP ?? false,
              nppId: candidate.nppId ?? undefined,
            }),
        electedAt: now,
        updatedAt: now,
      };

      let skipInsert = false;
      if (!isMultiSeat) {
        // Read the marker before the delete: a rerun deletes the row its own
        // earlier run wrote, and must not retire another classless seat.
        const seatedByEarlierRun =
          (election.senateClass || election.chamberClass) &&
          (await electionAlreadySeated(db, election, officialFilter));
        // Delete all existing officials for this seat before writing the winner.
        // The upsert pattern only updated the first matching record, leaving any
        // admin-appointed duplicates in place. deleteMany + insertOne mirrors the
        // multi-seat pattern and prevents stale-admin-appointments accumulation.
        await electedOfficialsCollection(db).deleteMany(officialFilter);
        // Seat-class scoping makes the filter above blind to incumbents seeded
        // WITHOUT a class, so one classless incumbent is retired per seat filled
        // (after seating, below) and the chamber converges to its real size.
        if ((election.senateClass || election.chamberClass) && !seatedByEarlierRun) {
          classlessToRetire += 1;
        }
      } else if (seatedThisElection) {
        // By-election seating is additive, so a rerun would stack a second row.
        skipInsert = seatedThisElection.has(
          abstaining
            ? candidateId
            : (candidate.isNPP ? candidate.nppId : candidate.characterId)?.toString()
        );
      }
      if (!skipInsert) {
        await electedOfficialsCollection(db).insertOne({
          _id: new ObjectId(),
          createdAt: now,
          ...officialDoc,
        } as ElectedOfficial);
      }

      if (!abstaining && !candidate.isNPP && firstRecording) {
        const char = charLookup.get(candidate.characterId?.toString() ?? "");
        if (char) {
          const winnerVotes = effectiveVotes[candidateId] ?? 0;
          const runnerVotes = rankedVotes.find(([id]) => id !== candidateId)?.[1] ?? 0;
          const officeKey = officeKeyForElectionType(election.electionType, election.countryId);
          const incumbentOffice = char.currentOffice;
          const incumbent =
            !!incumbentOffice &&
            incumbentOffice.type === officeKey &&
            (!("state" in incumbentOffice) || incumbentOffice.state === election.state);
          winnerAnalytics.push({
            accountId: char.userId?.toString(),
            electionId: election._id.toString(),
            electionType: election.electionType,
            partyId: candidate.party,
            seatCount: seats,
            voteSharePct: totalVotesCast > 0 ? (winnerVotes / totalVotesCast) * 100 : 0,
            marginPct:
              totalVotesCast > 0 ? ((winnerVotes - runnerVotes) / totalVotesCast) * 100 : 0,
            incumbent,
            nationId: election.countryId ?? "US",
            turn: currentTurn,
            winnerOrdinal,
          });
          if (!incumbent) {
            officeAnalytics.push({
              officeType: officeKey,
              transitionType: "gained",
              partyId: candidate.party,
              careerStage: (char.careerHistory?.length ?? 0) + 1,
              nationId: election.countryId ?? "US",
            });
          }
          const seatsLabel = isMultiSeat ? ` (${seats} seat${seats > 1 ? "s" : ""})` : "";
          const typeLabel =
            ELECTION_TYPE_SHORT_LABEL[election.electionType] ?? election.electionType;
          winnerNotifInputs.push({
            userId: char.userId,
            type: "general_win",
            title: `Elected — ${typeLabel} (${election.state})`,
            message: `Congratulations! You won the ${typeLabel} general election in ${election.state}${seatsLabel}.`,
            metadata: {
              electionId: election._id.toString(),
              state: election.state,
              electionType: election.electionType,
            },
          });
          try {
            const { resolveUserIdFromCharacter } = await import("@/lib/achievements");
            const { checkElectionWinAchievements } = await import("@/lib/achievements/triggers");
            const candUserId = await resolveUserIdFromCharacter(candidate.characterId);
            if (candUserId) {
              const voteSharePct = totalVotesCast > 0 ? (winnerVotes / totalVotesCast) * 100 : 0;
              const marginPct =
                totalVotesCast > 0 ? ((winnerVotes - runnerVotes) / totalVotesCast) * 100 : 0;
              await checkElectionWinAchievements(
                candUserId,
                candidate.characterId,
                election.electionType,
                { marginPct, voteSharePct }
              );
            }
          } catch (e) {
            logger.error("Turn", "Achievement check failed:", e, {
              electionId: election._id,
              electionType: election.electionType,
              state: election.state,
            });
          }
        }
      }

      // Collect outcome for aggregated news
      newsOutcomes.push({
        electionType: election.electionType,
        state: election.state,
        countryId: election.countryId ?? "US",
        winnerName: candidate.characterName,
        winnerParty: candidate.party,
        isPlayer: !candidate.isNPP,
      });
    }

    await retireClasslessIncumbents(
      db,
      election,
      officeKeyForElectionType(election.electionType, election.countryId),
      classlessToRetire
    );

    await createNotifications(winnerNotifInputs);

    // Scope loser-vacate matching by chamberClass for sangiin so losing a Class 1 race
    // doesn't vacate a Class 2 seat held by the same character.
    const loserOfficeMatch: Record<string, unknown> = {
      "currentOffice.type": election.electionType,
      "currentOffice.state": election.state,
    };
    if (election.electionType === "sangiin" && election.chamberClass) {
      loserOfficeMatch["currentOffice.chamberClass"] = election.chamberClass;
    }

    const loserNppIds: ObjectId[] = [];
    const loserCharIds: ObjectId[] = [];
    const loserCareerOps: Array<{
      updateOne: {
        filter: { _id: ObjectId };
        update: { $push: { careerHistory: CareerEvent } };
      };
    }> = [];
    for (const candidateId of losers) {
      const candidate = candidateMap.get(candidateId);
      if (!candidate) continue;

      if (candidate.isNPP && candidate.nppId) {
        loserNppIds.push(candidate.nppId);
      } else {
        // Vacate office if the loser currently holds this seat
        loserCharIds.push(candidate.characterId);
        // Record the loss in career history (always, regardless of incumbency)
        const lostOffice: OfficeType =
          election.electionType === "sangiin"
            ? { type: "sangiin", state: election.state, chamberClass: election.chamberClass }
            : { type: election.electionType, state: election.state };
        const lossFirstRecording = !careerEventRecorded("lost_election", candidate.characterId);
        if (lossFirstRecording)
          loserCareerOps.push({
            updateOne: {
              filter: { _id: candidate.characterId },
              update: {
                $push: {
                  careerHistory: {
                    type: "lost_election",
                    office: lostOffice,
                    officeLabel: getOfficeLabel(lostOffice, election.countryId),
                    party: candidate.party,
                    partyCountryId: election.countryId,
                    electionId: election._id.toString(),
                    date: now,
                  } as CareerEvent,
                },
              },
            },
          });
        const char = charLookup.get(candidate.characterId?.toString() ?? "");
        if (char && lossFirstRecording) {
          const heldOffice = char.currentOffice;
          if (
            heldOffice?.type ===
              officeKeyForElectionType(election.electionType, election.countryId) &&
            (!("state" in heldOffice) || heldOffice.state === election.state)
          ) {
            officeAnalytics.push({
              officeType: heldOffice.type,
              transitionType: "lost",
              partyId: candidate.party,
              careerStage: char.careerHistory?.length ?? 0,
              nationId: election.countryId ?? "US",
            });
          }
          const typeLabel =
            ELECTION_TYPE_SHORT_LABEL[election.electionType] ?? election.electionType;
          loserNotifInputs.push({
            userId: char.userId,
            type: "general_loss",
            title: `Election Lost — ${typeLabel} (${election.state})`,
            message: `You did not win the ${typeLabel} general election in ${election.state}. Better luck next cycle!`,
            metadata: {
              electionId: election._id.toString(),
              state: election.state,
              electionType: election.electionType,
            },
          });
          if (char.userId) {
            try {
              const { checkElectionLossAchievements } = await import("@/lib/achievements/triggers");
              if (typeof checkElectionLossAchievements === "function") {
                await checkElectionLossAchievements(char.userId, candidate.characterId);
              }
            } catch {
              // Best-effort achievement hook.
            }
          }
        }
      }
    }
    if (loserNppIds.length > 0) {
      await nppsCollection(db).updateMany(
        { _id: { $in: loserNppIds }, ...loserOfficeMatch },
        { $set: { currentOffice: null, updatedAt: now } }
      );
    }
    if (loserCharIds.length > 0) {
      await charactersCollection(db).updateMany(
        { _id: { $in: loserCharIds }, ...loserOfficeMatch },
        { $set: { currentOffice: null, updatedAt: now } }
      );
    }
    if (loserCareerOps.length > 0) {
      await charactersCollection(db).bulkWrite(loserCareerOps, { ordered: false });
    }

    await createNotifications(loserNotifInputs);

    await applyGeneralElectionAftermath({
      canadianRidingResult,
      db,
      election,
      seatsEstimate,
      now,
      currentTurn,
      winners,
      candidateMap,
      prStvResult,
      bgOrdinaryAllocation,
      districted,
      runtimeBlocQuota,
      isMultiSeat,
      losers,
      candidateIds,
      tally,
      isPrStv,
      winnerAnalytics,
      officeAnalytics,
      abstainingCandidates,
    });

    return { resolved: true, newsOutcomes };
  } finally {
    await electionsCollection(db).updateOne(resolutionReleaseFilter(election._id, now), {
      $set: { resolving: false, updatedAt: now },
      $unset: { resolvingAt: "" },
    });
  }
}
