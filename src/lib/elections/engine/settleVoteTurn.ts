import { hasManifestoCampaign } from "@/lib/elections/manifestos/campaigns";
import { governingManifestoRecordForTurn } from "@/lib/elections/manifestos/deliveryRecord";
import { cumulativeVoteShares } from "@/lib/elections/rules/cumulativeVoteShares";
import { tallyPublicationFilter } from "@/lib/elections/tallyPublication";
import { russianDumaVoteTotals } from "@/lib/countries/ru/rules/assemblyVoteIncrement";
import { russianCouncilVoteTotals } from "@/lib/countries/ru/rules/councilVoteTotals";
import { resolveRussianCouncilBallot } from "@/lib/countries/ru/rules/councilResult";
import { russianPresidentialVoteIncrement } from "@/lib/countries/ru/rules/presidentialVoteIncrement";
import { campaignStrengthLookupKey } from "@/lib/campaigns/suspendEndorseLifecycle";
import { loadRaceCampaignMultiplier } from "@/lib/campaigns/raceCampaignEffects";
import { getStateLean } from "@/lib/utils/demographics";

import type { VoteTurnSnapshot } from "@/lib/db/types/voteTally";
import { ObjectId } from "mongodb";

import { buildGovModifierByParty } from "@/lib/elections/engine/govCoattail";

import { allocateSeats, isMultiSeatElection } from "@/lib/elections/resolution/seatAllocation";

import { resolveHouseIncumbentTenures } from "@/lib/elections/engine/singleSeatIncumbency";

import { accumulateHuBallots } from "@/lib/countries/hu/rules/accumulateBallots2014";
import { allocateHuListTurnVotes } from "@/lib/countries/hu/rules/listBallots2014";
import {
  accumulateJapanBallots,
  allocateJapanListTurnVotes,
} from "@/lib/countries/jp/rules/shugiinBallotMath";
import { buildPresidentialModifierByParty } from "@/lib/elections/engine/presidentialCoattail";

import { getCountryState } from "@/lib/countryState";

import {
  buildMidtermOppositionModifierByParty,
  midtermMultiplierForElection,
  resolveEffectiveGoverningPartyIds,
} from "@/lib/elections/engine/midtermOppositionBoost";
import {
  buildAccountabilityModifierByParty,
  CANDIDATE_IMPEACHMENT_DRAG,
  GOVERNOR_IMPEACHMENT_DRAG,
} from "@/lib/elections/engine/governingAccountability";
import { computeUnfairMapBacklash } from "@/lib/elections/engine/unfairMapBacklash";
import { buildSnapLegitimacyModifierByParty } from "@/lib/elections/rules/snapLegitimacy";
import { unionEndorsementsCollection } from "@/lib/db/repositories/unionEndorsements";
import { unionsCollection } from "@/lib/db/repositories/unions";
import type { UnionCandidateEndorsement } from "@/lib/db/types/union";
import {
  unionApprovalMobilizationMultiplier,
  type UnionEndorsementEffectInput,
} from "@/lib/unions/rules/candidateEndorsements";
import { applyReferendumShift } from "@/lib/elections/engine/economicReferendum";

import {
  resolveElectionManifestoMultipliers,
  deriveGroupLeans,
} from "@/lib/countries/uk/manifesto/electionManifestoResolver";

import { buildCrisisBlameModifierByParty } from "@/lib/elections/engine/crisisBlame";

import { capIncumbentSeatShares } from "@/lib/parties/rules/partyRenewal";
import {
  castRankedBallots,
  mergeRankedBallots,
  countPrStv,
  validateRankedBallots,
} from "@/lib/elections/rules/prStv";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

import { electionVoteTalliesCollection } from "@/lib/db/repositories/electionVoteTallies";
import { campaignsCollection } from "@/lib/db/repositories/campaigns";

import { executiveEndorsementsCollection } from "@/lib/db/repositories/executiveEndorsements";

import type { AccumulateVoteTurnStageContext } from "@/lib/elections/engine/tallyManagement";

