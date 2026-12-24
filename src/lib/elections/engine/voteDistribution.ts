/**
 * Unit-level competitive vote distribution for the election engine.
 *
 * Each electorate unit's share of the turn pool is split among candidates
 * by relative appeal within that unit. Units vote as blocs; higher appeal
 * with a unit yields a larger share of that unit's votes.
 */

import { ideologyReactionVoteWeight } from "@/lib/parties/rules/ideologyReaction";
import {
  homeDivisionMultiplier,
  primaryStateSwing,
  sharpenPrimaryAppeal,
} from "@/lib/elections/primaryRegional/rules";
import type { ElectorateUnit } from "@/lib/demographics/electorateUnit";
import { calcAppeal, approvalScalar } from "@/lib/utils/demographicAppeal";
import { normalizeNPI, normalizeNationalReachPresidentialPrimary } from "@/lib/utils/normalizeNPI";
import { infamyPenaltyMultiplier } from "@/lib/utils/infamy";
import { calcEffectiveFavorability } from "./voteCalculations";
import { splitGroupPoolBySlate, resolveEffectiveCandidatePosition } from "./slateAllocation";
import {
  NPP_GENERAL_WEIGHT_MULTIPLIER,
  PRIMARY_PARTY_FIT_WEIGHT,
  MAX_STATE_ORG_BONUS_PRIMARY,
  MAX_STATE_ORG_BONUS_GENERAL,
  stateOrgBonusFraction,
  HOME_STATE_BONUS_PRIMARY,
  HOME_STATE_BONUS_GENERAL,
  MAX_PARTY_INFLUENCE_BONUS_PRIMARY,
} from "./constants";
import {
  orgVoteWeight,
  regBaselineMultiplier,
  supportMoodMultiplier,
  applyVoteReachFloor,
} from "./electionFormulaFactors";
import type { EnrichedCandidate, DistributeVotesOptions } from "./types";
import { normalizePartyInfluencePresidentialPrimary } from "@/lib/utils/normalizeNPI";
import { effectivePartyInfluenceForPresidentialPrimary } from "@/lib/primaryScore";
import {
  applyFptpSpoilerTransfers,
  shouldApplyFptpSpoiler,
} from "@/lib/elections/rules/spoilerTransfers";
import { unionLabourCandidateMultiplier } from "@/lib/elections/rules/unionMobilization";
import { computeUnionEndorsementUnitMultiplier } from "@/lib/unions/rules/candidateEndorsements";

// ─── Group-level competitive allocation (Phase 1 realism) ───────────────────
//
// Each demographic group contributes to the turn pool proportionally to its
// size. Within each group, candidates split that contribution by relative
// weight. The product is appeal, reach, approval, org, plus Reg resistance,
// seeded baseline, Support mood, NPP penalty, infamy, party-group favorability,
// regime, party-fit, state-org, home-state, and party influence as applicable.
// Groups vote as blocs.
//

