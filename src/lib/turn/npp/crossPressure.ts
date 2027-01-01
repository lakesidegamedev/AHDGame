/**
 * Cross-pressure resolver: pure functions deciding how an NPP votes on a
 * federal bill. No DB access, no random.
 *
 * Each vote is the deterministic sum of four signed forces, each clamped to
 * [-100, +100]. Positive pulls FOR, negative AGAINST. Verdict: sum > +5 -> FOR,
 * sum < -5 -> AGAINST, otherwise ABSTAIN.
 *
 * Forces: ideology (NPP ideology aligned to the policy option vector), whip
 * (party + caucus whip, gated by loyalty/stubbornness), district (policy
 * option bucket approvals weighted by home state), donors (donor base
 * multiplied by the same policy alignment as ideology).
 */
import { complianceFromPersonality } from "./complianceRules";
import { europeanIntegrationSupport } from "@/lib/internationalOrganizations/europeanIntegration/rules/partySupport";
import {
  favoursTreaty,
  treatySupport,
} from "@/lib/internationalOrganizations/europeanIntegration/rules/treatyDecisions";
import { applyCabinetWhipPressure } from "@/lib/resetCabinet/rules/gameplay";
import type {
  Bill,
  LegislationPolicyOption,
  LegislationType,
  NPP,
  PolicyProvision,
  StateBill,
  StateDemographics,
} from "@/lib/db/types";
import { getRegionCensusData } from "@/lib/seeds/regionCensusData";
import type { ResetPresetId } from "@/lib/seeds/presetSelector";
import { DOMAIN_BUCKET_AFFINITIES, bucketAffinitiesFor } from "@/lib/bucketAffinities";
import type { PolicyDomain } from "@/lib/policyShiftImpacts";
import { isPolicyProvision } from "@/lib/db/types/legislation";
import { economicSystemReformDirection } from "@/lib/economy/economicSystemReformRules";
import { constitutionalReformAlignment } from "@/lib/constitution/constitutionalReformRules";
import { stimulusChecksIdeologyAlignment } from "@/lib/stimulusChecks/rules";
import { getCountryConfig } from "@/lib/constants/countries";
import { isNewGenerationType } from "@/lib/politicalLegislation/project";
import type { CrossPressureForces } from "@/lib/db/types/nppVotePrediction";

export type CrossPressureVerdict = "for" | "against" | "abstain";

/**
 * Minimal whip-direction shape consumed by the resolver. Callers commonly pass
 * `BillWhip` records here, but synthetic directives work too - the resolver
 * only reads `direction`.
 */
export interface CrossPressureWhipDirective {
  direction: "for" | "against";
  mode?: "soft" | "hard";
  cabinetDiscipline?: number;
  /** NPP engine 7: personal/party trust multiplier in [0.45, 1.55]. Default 1. */
  trustMultiplier?: number;
}

/**
 * Whip data presented to the resolver. The resolver does not look anything up.
 * Call sites resolve the appropriate party whip and pass it as `partyWhip`.
 */
export interface CrossPressureWhipInputs {
  partyWhip: CrossPressureWhipDirective | null;
  /** Reserved for caucus whips. */
  caucusWhip: CrossPressureWhipDirective | null;
  /** True if the bill aligns with one of the NPP's caucus's CORE positions. */
  alignsCorePosition?: boolean;
}

export interface CrossPressureContext {
  /** Resolved by the caller from `bill.legislationTypeId`. */
  legislationType: LegislationType | null;
  /** Resolved by the caller from `npp.homeState`. */
  homeStateDemographics: StateDemographics | null;
  whips: CrossPressureWhipInputs;
  /**
   * Optional per-force multipliers so local bill voting can lean harder on
   * home-region sentiment without duplicating the full federal resolver.
   */
  weights?: Partial<{
    ideology: number;
    whip: number;
    district: number;
    donors: number;
  }>;
  /** NPP engine 7: coordinated ideological party-wing resistance force (negative = against). */
  wingPushback?: number;
  /** World reset preset so district census lookup uses the active era bundle. */
  preset?: string;
  /** Kill switch for affinity-derived district pressure; omitted means enabled (`!== false`). */
  districtPressureEnabled?: boolean;
}

type CrossPressureBill = Pick<Bill, "legislationTypeId" | "effectDirection" | "provisions"> &
  Partial<Pick<Bill, "currentChamber">> &
  Partial<Pick<StateBill, "stateId">>;

// Narrow dead zone: only near-tied cross-pressure produces abstain.
const VERDICT_THRESHOLD = 5;

/** Clamp `n` into [-100, 100]. */
function clamp100(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (n > 100) return 100;
  if (n < -100) return -100;
  return n;
}