export async function settleVoteTurn(context: AccumulateVoteTurnStageContext): Promise<void> {
  // Party renewal bounds the ratchet: past half the seats, no further shield.
  const incumbentSeatShareByParty =
    context.priorSeatShareByParty && context.partyRenewalEnabled
      ? capIncumbentSeatShares(context.priorSeatShareByParty)
      : context.priorSeatShareByParty;

  const presidentialModifierByParty =
    context.isGeneralElection && !context.isOwnHeadOfGovernmentRace
      ? buildPresidentialModifierByParty(context.president ?? null, context.partyIdsInRace)
      : undefined;

  // A stale `electedOfficials.party` value that doesn't match a party actually
  // in the race silently no-ops (empty map → neutral 1.0×).
  const govModifierByParty = context.wantsGovCoattail
    ? buildGovModifierByParty(context.govExecutive ?? null, context.partyIdsInRace)
    : undefined;

  const crisisBlameModifierByParty = context.crisisBlameShifts
    ? buildCrisisBlameModifierByParty(
        context.crisisBlameShifts,
        context.stateId,
        context.partyIdsInRace,
        context.turnNumber
      )
    : undefined;

  const effectiveGoverningPartyIds = resolveEffectiveGoverningPartyIds({
    governingPartyIds: context.governingPartyIds,
    presidentPartyId: context.president?.partyId,
  });

  const midtermOppositionModifierByParty = context.wantsMidtermOppositionBoost
    ? buildMidtermOppositionModifierByParty(
        effectiveGoverningPartyIds,
        context.partyIdsInRace,
        midtermMultiplierForElection(context.election)
      )
    : undefined;

  const governingAccountabilityModifierByParty =
    context.wantsNationalAccountability && context.countryAccountability
      ? buildAccountabilityModifierByParty({
          dragFraction: context.countryAccountability.nationalPartyDrag,
          governingPartyIds: effectiveGoverningPartyIds,
          partyIdsInRace: context.partyIdsInRace,
        })
      : undefined;

  let governingAccountabilityModifierByCandidate: Map<string, number> | undefined;
  if (context.isGeneralElection && context.countryAccountability) {
    const impeachments = context.countryAccountability.activeOrRecentImpeachments;
    if (impeachments.length > 0) {
      const map = new Map<string, number>();
      const govPartyOnBallot =
        context.wantsOwnExecIncumbency &&
        context.govExecutive?.partyId &&
        impeachments.some(
          (imp) =>
            imp.targetOffice === "governor" &&
            imp.state?.toUpperCase() === context.stateId.toUpperCase()
        )
          ? context.govExecutive.partyId
          : null;
      const impeachedChars = new Set(
        impeachments.map((i) => i.targetCharacterId).filter((id): id is string => Boolean(id))
      );
      const impeachedNpps = new Set(
        impeachments.map((i) => i.targetNppId).filter((id): id is string => Boolean(id))
      );
      const candRowById = new Map(context.candidates.map((c) => [c._id.toString(), c]));
      for (const ec of context.enriched) {
        const orig = candRowById.get(ec.candidateId);
        const targetHit =
          impeachedChars.has(ec.characterId) ||
          (orig?.nppId ? impeachedNpps.has(orig.nppId.toString()) : false);
        if (targetHit) {
          map.set(ec.candidateId, 1 - CANDIDATE_IMPEACHMENT_DRAG);
        } else if (govPartyOnBallot && ec.party === govPartyOnBallot) {
          map.set(ec.candidateId, 1 - GOVERNOR_IMPEACHMENT_DRAG);
        }
      }
      if (map.size > 0) governingAccountabilityModifierByCandidate = map;
    }
  }

  const unfairMapBacklashModifierByParty = context.unfairMapInfo
    ? computeUnfairMapBacklash({
        efficiencyGap: context.unfairMapInfo.efficiencyGap,
        ceiling: context.unfairMapInfo.ceiling,
        drawnByParty: context.unfairMapInfo.drawnByParty,
        partyIdsInRace: context.partyIdsInRace,
      })
    : undefined;

  const snapLegitimacyModifierByParty = context.isGeneralElection
    ? buildSnapLegitimacyModifierByParty(context.election.snapLegitimacy)
    : undefined;

  let unionEndorsementsByCandidate: Map<string, UnionEndorsementEffectInput[]> | undefined;
  if (context.isGeneralElection) {
    const unionEndorsementRows = await unionEndorsementsCollection<UnionCandidateEndorsement>(
      context.db
    )
      .find(
        { electionId: context.electionId, kind: "candidate", status: { $ne: "withdrawn" } },
        { projection: { unionId: 1, candidateId: 1, effectDelta: 1, isBackfire: 1 } }
      )
      .toArray()
      .catch(() => []);
    if (unionEndorsementRows.length > 0) {
      const unionIds = [
        ...new Map(
          unionEndorsementRows
            .filter((row) => row.unionId != null)
            .map((row) => [row.unionId.toString(), row.unionId])
        ).values(),
      ];
      const unionDocs =
        unionIds.length > 0
          ? await unionsCollection(context.db)
              .find({ _id: { $in: unionIds } }, { projection: { _id: 1, approval: 1 } })
              .toArray()
              .catch(() => [])
          : [];
      const approvalByUnionId = new Map(unionDocs.map((u) => [u._id.toString(), u.approval]));
      unionEndorsementsByCandidate = new Map();
      for (const row of unionEndorsementRows) {
        const key = row.candidateId.toString();
        const approval = row.unionId ? approvalByUnionId.get(row.unionId.toString()) : undefined;
        const mobilizationMult = unionApprovalMobilizationMultiplier(approval);
        const list = unionEndorsementsByCandidate.get(key) ?? [];
        list.push({
          effectDelta: row.effectDelta * mobilizationMult,
          isBackfire: row.isBackfire,
        });
        unionEndorsementsByCandidate.set(key, list);
      }
    }
  }

  // Approval-modulated incumbency (own regional-executive race only). The
  // governor coattail deliberately skips the executive's own seat; this fills
  // that gap by feeding the sitting governor's approval into the incumbency
  // driver — a shield when popular, a drag when unpopular. The presidential
  // race is excluded: that engine already folds approval into a dedicated
  // `strengthMultiplier`, so routing it here would double-count.
  const incumbentPartyId =
    context.wantsOwnExecIncumbency && context.govExecutive
      ? context.govExecutive.partyId
      : undefined;
  const incumbentApproval =
    context.wantsOwnExecIncumbency && context.govExecutive
      ? context.govExecutive.approval
      : undefined;

  const legislativeIncumbentPartyId = context.legInc ? context.legInc.incumbentPartyId : undefined;
  const legislativeIncumbentTenureTerms = context.legInc ? context.legInc.tenureTerms : undefined;

  // Multi-seat legislative own-race (US House): per-candidate consecutive-term
  // fatigue — a state's House delegation can have several simultaneous
  // incumbents at once (one per party's returning nominee), so this is a map
  // rather than the Senate's single flat-shield party+terms pair. See
  // `resolveHouseIncumbentTenures`'s doc comment in singleSeatIncumbency.ts
  // for why the House needs this different shape.
  let houseIncumbentTenureTermsByCandidateId: Map<string, number> | undefined;
  if (context.isGeneralElection && context.election.electionType === "house") {
    if (context.options?.preload?.houseIncumbentTenuresByElection) {
      houseIncumbentTenureTermsByCandidateId =
        context.options.preload.houseIncumbentTenuresByElection.get(
          context.electionId.toString()
        ) ?? new Map();
    } else {
      const runningIdentityToCandidateId = new Map<string, string>();
      for (const c of context.candidates) {
        const identity = (c.characterId ?? c.nppId)?.toString();
        if (identity) runningIdentityToCandidateId.set(identity, c._id.toString());
      }
      houseIncumbentTenureTermsByCandidateId = await resolveHouseIncumbentTenures(
        context.election,
        runningIdentityToCandidateId,
        context.db
      );
    }
  }

  // Judged on the last finished campaign, never the one being counted now.
  const pledgeRecord =
    context.isGeneralElection &&
    hasManifestoCampaign(context.electionCountryId, context.election.electionType)
      ? await governingManifestoRecordForTurn(
          context.db,
          context.electionCountryId,
          (context.election.endTurn ?? context.turnNumber) - 1,
          context.turnNumber
        )
      : null;
  const manifestoMultipliers = await resolveElectionManifestoMultipliers(context.db, {
    countryId: context.electionCountryId,
    electionId: context.electionId,
    election: context.election,
    isGeneralElection: context.isGeneralElection,
    groups: deriveGroupLeans(context.effElectorate),
    ...(pledgeRecord
      ? { priorDeliveryByParty: { [pledgeRecord.party]: pledgeRecord.delivery } }
      : {}),
  });

  // Runtime one-party flag for the FPTP spoiler gate, so a mid-game conversion
  // takes effect at once (the compile-time config is wrong for converted worlds).
  // The batched path preloads it; the standalone path reads cached countryState.
  const isOnePartyState =
    context.isGeneralElection &&
    (
      context.options?.preload?.enrichmentCountryConfigByElection?.get(
        context.electionId.toString()
      ) ?? (await getCountryState(context.db, context.electionCountryId))
    ).governmentType === "onePartyState";

  const { votesPerCandidate: rawVotesPerCandidate } = (0, context.distributeFn)(
    context.effEnriched,
    context.effEffectiveTurnPool,
    context.effTotalPool,
    context.electorate,
    context.effElectorate,
    context.partyOrgByParty,
    {
      includeInfluenceInAppeal: false,
      useNationalInfluenceForReach: false,
      nationalPresidentialBallot:
        context.isGeneralElection &&
        context.stateId === context.electionCountryId &&
        context.election.electionType === "president",
      votingSystem: context.state.votingSystem ?? "fptp",
      isGeneralElection: context.isGeneralElection,
      isOnePartyState,
      countryId: context.electionCountryId,
      currentStateId: context.stateId,
      parentRegionId: context.state.parentRegionId,
      manifestoMultipliers,
      liveTurnouts: context.effLiveTurnouts, // Pass resolved turnout to vote distribution
      hasPlayerInRace: context.hasPlayerInRace,
      partyGroupFavorabilityByKey: context.effPartyGroupFavorabilityByKey,
      regByParty: context.regByParty,
      regBaselineByParty: context.regBaselineByParty,
      govModifierByParty,
      incumbentSeatShareByParty,
      incumbentPartyId,
      incumbentApproval,
      legislativeIncumbentPartyId,
      legislativeIncumbentTenureTerms,
      houseIncumbentTenureTermsByCandidateId,
      presidentialModifierByParty,
      midtermOppositionModifierByParty,
      crisisBlameModifierByParty,
      governingAccountabilityModifierByParty,
      governingAccountabilityModifierByCandidate,
      unfairMapBacklashModifierByParty,
      snapLegitimacyModifierByParty,
      stateUnionSignal: context.stateUnionSignal,
      unionEndorsementsByCandidate,
    }
  );

  // Economic referendum share shift for Parliamentary coalitions and Regional
  // executive own-races (mirrors presidentialElectionEngine cleanly).
  let votesPerCandidate = rawVotesPerCandidate;
  if (context.wantsParliamentaryReferendum && context.parliamentaryReferendum) {
    const incIds = context.enriched
      .filter((ec) => effectiveGoverningPartyIds.has(ec.party))
      .map((ec) => ec.candidateId);
    votesPerCandidate = applyReferendumShift(
      rawVotesPerCandidate,
      incIds,
      context.parliamentaryReferendum.sharePts
    );
  } else if (
    context.wantsOwnExecIncumbency &&
    context.stateReferendum &&
    context.govExecutive?.partyId
  ) {
    const incIds = context.enriched
      .filter((ec) => ec.party === context.govExecutive!.partyId)
      .map((ec) => ec.candidateId);
    votesPerCandidate = applyReferendumShift(
      rawVotesPerCandidate,
      incIds,
      context.stateReferendum.sharePts
    );
  }

  // Executive-leader endorsements: when the sitting head of government has
  // endorsed a candidate in this race, apply a +1.5% multiplier to that
  // candidate's per-turn vote increment. Mirrors the governor→presidential
  // bonus in presidentialElectionEngine. Cross-race bleed isn't a concern
  // because each `Election` is state-scoped (one race per AZ House district,
  // one race for AZ Senate Class 1, etc.) so the multiplier only touches
  // votes in this specific race's tally.
  const executiveEndorsedCandidateIds =
    context.memo?.executiveEndorsedCandidateIdsByElection?.get(context.electionId.toString()) ??
    new Set(
      (
        await executiveEndorsementsCollection(context.db)
          .find({ electionId: context.electionId, isActive: true })
          .project<{ candidateId: ObjectId }>({ candidateId: 1 })
          .toArray()
      ).map((e) => e.candidateId.toString())
    );
  const EXECUTIVE_ENDORSEMENT_VOTE_BONUS = 1.015;

  // Campaign Ground Game and field offices in this race's region. Keyed by
  // the campaign's candidate (character or NPP id), not the filing row.
  const campaignKeyByCandidateId = new Map(
    context.candidates.map((c) => [c._id.toString(), campaignStrengthLookupKey(c)])
  );
  const campaignMultiplier = await loadRaceCampaignMultiplier(context.db, {
    electionId: context.electionId,
    countryId: context.electionCountryId,
    regionId: context.stateId,
    currentTurn: context.turnNumber,
    isSwingRegion: Math.abs(getStateLean(context.state, context.stateId)) < 0.5,
    memo: context.memo,
  });

  // Start with active increments. Bound Duma ballots then restore counted
  // withdrawals, which remain part of participation and certification.
  const activeCandidateIds = new Set(context.enriched.map((ec) => ec.candidateId));
  let newTotals: Record<string, number> = context.isPrStv ? { ...context.tally.totalVotes } : {};
  const increments: Record<string, number> = {};
  for (const ec of context.enriched) {
    const raw = votesPerCandidate[ec.candidateId] ?? 0;
    const campaignKey = campaignKeyByCandidateId.get(ec.candidateId);
    const multiplier =
      (executiveEndorsedCandidateIds.has(ec.candidateId) ? EXECUTIVE_ENDORSEMENT_VOTE_BONUS : 1.0) *
      (campaignMultiplier && campaignKey ? campaignMultiplier(campaignKey) : 1.0);
    increments[ec.candidateId] = Math.round(raw * multiplier);
    newTotals[ec.candidateId] =
      (context.tally.totalVotes[ec.candidateId] ?? 0) + increments[ec.candidateId];
  }

  const rankedBallots = context.isPrStv
    ? mergeRankedBallots(
        context.tally.rankedBallots!,
        castRankedBallots(context.enriched, increments)
      )
    : undefined;
  if (context.isPrStv) validateRankedBallots(rankedBallots, newTotals);

  if (
    countryHasFeature("ruElections", context.election.countryId) &&
    context.election.russianPresidentialRound
  ) {
    const campaigns = await campaignsCollection(context.db)
      .find(
        { electionId: context.electionId },
        { projection: { candidateId: 1, campaignStrength: 1 } }
      )
      .toArray();
    const strengths = new Map(
      campaigns.map((campaign) => [campaign.candidateId.toString(), campaign.campaignStrength ?? 0])
    );
    const rawVotes = Object.fromEntries(
      context.enriched.map((candidate) => [
        candidate.candidateId,
        newTotals[candidate.candidateId] - (context.tally.totalVotes[candidate.candidateId] ?? 0),
      ])
    );
    const campaignStrength = Object.fromEntries(
      context.candidates.map((candidate) => [
        candidate._id.toString(),
        strengths.get(campaignStrengthLookupKey(candidate)) ?? 0,
      ])
    );
    const increments = russianPresidentialVoteIncrement({
      registeredVoters: context.election.russianPresidentialRound.registeredVoters,
      priorVotes: context.tally.totalVotes,
      rawVotes,
      campaignStrength,
    });
    for (const candidate of context.enriched)
      newTotals[candidate.candidateId] =
        (context.tally.totalVotes[candidate.candidateId] ?? 0) +
        (increments[candidate.candidateId] ?? 0);
  }

  if (context.isBgOrdinary || context.isHuBound || context.isBgFounding || context.isJapanMixed)
    for (const [id, votes] of Object.entries(context.tally.totalVotes)) {
      if (!activeCandidateIds.has(id)) newTotals[id] = votes;
    }
  if (context.isBoundDuma) {
    newTotals = russianDumaVoteTotals({
      registeredVoters: context.election.russianDumaRound!.registeredVoters,
      againstAllVotes: context.tally.russianDumaBallot?.againstAllVotes,
      priorVotes: context.tally.totalVotes,
      rawVotes: Object.fromEntries(
        context.enriched.map((candidate) => [
          candidate.candidateId,
          newTotals[candidate.candidateId] - (context.tally.totalVotes[candidate.candidateId] ?? 0),
        ])
      ),
    });
  }

  if (context.isHuBound || context.isBgFounding) {
    // The shared vote-ledger arithmetic preserves historical cast marks and
    // clamps only the new slice to the frozen registered electorate.
    newTotals = russianDumaVoteTotals({
      registeredVoters: context.huRegisteredVoters!,
      priorVotes: context.tally.totalVotes,
      rawVotes: Object.fromEntries(
        context.enriched.map((candidate) => [
          candidate.candidateId,
          newTotals[candidate.candidateId] - (context.tally.totalVotes[candidate.candidateId] ?? 0),
        ])
      ),
    });
  }
  const filingByCandidateId = new Map(
    context.candidates.map((candidate) => [candidate._id.toString(), candidate])
  );
  const statePartyOrgByParty = new Map(context.statePartyOrgs.map((row) => [row.partyId, row]));
  const huBallots =
    countryHasFeature("huElections", context.electionCountryId) &&
    context.election.electionType === "nationalAssembly" &&
    context.election.hungarianModernAssembly?.ruleVersion === "mixed-2011-v1" &&
    context.preset === "1991-default"
      ? accumulateHuBallots(
          context.stateId,
          context.enriched.map((ec) => {
            const filing = filingByCandidateId.get(ec.candidateId);
            return {
              candidateId: ec.candidateId,
              partyId: ec.party,
              constituencyId: filing?.constituencyId,
              isNPP: filing?.isNPP,
              votes: Math.max(
                0,
                newTotals[ec.candidateId] - (context.tally.totalVotes[ec.candidateId] ?? 0)
              ),
            };
          }),
          allocateHuListTurnVotes(
            Math.round(context.effEffectiveTurnPool),
            [...new Set(context.enriched.map((ec) => ec.party))]
              .filter((partyId) => partyId !== "independent")
              .map((partyId) => {
                const org = statePartyOrgByParty.get(partyId);
                return {
                  partyId,
                  registration: org?.registration,
                  organization: org?.organization,
                };
              })
          ),
          context.tally.huConstituencyVotes,
          context.tally.huListVotes
        )
      : null;
  const japanMixedBallots =
    countryHasFeature("jpElections", context.electionCountryId) &&
    (context.election.electionType === "shugiin" ||
      context.election.electionType === "snap_shugiin") &&
    context.election.japanShugiinRules?.ruleVersion === "mixed-1994-v1" &&
    context.preset === "1991-default"
      ? accumulateJapanBallots({
          regionId: context.stateId,
          candidates: context.enriched.map((candidate) => {
            const filing = filingByCandidateId.get(candidate.candidateId);
            return {
              candidateId: candidate.candidateId,
              partyId: candidate.party,
              constituencyId: filing?.constituencyId,
              isNPP: filing?.isNPP,
              votes: Math.max(
                0,
                newTotals[candidate.candidateId] -
                  (context.tally.totalVotes[candidate.candidateId] ?? 0)
              ),
            };
          }),
          listVoteIncrements: allocateJapanListTurnVotes(
            Math.round(context.effEffectiveTurnPool),
            [...new Set(context.enriched.map((candidate) => candidate.party))]
              .filter((partyId) => partyId !== "independent")
              .map((partyId) => {
                const org = statePartyOrgByParty.get(partyId);
                return {
                  partyId,
                  registration: org?.registration,
                  organization: org?.organization,
                };
              })
          ),
          previousDistricts: context.tally.japanShugiinConstituencyVotes,
          previousLists: context.tally.japanShugiinListVotes,
        })
      : null;
  let councilTotals: ReturnType<typeof russianCouncilVoteTotals> | null = null;
  if (context.isBoundCouncil) {
    const rawVotes = Object.fromEntries(
      context.enriched.map((candidate) => [
        candidate.candidateId,
        newTotals[candidate.candidateId] - (context.tally.totalVotes[candidate.candidateId] ?? 0),
      ])
    );
    const nominationById = new Map(
      context.candidates.map((candidate) => [
        candidate._id.toHexString(),
        candidate.russianCouncilNomination,
      ])
    );
    councilTotals = russianCouncilVoteTotals({
      registeredVoters: context.election.russianCouncilRound!.registeredVoters,
      priorVotes: context.tally.totalVotes,
      ledger: context.tally.russianCouncilBallot,
      rawVotes,
      rawAgainstAllVotes: Object.values(rawVotes).every((count) => count === 0)
        ? Math.max(0, Math.floor(context.effEffectiveTurnPool))
        : 0,
      nominees: context.enriched.map((candidate) => {
        const nomination = nominationById.get(candidate.candidateId);
        if (!nomination) throw new Error("Council voting needs each nominee's frozen registration");
        return {
          id: candidate.candidateId,
          registrationOrder: nomination.registrationOrder,
          economicLean: candidate.charEP,
          socialLean: candidate.charSP,
          favorability: candidate.favorability,
        };
      }),
    });
    newTotals = councilTotals.votes;
  }

  // Project seats with the same allocator used by final resolution.
  const seatsEstimate: Record<string, number> | undefined = (() => {
    if (context.isBgOrdinary || context.isHuBound || context.isBgFounding || context.isJapanMixed)
      return undefined;
    if (councilTotals) {
      const result = resolveRussianCouncilBallot({
        ...councilTotals.ballot,
        invalidated: context.tally.russianCouncilBallot?.invalidated,
      });
      const winners =
        result.outcome === "elected" && result.winnerIds.every((id) => activeCandidateIds.has(id))
          ? new Set(result.winnerIds)
          : new Set<string>();
      return Object.fromEntries(
        context.enriched.map((row) => [row.candidateId, winners.has(row.candidateId) ? 1 : 0])
      );
    }
    const electionType = context.election.electionType as string;
    const totalSeats = context.election.totalSeats as number | undefined;
    if (!totalSeats || !isMultiSeatElection(electionType, totalSeats)) return undefined;
    if (context.isPrStv) {
      if (rankedBallots!.length === 0) return undefined;
      return countPrStv(
        context.enriched.map((c) => c.candidateId),
        totalSeats,
        rankedBallots!
      ).seats;
    }
    const totalVotesCast = context.enriched.reduce(
      (s, ec) => s + (newTotals[ec.candidateId] ?? 0),
      0
    );
    if (totalVotesCast === 0) return undefined;
    const ranked = context.enriched
      .map((candidate) => ({
        id: candidate.candidateId,
        votes: newTotals[candidate.candidateId] ?? 0,
        party: candidate.party,
        isNPP: candidate.isNPP,
      }))
      .sort((a, b) => b.votes - a.votes || a.id.localeCompare(b.id));
    const stateId = context.election.state;
    return allocateSeats(
      electionType,
      stateId,
      totalSeats,
      ranked,
      totalVotesCast,
      stateId ? { [stateId]: totalSeats } : {},
      undefined,
      stateId ? { [stateId]: totalSeats } : {},
      context.election.countryId ?? "US",
      context.election.allocationMethod
    ).seatsEstimate;
  })();

  const nativeRussianTotal = councilTotals
    ? councilTotals.ledger.validBallots
    : (countryHasFeature("ruElections", context.election.countryId) &&
          context.election.russianPresidentialRound) ||
        context.isBoundDuma
      ? Object.values(newTotals).reduce((sum, count) => sum + count, 0) +
        (context.isBoundDuma ? (context.tally.russianDumaBallot?.againstAllVotes ?? 0) : 0)
      : null;
  const snapshot: VoteTurnSnapshot = {
    turn: context.turnNumber,
    ...(context.slicePart ? { slicePart: context.slicePart } : {}),
    recordedAt: context.now,
    cumulativeVotes: { ...newTotals },
    sharesPct: cumulativeVoteShares(newTotals, nativeRussianTotal ?? undefined),
    ...(seatsEstimate ? { seatsEstimate } : {}),
    ...(context.participationSummary ? { participation: context.participationSummary } : {}),
    ...(councilTotals
      ? {
          russianCouncilBallot: {
            registeredVoters: councilTotals.ledger.registeredVoters,
            validBallots: councilTotals.ledger.validBallots,
            againstAllVotes: councilTotals.ledger.againstAllVotes,
          },
        }
      : {}),
  };

  // Sync nominee labels, retaining counted Duma withdrawals for certification.
  const cleanedNames = { ...context.tally.candidateNames };
  const cleanedParties = { ...context.tally.candidateParties };
  for (const key of Object.keys(context.tally.totalVotes)) {
    if (
      !activeCandidateIds.has(key) &&
      !context.isBoundDuma &&
      !context.isBoundCouncil &&
      !context.isBgOrdinary &&
      !context.isHuBound &&
      !context.isJapanMixed &&
      !context.isBgFounding
    ) {
      delete cleanedNames[key];
      delete cleanedParties[key];
    }
  }
  for (const ec of context.enriched) {
    if (!cleanedNames[ec.candidateId]) {
      cleanedNames[ec.candidateId] = ec.characterName;
      cleanedParties[ec.candidateId] = ec.party;
    }
  }

  const tallyUpdate = {
    ...(context.isBgOrdinary || context.isHuBound || context.isBgFounding || context.isJapanMixed
      ? { $unset: { seatsEstimate: "" as const } }
      : {}),
    $set: {
      ...(context.isBgOrdinary ? { bgOrdinaryBallot: true as const } : {}),
      ...(context.isHuBound ? { hungarianAssemblyBallot: true as const } : {}),
      ...(context.isBgFounding ? { bulgarianFoundingBallot: true as const } : {}),
      totalVotes: newTotals,
      ...(huBallots
        ? {
            huConstituencyVotes: huBallots.constituencyVotes,
            huListVotes: huBallots.listVotes,
            huDistrictSlate: huBallots.districtSlate,
          }
        : {}),
      ...(japanMixedBallots
        ? {
            japanShugiinConstituencyVotes: japanMixedBallots.constituencyVotes,
            japanShugiinListVotes: japanMixedBallots.listVotes,
          }
        : {}),
      candidateNames: cleanedNames,
      candidateParties: cleanedParties,
      ...(context.election.allocationMethod === "sntv"
        ? {
            candidateIsNPP: Object.fromEntries(
              context.enriched.map((ec) => [ec.candidateId, Boolean(ec.isNPP)])
            ),
          }
        : {}),
      ...(councilTotals
        ? {
            russianCouncilBallot: {
              ...context.tally.russianCouncilBallot,
              ...councilTotals.ledger,
            },
          }
        : {}),
      ...(context.isBoundDuma
        ? {
            russianDumaBallot: {
              ...context.tally.russianDumaBallot,
              againstAllVotes: context.tally.russianDumaBallot?.againstAllVotes ?? 0,
            },
          }
        : {}),
      ...(seatsEstimate ? { seatsEstimate } : {}),
      ...(context.isPrStv
        ? { rankedBallots, rankedPreferenceModel: "same_party_then_policy_distance_v1" as const }
        : {}),
      updatedAt: context.now,
    },
    $push: { turnSnapshots: snapshot } as never,
  };
  // STV totals and original ballots must commit together, and a concurrent
  // replay must not overwrite another turn's ballot receipt. The rest of a
  // split turn lands only beside that turn's early half.
  const tallyFilter = tallyPublicationFilter({
    electionId: context.electionId,
    totalVotes: context.tally.totalVotes,
    snapshots: context.tally.turnSnapshots,
    turn: context.turnNumber,
    slicePart: context.slicePart,
  });
  if (context.options?.tallyWrites) {
    context.options.tallyWrites.push({ updateOne: { filter: tallyFilter, update: tallyUpdate } });
    return;
  }
  const write = await electionVoteTalliesCollection(context.db).updateOne(tallyFilter, tallyUpdate);
  if (context.isPrStv && write.matchedCount !== 1)
    throw new Error("PR-STV accumulation lost its tally revision; retry from persisted ballots");
}