export function distributeVotesByGroupLevelAllocation(
  enriched: EnrichedCandidate[],
  effectiveTurnPool: number,
  totalPool: number,
  statePopulation: number,
  electorate: readonly ElectorateUnit[],
  partyOrgByParty: Map<string, number>,
  options?: DistributeVotesOptions
): { votesPerCandidate: Record<string, number>; sharesPct: Record<string, number> } {
  const votesPerCandidate: Record<string, number> = {};
  for (const ec of enriched) votesPerCandidate[ec.candidateId] = 0;

  if (totalPool <= 0) {
    const sharesPct: Record<string, number> = {};
    const n = enriched.length;
    for (const ec of enriched) {
      sharesPct[ec.candidateId] = n > 0 ? Math.round(1000 / n / 10) : 0;
    }
    return { votesPerCandidate, sharesPct };
  }

  for (const unit of electorate) {
    const populationPct = unit.populationPct;
    const demoEP = unit.economicLean;
    const demoSP = unit.socialLean;
    // Live turnout from GOTV/canvassing/suppression overrides the unit's own rate.
    const turnoutPct = options?.liveTurnouts?.[unit.id] ?? unit.turnout;

    const groupContribution = statePopulation * (populationPct / 100) * (turnoutPct / 100);
    const groupShare = groupContribution / totalPool;
    const groupPool = effectiveTurnPool * groupShare;

    const weights: Record<string, number> = {};

    for (const ec of enriched) {
      const rawReach = options?.useNationalInfluenceForReach
        ? ec.nationalInfluence
        : ec.politicalInfluence;
      const reach = applyVoteReachFloor(
        options?.useNationalInfluenceForReach && options?.presidentialPrimaryNationalReach
          ? normalizeNationalReachPresidentialPrimary(rawReach)
          : normalizeNPI(rawReach)
      );
      // Skip party-weighted position averaging for independents -- they have no
      // coalition to pull them toward. Their raw position is all they have, and
      // they already pay INDEPENDENT_VOTE_PENALTY for going solo. Averaging toward
      // a centrist default would double-compensate.
      const { economicLean: posEP, socialLean: posSP } = resolveEffectiveCandidatePosition(
        ec,
        options
      );
      const influenceForAppeal = options?.useNationalInfluenceForReach
        ? ec.nationalInfluence
        : ec.politicalInfluence;
      const rawAppeal = calcAppeal(
        demoEP,
        demoSP,
        posEP,
        posSP,
        influenceForAppeal,
        options?.includeInfluenceInAppeal ?? false,
        ec.partyEcon,
        ec.partySocial
      );
      // Presidential primary: ideology fit counts for more, so a state's
      // primary voters can actually prefer one same-party rival over another
      // (see primaryRegional/rules.ts).
      const appeal = options?.presidentialPrimaryNationalReach
        ? sharpenPrimaryAppeal(rawAppeal)
        : rawAppeal;
      const bucketApproval = ec.bucketApprovals?.[unit.id] ?? 0;
      // State-scoped favourability adjustment (local attacks). Clamped into
      // the same 0..100 band favorability itself lives in, so a stacked
      // attack cannot drive a candidate negative.
      const favDelta = options?.favorabilityDeltaByCandidate?.[ec.candidateId] ?? 0;
      const stateFavorability =
        favDelta === 0 ? ec.favorability : Math.max(0, Math.min(100, ec.favorability + favDelta));
      const effectiveFav = calcEffectiveFavorability(stateFavorability, bucketApproval);
      const approval = approvalScalar(effectiveFav);
      // General elections: Org enters via the diminishing-returns curve
      // (`orgVoteWeight` = normalized state share ^ ORG_WEIGHT_EXPONENT), which
      // softens a dominant party's Org edge while preserving order. It returns
      // neutral `1×` when the state has no Org data at all, and `0` for a party
      // with no presence in a populated state (gate preserved).
      //
      // Primaries are intra-party: every candidate shares the same Org, so a
      // uniform `1×` leaves the within-party split unchanged.
      const org = options?.isGeneralElection ? orgVoteWeight(partyOrgByParty, ec.party) : 1;
      // Support enters as candidate vote mood; Registration resistance stays
      // inside swing-flow switching rather than duplicating a nominal boost.
      // Current-Reg party baseline: concave share^0.5 scalar so low-Reg
      // parties stay small after normalization. Undefined disables the lane;
      // a missing party in an enabled region receives the zero-share floor.
      const regBaseline =
        options?.isGeneralElection && options.regBaselineByParty
          ? regBaselineMultiplier(options.regBaselineByParty.get(ec.party) ?? 0)
          : 1.0;
      const supportMood = options?.isGeneralElection ? supportMoodMultiplier(ec.support) : 1.0;
      // Apply a moderate weight penalty to NPPs when a human player is in the
      // same general election — NPPs should still be competitive but lose their
      // structural advantage over active players. See NPP_GENERAL_WEIGHT_MULTIPLIER.
      const nppPenalty = ec.isNPP && options?.hasPlayerInRace ? NPP_GENERAL_WEIGHT_MULTIPLIER : 1;
      const infamyMult = infamyPenaltyMultiplier(ec.infamy);
      // Per-party demographic favorability bonus (Address-driven). Looked
      // up by candidate's party + current voter group. Each active row's
      // delta contributes additively as a (1 + delta/100) multiplier.
      const pgfBonus = options?.partyGroupFavorabilityByKey?.get(`${ec.party}:${unit.id}`) ?? 0;
      const pgfMult = 1 + pgfBonus / 100;
      // OPS regime multiplier — 1.0 (no-op) for non-OPS countries; for OPS
      // applies the ruling/approved/banned/independent weight from
      // `resolveRegimeMultiplier` (typically 3.0 / 0.375 / 0 / 0). Engine
      // defaults to 1.0 when the enriched record lacks the field (legacy
      // call sites and unit tests that construct fixtures by hand).
      const regimeMult = typeof ec.regimeMult === "number" ? ec.regimeMult : 1.0;
      // L1 — party-fit penalty (primary-only). Penalizes candidates
      // far from their party position uniformly across every group.
      // Collapses to 1.0× when party position is missing (independents
      // in non-party primaries, etc.) so the multiplier never amplifies
      // missing data into a 0× lockout. See PRIMARY_PARTY_FIT_WEIGHT
      // in ./constants.ts for the reference table — the /6 normalizer
      // matches typical within-party Manhattan spreads (Park-style
      // centrist at dist 3 → rawFit=0.5) and clamps at the
      // across-the-party-line distance (dist ≥ 6 → rawFit=0).
      let partyFit = 1;
      if (options?.applyPartyFit && ec.partyEcon != null && ec.partySocial != null) {
        const epDist = Math.abs(ec.charEP - ec.partyEcon);
        const spDist = Math.abs(ec.charSP - ec.partySocial);
        const rawFit = Math.max(0, 1 - (epDist + spDist) / 6);
        partyFit = 1 - PRIMARY_PARTY_FIT_WEIGHT * (1 - rawFit);
      }
      // Regional bases L1 — per-candidate state-org multiplier. Gated only
      // on map presence (not on applyPartyFit) so the general path can
      // populate the same map and pick its own cap via isGeneralElection.
      // Primary cap: MAX_STATE_ORG_BONUS_PRIMARY (0.25). General cap:
      // MAX_STATE_ORG_BONUS_GENERAL (0.15).
      let stateOrgMult = 1;
      if (options?.stateOrgByCandidate) {
        const level = options.stateOrgByCandidate.get(ec.candidateId) ?? 0;
        if (level > 0) {
          const maxBonus = options.isGeneralElection
            ? MAX_STATE_ORG_BONUS_GENERAL
            : MAX_STATE_ORG_BONUS_PRIMARY;
          // Unbounded level, diminishing bonus — see stateOrgBonusFraction.
          stateOrgMult = 1 + stateOrgBonusFraction(level) * maxBonus;
        }
      }
      // Regional bases C — flat home-state bump. Same decoupling: gated on
      // map presence + currentStateId, with the cap picked by path.
      let homeStateMult = 1;
      if (options?.homeStateByCandidate && options.currentStateId) {
        const home = options.homeStateByCandidate.get(ec.candidateId);
        if (home && home === options.currentStateId) {
          homeStateMult =
            1 + (options.isGeneralElection ? HOME_STATE_BONUS_GENERAL : HOME_STATE_BONUS_PRIMARY);
        }
      }
      // Presidential primary regional variation: a fixed per-state swing for
      // this race and a pull across the home census division. Both are 1
      // outside the presidential primary (see primaryRegional/rules.ts).
      const regionalMult = options?.presidentialPrimaryNationalReach
        ? primaryStateSwing(options.primaryRegionalSeed, options.currentStateId, ec.candidateId) *
          homeDivisionMultiplier(
            options.homeStateByCandidate?.get(ec.candidateId),
            options.currentStateId
          )
        : 1;
      // Party influence — presidential primary only. Uses the candidate's
      // raw accumulated party influence (no chair multiplier). Mirrors the
      // snapshot score's party-influence lever.
      let partyInfluenceMult = 1;
      if (options?.presidentialPrimaryNationalReach) {
        const effective = effectivePartyInfluenceForPresidentialPrimary(
          ec.partyInfluence ?? 0,
          ec.partyChairRole ?? null,
          {
            currentStateId: options.currentStateId,
            chairStateIds: ec.stateChairStateIds,
            countryId: options.countryId,
          }
        );
        const normalized = normalizePartyInfluencePresidentialPrimary(effective);
        partyInfluenceMult = 1 + normalized * MAX_PARTY_INFLUENCE_BONUS_PRIMARY;
      }
      // UK manifesto policy-popularity factor. Off by default:
      // when no map is supplied the lookup falls back to 1.0 (no effect).
      const manifestoMult = options?.manifestoMultipliers?.[ec.party]?.[unit.id] ?? 1;
      const ideologyReactionMult = options?.isGeneralElection
        ? ideologyReactionVoteWeight(ec.ideologyReaction, demoEP, demoSP)
        : 1;
      const accountabilityPartyMod = options?.isGeneralElection
        ? (options?.governingAccountabilityModifierByParty?.get(ec.party) ?? 1)
        : 1;
      const accountabilityCandMod = options?.isGeneralElection
        ? (options?.governingAccountabilityModifierByCandidate?.get(ec.candidateId) ?? 1)
        : 1;
      const unfairMapMod = options?.isGeneralElection
        ? (options?.unfairMapBacklashModifierByParty?.get(ec.party) ?? 1)
        : 1;
      const snapLegitimacyMod = options?.isGeneralElection
        ? (options?.snapLegitimacyModifierByParty?.get(ec.party) ?? 1)
        : 1;
      const unionLabourMod = options?.isGeneralElection
        ? unionLabourCandidateMultiplier(options?.stateUnionSignal, posEP)
        : 1;
      const unionEndorsementMod = options?.isGeneralElection
        ? computeUnionEndorsementUnitMultiplier(
            options?.unionEndorsementsByCandidate?.get(ec.candidateId),
            unit.id
          )
        : 1;
      const w = Math.max(
        0,
        appeal *
          reach *
          approval *
          org *
          regBaseline *
          supportMood *
          nppPenalty *
          infamyMult *
          pgfMult *
          regimeMult *
          partyFit *
          stateOrgMult *
          homeStateMult *
          regionalMult *
          partyInfluenceMult *
          manifestoMult *
          ideologyReactionMult *
          accountabilityPartyMod *
          accountabilityCandMod *
          unfairMapMod *
          snapLegitimacyMod *
          unionLabourMod *
          unionEndorsementMod *
          (1 + (ec.targetedAdBonuses?.[unit.id] ?? 0))
      );
      weights[ec.candidateId] = w;
    }

    // Must stay identical to the swing-flow engine so the lanes cannot drift. No-op for primaries and one-candidate-per-party generals.
    const groupSplit = splitGroupPoolBySlate(
      groupPool,
      enriched.map((ec) => {
        const pos = resolveEffectiveCandidatePosition(ec, options);
        return {
          candidateId: ec.candidateId,
          party: ec.party,
          weight: weights[ec.candidateId] ?? 0,
          economicLean: pos.economicLean,
          socialLean: pos.socialLean,
        };
      })
    );
    for (const ec of enriched) {
      votesPerCandidate[ec.candidateId] += groupSplit[ec.candidateId] ?? 0;
    }
  }

  // ── FPTP vote-splitting (spoiler effect) ────────────────────────────────────
  // Only applies in general elections (not primaries) in FPTP states when both
  // third-party and major-party candidates are present in the same race.
  //
  // For each third-party candidate, FPTP_SPOILER_RATE × their own group-level
  // allocation is transferred FROM the ideologically nearest major-party
  // candidate TO the third party.  This models the real-world spoiler / vote-
  // splitting dynamic: a nearby third party bleeds coalition voters from a major
  // party, potentially flipping the seat to the opposing major party.
  //
  // Skipped under RCV and in one-party states (see shouldApplyFptpSpoiler).
  if (options?.isGeneralElection && shouldApplyFptpSpoiler(options)) {
    applyFptpSpoilerTransfers(enriched, votesPerCandidate, partyOrgByParty, options);
  }

  const sharesPct: Record<string, number> = {};
  const totalVotes = Object.values(votesPerCandidate).reduce((s, v) => s + v, 0);
  for (const ec of enriched) {
    sharesPct[ec.candidateId] =
      totalVotes > 0
        ? Math.round((votesPerCandidate[ec.candidateId] / totalVotes) * 1000) / 10
        : Math.round(1000 / enriched.length / 10);
  }

  return { votesPerCandidate, sharesPct };
}