/** Resolve the bill's primary policy provision, if any. */
function findPolicyProvision(bill: CrossPressureBill): PolicyProvision | null {
  const provisions = bill.provisions ?? [];
  for (const provision of provisions) {
    if (isPolicyProvision(provision)) return provision;
  }

  // Legacy bills may have legislationTypeId/effectDirection at the top level
  // without an explicit provisions array.
  if (bill.legislationTypeId && bill.effectDirection != null) {
    return {
      legislationTypeId: bill.legislationTypeId,
      policyOptionId: undefined,
      effectDirection: bill.effectDirection,
    };
  }
  return null;
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function findPolicyOption(
  provision: PolicyProvision,
  legislationType: LegislationType | null
): LegislationPolicyOption | null {
  const options = legislationType?.policyOptions ?? [];
  if (!provision.policyOptionId) return null;
  return options.find((option) => option.id === provision.policyOptionId) ?? null;
}

function vectorFromProvision(
  provision: PolicyProvision,
  legislationType: LegislationType | null
): { economic: number; social: number } | null {
  const provisionEconomic = finiteNumber(provision.economic) ? provision.economic : undefined;
  const provisionSocial = finiteNumber(provision.social) ? provision.social : undefined;

  if (
    provisionEconomic !== undefined &&
    provisionSocial !== undefined &&
    (provisionEconomic !== 0 || provisionSocial !== 0)
  ) {
    return { economic: provisionEconomic, social: provisionSocial };
  }

  const option = findPolicyOption(provision, legislationType);
  if (option && (option.economic !== 0 || option.social !== 0)) {
    return { economic: option.economic, social: option.social };
  }

  // Last structured fallback: infer the policy vector from options that move
  // the same underlying metric in the same direction. This is intentionally
  // weaker than a selected policyOptionId, but avoids treating metric direction
  // itself as a left/right signal.
  const sameDirection = (legislationType?.policyOptions ?? []).filter((candidate) => {
    return (
      candidate.effectDirection === provision.effectDirection &&
      (candidate.economic !== 0 || candidate.social !== 0)
    );
  });
  if (sameDirection.length === 0) return null;

  return {
    economic:
      sameDirection.reduce((sum, candidate) => sum + candidate.economic, 0) / sameDirection.length,
    social:
      sameDirection.reduce((sum, candidate) => sum + candidate.social, 0) / sameDirection.length,
  };
}

function alignmentFromPolicyVector(npp: NPP, vector: { economic: number; social: number }): number {
  const magnitude = Math.hypot(vector.economic, vector.social);
  if (magnitude === 0) return 0;

  const economic = npp.policies?.economic ?? 0;
  const social = npp.policies?.social ?? 0;
  const projection = (economic * vector.economic + social * vector.social) / magnitude;
  return Math.max(-1, Math.min(1, projection / 5));
}

function computePolicyAlignment(
  npp: NPP,
  bill: CrossPressureBill,
  legislationType: LegislationType | null
): number | null {
  const provision = findPolicyProvision(bill);
  if (!provision) return null;

  const vector = vectorFromProvision(provision, legislationType);
  if (vector) return alignmentFromPolicyVector(npp, vector);
  if (provision.effectDirection === 0) return 0;

  const domainStance = npp.policies?.domainPositions?.[provision.legislationTypeId];
  if (typeof domainStance === "number") {
    return Math.max(-1, Math.min(1, (domainStance / 5) * provision.effectDirection));
  }

  // New-generation bills skip the inverted-polarity legacy fallback:
  // no vector and no domain stance means alignment 0, so NPPs decide
  // them on non-ideological heuristics (party line, sponsor, whip pressure).
  if (isNewGenerationType(legislationType)) {
    return 0;
  }

  // Legacy fallback for old bills that only stored effectDirection. Under the
  // old convention, positive direction generally meant the leftward branch, so
  // invert economic because economic -5 is left and +5 is right.
  const economic = npp.policies?.economic ?? 0;
  return Math.max(-1, Math.min(1, (-economic / 5) * provision.effectDirection));
}

/**
 * Ideology force based on policy-vector alignment.
 *
 * `effectDirection` is a metric direction, not an ideology direction. Modern
 * bills therefore use provision/option `economic` and `social` vectors first.
 */
export function computeIdeologyForce(
  npp: NPP,
  bill: CrossPressureBill,
  legislationType: LegislationType | null = null
): number {
  const european = bill.provisions?.find(
    (provision) => provision.type === "european_treaty" || provision.type === "euro_adoption"
  );
  if (european) {
    const policy = {
      economic: npp.policies?.economic ?? 0,
      social: npp.policies?.social ?? 0,
    };
    if (european.type !== "european_treaty") return europeanIntegrationSupport(policy);
    const support = clamp100(treatySupport(european.treaty, policy));
    return favoursTreaty(european.action) ? support : -support;
  }
  // Economic system reform: a market-right legislator backs liberalization and
  // a command-left one backs the plan, in proportion to how far the law moves.
  const economicReform = bill.provisions?.find(
    (provision) => provision.type === "economic_system_reform"
  );
  if (economicReform) {
    const economic = npp.policies?.economic ?? 0;
    const direction = economicSystemReformDirection(economicReform.target);
    return clamp100(Math.max(-1, Math.min(1, (economic / 5) * direction)) * 100);
  }
  const constitutionalReform = bill.provisions?.find(
    (provision) => provision.type === "constitutional_reform"
  );
  if (constitutionalReform) {
    const social = npp.policies?.social ?? 0;
    const currentSystem =
      constitutionalReform.fromGovernmentType ??
      (npp.countryId ? getCountryConfig(npp.countryId)?.governmentType : undefined);
    // A public that wants the last change undone moves every legislator a little.
    const publicPull = (constitutionalReform.reversalSupport ?? 0) * 0.5;
    return clamp100(
      (constitutionalReformAlignment(
        social,
        currentSystem,
        constitutionalReform.targetGovernmentType
      ) +
        publicPull) *
        100
    );
  }
  const stimulusChecks = bill.provisions?.find((provision) => provision.type === "stimulus_checks");
  if (stimulusChecks) {
    return clamp100(
      stimulusChecksIdeologyAlignment(npp.policies?.economic ?? 0, stimulusChecks.gdpPercent)
    );
  }
  const alignment = computePolicyAlignment(npp, bill, legislationType);
  if (alignment == null) return 0;
  return clamp100(alignment * 100);
}

/**
 * Compliance gate - how strongly the NPP responds to whips. Mirrors the
 * existing personality model: loyal NPPs follow the whip, stubborn NPPs resist.
 */
export function complianceMultiplier(npp: Pick<NPP, "personality">): number {
  return complianceFromPersonality(
    npp.personality?.loyalty ?? 50,
    npp.personality?.stubbornness ?? 50
  );
}

const PARTY_WHIP_BASE_BY_MODE = { hard: 60, soft: 30 } as const;
const CAUCUS_WHIP_BASE_BY_MODE = { hard: 80, soft: 40, free: 0 } as const;
const CORE_POSITION_BONUS = 20;

/**
 * Baseline magnitude for the party-line default before compliance scaling.
 * Chosen to be softer than a soft whip (30 × compliance) so an explicit
 * whip always dominates, but large enough to break zero-force ties.
 */
const PARTY_LINE_BIAS_BASE = 20;

/**
 * Whip force: directional pull from the active party + caucus whips, gated by
 * the NPP's personality compliance.
 */
export function computeWhipForce(npp: NPP, whips: CrossPressureWhipInputs): number {
  let raw = 0;
  if (whips.partyWhip) {
    const mode = whips.partyWhip.mode ?? "hard";
    const trustScale =
      typeof whips.partyWhip.trustMultiplier === "number" &&
      Number.isFinite(whips.partyWhip.trustMultiplier)
        ? whips.partyWhip.trustMultiplier
        : 1;
    const magnitude =
      applyCabinetWhipPressure(PARTY_WHIP_BASE_BY_MODE[mode], whips.partyWhip.cabinetDiscipline) *
      trustScale;
    raw += whips.partyWhip.direction === "for" ? magnitude : -magnitude;
  }
  if (whips.caucusWhip) {
    const mag = CAUCUS_WHIP_BASE_BY_MODE.soft;
    raw += whips.caucusWhip.direction === "for" ? mag : -mag;
    if (whips.alignsCorePosition) {
      raw += whips.caucusWhip.direction === "for" ? CORE_POSITION_BONUS : -CORE_POSITION_BONUS;
    }
  }
  if (raw === 0) return 0;
  return clamp100(raw * complianceMultiplier(npp));
}

/**
 * Party-line default force: when an NPP is in the same party as the bill
 * sponsor and no explicit whip is set, co-partisan legislators lean FOR by
 * default. Scaled by the compliance multiplier so low-loyalty/high-stubbornness
 * NPPs feel it less. Returns 0 for opposition or unaffiliated NPPs.
 *
 * Call sites should only apply this when `applicableWhip === null` to avoid
 * double-counting alongside an explicit party whip.
 */
export function computePartyLineForce(
  npp: Pick<NPP, "party" | "personality">,
  sponsorParty: string | undefined
): number {
  if (!sponsorParty || !npp.party || npp.party !== sponsorParty) return 0;
  return PARTY_LINE_BIAS_BASE * complianceMultiplier(npp);
}

/**
 * Calibration scale converting a state's census-weighted bucket affinity dot
 * product times normalized option ideology (`[-1, 1]`) onto the cross-pressure
 * vote scale. Tuned so typical Wave 1 bills pull roughly +/-2 to +/-10 (breaking
 * close ties without overriding strong ideology or hard whips).
 */
export const DISTRICT_AFFINITY_SCALE = 1.5;

/** Hard cap on affinity-derived district pressure before caller force weights. */
export const DISTRICT_DERIVED_MAX = 22;

/**
 * Wave 1 raw `policyDomain` values mapped explicitly onto affinity-table domains.
 * `agriculture` and `technology` are intentionally excluded because several
 * country tables (US, CN, DE, IE, JP) are empty, and unknown/Wave-2 domains
 * return `null` instead of falling back to `"economic"`.
 */
const DISTRICT_PRESSURE_WAVE1_DOMAIN_MAP: Record<string, PolicyDomain> = {
  education: "education",
  defense: "defense",
  economy: "economic",
  economic: "economic",
  environment: "environment",
  healthcare: "healthcare",
  tax: "tax",
  infrastructure: "infrastructure",
};

/** Resolve a legislation type's raw `policyDomain` to a Wave 1 affinity domain, or `null`. */
export function resolveDistrictPressureDomain(policyDomain?: string): PolicyDomain | null {
  if (!policyDomain) return null;
  return DISTRICT_PRESSURE_WAVE1_DOMAIN_MAP[policyDomain] ?? null;
}

/**
 * Share of the state's electorate in each `dim:bucket`, from the region census.
 * Each dimension sums to 1, so shares are divided by the dimension count to
 * keep the total mass at 1. Ideology and the authored `positions` table are not cell dimensions and are skipped.
 */
function censusBucketShares(
  state: Pick<StateDemographics, "_id" | "countryId">,
  preset?: string
): Record<string, number> | null {
  const census = getRegionCensusData(
    state.countryId,
    state._id,
    preset as ResetPresetId | undefined
  ) as Record<string, Record<string, unknown>> | null;
  if (!census) return null;
  const dims = Object.entries(census).filter(
    (entry): entry is [string, Record<string, number>] =>
      entry[0] !== "ideology" && Object.values(entry[1]).every((v) => typeof v === "number")
  );
  if (dims.length === 0) return null;
  const shares: Record<string, number> = {};
  for (const [dim, buckets] of dims) {
    const total = Object.values(buckets).reduce((sum, v) => sum + (v > 0 ? v : 0), 0);
    if (total <= 0) continue;
    for (const [bucket, v] of Object.entries(buckets)) {
      if (v > 0) shares[`${dim}:${bucket}`] = v / total / dims.length;
    }
  }
  return shares;
}

/**
 * District force: population-weighted approval of the bill's selected policy
 * option across the buckets present in the NPP's home state.
 *
 * Uses explicit numeric `option.bucketApprovals` when present. Otherwise, when
 * `derivedEnabled !== false`, derives a bounded signal from the country's own
 * Layer-1 census bucket affinity table for Wave 1 policy domains.
 */
export function computeDistrictForce(
  bill: CrossPressureBill,
  legislationType: LegislationType | null,
  homeStateDemographics: StateDemographics | null,
  options?: { preset?: string; derivedEnabled?: boolean }
): number {
  if (!legislationType || !homeStateDemographics) return 0;
  const provision = findPolicyProvision(bill);
  if (!provision || !provision.policyOptionId) return 0;

  const option = legislationType.policyOptions?.find((o) => o.id === provision.policyOptionId);
  if (!option) return 0;

  const approvals = option.bucketApprovals;
  const hasExplicitApprovals =
    approvals != null &&
    Object.values(approvals).some((v) => typeof v === "number" && Number.isFinite(v));

  if (hasExplicitApprovals && approvals) {
    const bucketShare = censusBucketShares(homeStateDemographics, options?.preset);
    if (!bucketShare) return 0;
    let weighted = 0;
    for (const [bucket, approval] of Object.entries(approvals)) {
      if (typeof approval !== "number" || !Number.isFinite(approval)) continue;
      weighted += (bucketShare[bucket] ?? 0) * approval;
    }
    return clamp100(weighted);
  }

  if (options?.derivedEnabled === false) return 0;

  const countryId = homeStateDemographics.countryId;
  // Require a dedicated affinity table for the country; never borrow the US
  // demographic weights for another country's census buckets.
  if (!countryId || !(countryId in DOMAIN_BUCKET_AFFINITIES)) return 0;

  const domain = resolveDistrictPressureDomain(legislationType.policyDomain);
  if (!domain) return 0;

  const economic =
    typeof option.economic === "number" && Number.isFinite(option.economic) ? option.economic : 0;
  const social =
    typeof option.social === "number" && Number.isFinite(option.social) ? option.social : 0;
  const combinedScore = economic + social;
  if (combinedScore === 0) return 0;
  const optionRightward = Math.max(-1, Math.min(1, combinedScore / 5));

  const affinities = bucketAffinitiesFor(countryId, domain);
  const bucketShare = censusBucketShares(homeStateDemographics, options?.preset);
  if (!bucketShare) return 0;

  let weighted = 0;
  for (const [bucket, affinity] of Object.entries(affinities)) {
    if (typeof affinity !== "number" || !Number.isFinite(affinity) || affinity === 0) continue;
    weighted += (bucketShare[bucket] ?? 0) * affinity;
  }
  const scaled = weighted * optionRightward * DISTRICT_AFFINITY_SCALE;
  return Math.max(-DISTRICT_DERIVED_MAX, Math.min(DISTRICT_DERIVED_MAX, scaled));
}

/**
 * Donors force + narrative label. Donors follow the same policy alignment as
 * ideology, scaled by donorBaseLevel (0..5).
 */
export function computeDonorsForce(
  npp: NPP,
  bill: CrossPressureBill,
  legislationType: LegislationType | null = null
): { force: number; label: string } {
  const donorLevel = Math.max(0, Math.min(5, npp.donorBaseLevel ?? 0));
  if (donorLevel === 0) {
    return { force: 0, label: "No donor base - donors silent on this vote" };
  }

  const provision = findPolicyProvision(bill);
  if (!provision) {
    return { force: 0, label: `L${donorLevel} donor base - bill is not policy-coded` };
  }

  const alignment = computePolicyAlignment(npp, bill, legislationType);
  if (alignment == null || alignment === 0) {
    return {
      force: 0,
      label: `L${donorLevel} donor base - no clear policy alignment on this issue`,
    };
  }

  const force = clamp100((donorLevel / 5) * alignment * 100);
  if (Math.abs(force) < 5) {
    return {
      force,
      label: `L${donorLevel} donors split - NPP's stance only weakly aligns with bill`,
    };
  }
  if (force > 0) {
    return {
      force,
      label: `L${donorLevel} donor base - stance aligns with bill - donors push FOR`,
    };
  }
  return {
    force,
    label: `L${donorLevel} donor base - stance opposes bill - donors push AGAINST`,
  };
}

/**
 * Compose all four forces. Pure: no DB access, no random. Returns the force
 * vector + the donors narrative label. Verdict is computed via
 * `verdictFromForces`.
 */
export function computeCrossPressureForces(
  npp: NPP,
  bill: CrossPressureBill,
  ctx: CrossPressureContext
): { forces: CrossPressureForces; donorsLabel: string } {
  const weights = {
    ideology: ctx.weights?.ideology ?? 1,
    whip: ctx.weights?.whip ?? 1,
    district: ctx.weights?.district ?? 1,
    donors: ctx.weights?.donors ?? 1,
  };
  const ideology = clamp100(
    computeIdeologyForce(npp, bill, ctx.legislationType) * weights.ideology +
      (ctx.wingPushback ?? 0)
  );
  const whip = clamp100(computeWhipForce(npp, ctx.whips) * weights.whip);
  const district = clamp100(
    computeDistrictForce(bill, ctx.legislationType, ctx.homeStateDemographics, {
      preset: ctx.preset,
      derivedEnabled: ctx.districtPressureEnabled,
    }) * weights.district
  );
  const donorsResult = computeDonorsForce(npp, bill, ctx.legislationType);
  return {
    forces: {
      ideology,
      whip,
      district,
      donors: clamp100(donorsResult.force * weights.donors),
    },
    donorsLabel: donorsResult.label,
  };
}

/**
 * Threshold rule: |sum| <= 5 -> ABSTAIN; otherwise the sign of the sum decides.
 */
export function verdictFromForces(forces: CrossPressureForces): CrossPressureVerdict {
  const sum =
    forces.ideology + forces.whip + forces.district + forces.donors + (forces.lobbying ?? 0);
  if (sum > VERDICT_THRESHOLD) return "for";
  if (sum < -VERDICT_THRESHOLD) return "against";
  return "abstain";
}
