/**
 * selectNppBill — pure, deterministic bill-type selection for autonomous NPP sponsorship (SP2).
 *
 * Given a candidate set of legislation types, the NPP's policy positions, and the
 * current country macro/metric conditions, picks the best legislation type and a
 * matching policy option. No random: tie-break by _id string comparison.
 */

import type { LegislationType, LegislationPolicyOption } from "@/lib/db/types/legislation";
import type { NPP } from "@/lib/db/types/npp";
import type { GoverningAgendaItem } from "./governingAgenda";
import {
  NPP_SPONSOR_PLATFORM_WEIGHT,
  NPP_SPONSOR_URGENCY_WEIGHT,
  NPP_SPONSOR_AGENDA_WEIGHT,
  NPP_SPONSOR_FISCAL_WEIGHT,
  NPP_SPONSOR_GOAL_WEIGHT,
} from "./constants";
import {
  DEFAULT_NPP_BEHAVIOR_POLICY,
  narrowCandidateSlate,
  type NppBehaviorPolicy,
} from "@/lib/singleplayerDifficulty/rules/behavior";
import { taxIncreaseEconomicDirection } from "@/lib/resetLegislation/rules/taxPosition";
import { canonicalizeLegislationTypeId } from "@/lib/legislationTypeAliases";

// ── Urgency signal: macro + metrics → domain urgency map ──────────────────────

/**
 * Domains that fiscal-tightening legislation belongs to. When inflation is hot,
 * legislation in these domains is urgent (positive direction to tighten).
 */
const FISCAL_TIGHTENING_DOMAINS = new Set([
  "fiscal",
  "fiscal_policy",
  "taxation",
  // The pipeline's actual tax policyDomain (CATEGORY_TO_POLICY_DOMAINS.tax and
  // every projected political tax slider) — the canonical fiscal lever; its
  // absence left tax bills outside the fiscal-stance steer.
  "tax",
  "budget",
  "spending",
  "monetary",
  "debt",
]);

/**
 * Metric → agenda-domain vocabulary, keyed `[category][metricId]`. A metric
 * below 40 (0–100 scale) triggers urgency in its mapped domain. Exported so the
 * governing brain (ministerial governance, agenda) maps cabinet/position metrics
 * to the same domain set the agenda and bill selection speak.
 */
export const METRIC_TO_DOMAIN: Record<string, Record<string, string>> = {
  economic: {
    unemploymentRate: "employment",
    gdpGrowth: "economic_growth",
    medianIncome: "income_inequality",
    povertyRate: "poverty",
    smallBusinessFormation: "economic_growth",
  },
  education: {
    testPerformance: "education",
    educationSpending: "education",
    literacyRate: "education",
    workforceSkill: "workforce",
  },
  healthcare: {
    healthcareAccess: "healthcare",
    infantMortality: "healthcare",
    lifeExpectancy: "healthcare",
  },
  infrastructure: {
    transportQuality: "infrastructure",
    energyAccess: "infrastructure",
  },
  publicSafety: {
    crimeRate: "public_safety",
    policePresence: "public_safety",
  },
  environment: {
    airQuality: "environment",
    carbonEmissions: "environment",
  },
  social: {
    socialMobility: "social_mobility",
    trustInstitutions: "governance",
  },
  governance: {
    corruptionIndex: "governance",
    ruleOfLaw: "governance",
  },
};

/** Metric value (0-100) below which a domain reads as weak (urgency to raise). */
const WEAK_METRIC_THRESHOLD = 40;
/**
 * Metric value (0-100) at/above which a domain reads as comfortably strong -
 * urgency to *lower* (ease off, the domain has room to give something back).
 * The 40-75 band is deliberately inert: "fine, leave it" takes no position.
 */
const STRONG_METRIC_THRESHOLD = 75;

export interface ConditionsSignal {
  /** Inflation rate (%). High inflation → fiscal tightening urgency. */
  inflationRate?: number;
  /** Threshold above which inflation is considered "hot" (default 4.0%). */
  inflationHotThreshold?: number;
  /**
   * Weak metrics by domain: domain string → urgency score in [0, 1].
   * A domain mapped here gets urgency proportional to its score.
   */
  weakDomains?: Record<string, number>;
  /**
   * Comfortably-strong metrics by domain: domain string → comfort score in
   * [0, 1]. A domain mapped here has room to ease off - it feeds the
   * governing agenda's "lower" direction the mirror way weakDomains feeds
   * "raise" (see `computeGoverningAgenda`).
   */
  strongDomains?: Record<string, number>;
}

/**
 * Build a ConditionsSignal from a raw stateMetrics doc and the inflation rate
 * from the federal budget. Exported so the phase can call this once per country.
 */
export function buildConditionsSignal(params: {
  inflationRate: number | undefined;
  /** Raw stateMetrics document (national-scope doc). */
  stateMetrics: Record<string, unknown> | null | undefined;
}): ConditionsSignal {
  const inflationRate = params.inflationRate;
  const weakDomains: Record<string, number> = {};
  const strongDomains: Record<string, number> = {};

  const metrics = params.stateMetrics ?? {};
  for (const [category, metricMap] of Object.entries(METRIC_TO_DOMAIN)) {
    const categoryDoc = metrics[category];
    if (!categoryDoc || typeof categoryDoc !== "object") continue;
    for (const [metricId, domain] of Object.entries(metricMap)) {
      const mv: unknown = Reflect.get(categoryDoc, metricId);
      if (mv == null) continue;
      // Support StateMetricValue shape {value} or a raw number
      const raw = typeof mv === "object" && "value" in mv ? mv.value : mv;
      if (typeof raw !== "number" || !Number.isFinite(raw)) continue;
      // Treat low values as weak. Use linear scale to derive urgency.
      if (raw < WEAK_METRIC_THRESHOLD) {
        const urgency = Math.max(0, (WEAK_METRIC_THRESHOLD - raw) / WEAK_METRIC_THRESHOLD); // 0..1
        const existing = weakDomains[domain] ?? 0;
        if (urgency > existing) weakDomains[domain] = urgency;
      } else if (raw >= STRONG_METRIC_THRESHOLD) {
        const comfort = Math.min(
          1,
          (raw - STRONG_METRIC_THRESHOLD) / (100 - STRONG_METRIC_THRESHOLD)
        );
        const existing = strongDomains[domain] ?? 0;
        if (comfort > existing) strongDomains[domain] = comfort;
      }
    }
  }

  return { inflationRate, weakDomains, strongDomains };
}

// ── Platform fit ──────────────────────────────────────────────────────────────

/**
 * Score how well a legislation type + policy option align with the NPP's own
 * policy positions. Returns [0, 1], 1 = exact match, 0 = furthest apart on
 * the -5..5 plane.
 *
 * Must be magnitude-aware nearest-point (Euclidean distance), NOT a
 * direction-only projection. A direction-only score normalizes away the
 * option's magnitude, so every option sharing the NPP's sign scores identically
 * and every option ties when the NPP is neutral on the varying axis. The
 * deterministic first-wins tie-break then picks whichever option was seeded
 * earliest, which for weakest-to-strongest ladders is the extreme "abolish it"
 * end.
 *
 * Distance still lets a genuinely extreme NPP match an extreme option; a
 * neutral or weakly-leaning NPP is pulled to the moderate/status-quo option.
 */
function platformFitForOption(npp: NPP, option: LegislationPolicyOption): number {
  const economic = npp.policies?.economic ?? 0;
  const social = npp.policies?.social ?? 0;

  const distance = Math.hypot(economic - option.economic, social - option.social);
  // Both axes are conventionally -5..5 (see LegislationPolicyOption docs), so
  // the two furthest points on the plane are 10 apart per axis.
  const maxDistance = 10 * Math.SQRT2;
  return Math.max(0, 1 - distance / maxDistance);
}

/**
 * Normalized key for a country/type/option combination already present in an
 * active bill. The legislation-type half is canonicalized so legacy/renamed
 * type ids match the same in-flight provision `checkDuplicateProvisions`
 * rejects at propose time; the option half is the raw policyOptionId, which
 * that same guard compares verbatim.
 */
export function activeProposalKey(legislationTypeId: string, policyOptionId: string): string {
  return `${canonicalizeLegislationTypeId(legislationTypeId) ?? legislationTypeId}:${policyOptionId}`;
}

/**
 * True when this type/option combination is already carried by an active bill
 * and would be rejected as a duplicate provision at propose time.
 */
function isActiveDuplicate(
  legislationTypeId: string,
  policyOptionId: string,
  activeProposalKeys: ReadonlySet<string> | undefined
): boolean {
  if (!activeProposalKeys || activeProposalKeys.size === 0) return false;
  return activeProposalKeys.has(activeProposalKey(legislationTypeId, policyOptionId));
}

/**
 * Best platform-fit score across the given policy options.
 * Also returns the best-fit option (for use in the bill provision).
 */
function bestPlatformFit(
  npp: NPP,
  options: LegislationPolicyOption[]
): { score: number; option: LegislationPolicyOption | null } {
  if (options.length === 0) return { score: 0.5, option: null };

  let bestScore = -Infinity;
  let bestOpt: LegislationPolicyOption | null = null;
  for (const opt of options) {
    const score = platformFitForOption(npp, opt);
    if (score > bestScore) {
      bestScore = score;
      bestOpt = opt;
    }
  }
  return { score: bestScore, option: bestOpt };
}

// ── Urgency fit ───────────────────────────────────────────────────────────────

/**
 * Compute an urgency score for a legislation type given the country conditions.
 * Returns [0, 1].
 *
 * - If inflation is hot and the legislation type domain is in FISCAL_TIGHTENING_DOMAINS,
 *   urgency is proportional to how much inflation exceeds the threshold.
 * - If the legislation type's domain appears in weakDomains, the urgency is that score.
 */
function urgencyForType(legType: LegislationType, signal: ConditionsSignal): number {
  const domain = legType.policyDomain?.toLowerCase() ?? "";
  const inflationRate = signal.inflationRate ?? 0;
  const threshold = signal.inflationHotThreshold ?? 4.0;
  const weakDomains = signal.weakDomains ?? {};

  let urgency = 0;

  // Fiscal-tightening domains are urgent when inflation is hot
  if (FISCAL_TIGHTENING_DOMAINS.has(domain) && inflationRate > threshold) {
    const gap = inflationRate - threshold;
    // Up to 10% above threshold → urgency 1.0; linear ramp
    urgency = Math.max(urgency, Math.min(1, gap / 10));
  }

  // Metric-based domain urgency
  const domainUrgency = weakDomains[domain] ?? 0;
  urgency = Math.max(urgency, domainUrgency);

  return urgency;
}

/**
 * Pick the policy option whose effectDirection best matches the urgency sign.
 * - For fiscal-tightening urgency (positive): prefer effectDirection = +1 (tighten)
 * - For metric weakness (need improvement): prefer effectDirection = +1 (increase metric)
 * - If no urgency, defer to the platform-fit best option.
 *
 * Falls back to the highest platform-fit option when no directional match exists.
 */
function urgencyDirectedOption(
  npp: NPP,
  legType: LegislationType,
  signal: ConditionsSignal,
  /** Pre-filtered to the valid (non-enacted, non-duplicate) options. */
  validOptions?: LegislationPolicyOption[]
): LegislationPolicyOption | null {
  const options = validOptions ?? legType.policyOptions ?? [];
  if (options.length === 0) return null;

  const inflationRate = signal.inflationRate ?? 0;
  const threshold = signal.inflationHotThreshold ?? 4.0;
  const domain = legType.policyDomain?.toLowerCase() ?? "";
  const weakDomains = signal.weakDomains ?? {};

  // Determine preferred direction based on urgency type
  let preferredDirection: number | null = null;
  if (FISCAL_TIGHTENING_DOMAINS.has(domain) && inflationRate > threshold) {
    // High inflation → tighten (positive direction in fiscal domain)
    preferredDirection = 1;
  } else if (weakDomains[domain] && weakDomains[domain] > 0) {
    // Weak metric → want to increase (effectDirection = 1 = more of this metric)
    preferredDirection = 1;
  }

  if (preferredDirection !== null) {
    const directed = options.filter((o) => o.effectDirection === preferredDirection);
    if (directed.length > 0) {
      // Among directed options, pick best platform fit; tie-break by id
      let best: LegislationPolicyOption | null = null;
      let bestScore = -Infinity;
      for (const opt of directed) {
        const score = platformFitForOption(npp, opt);
        if (score > bestScore || (score === bestScore && best && opt.id < best.id)) {
          bestScore = score;
          best = opt;
        }
      }
      return best;
    }
  }

  // Fallback: best platform-fit option
  return bestPlatformFit(npp, options).option;
}

// ── Agenda bias (V1.5) ────────────────────────────────────────────────────────

/**
 * The governing agenda item (if any) a legislation type advances. A type
 * advances an agenda item when its `policyDomain` matches the item's domain and
 * the item is not "hold". Returns the highest-priority such item (the agenda is
 * already ranked, so this is the most important thing the type can advance).
 */
function agendaItemForType(
  legType: LegislationType,
  agenda: GoverningAgendaItem[] | undefined
): GoverningAgendaItem | null {
  if (!agenda || agenda.length === 0) return null;
  const domain = legType.policyDomain?.toLowerCase() ?? "";
  if (!domain) return null;
  let best: GoverningAgendaItem | null = null;
  for (const item of agenda) {
    if (item.direction === "hold") continue;
    if (item.domain.toLowerCase() !== domain) continue;
    if (!best || item.priority > best.priority) best = item;
  }
  return best;
}

/** Best platform-fit option among a directed subset; deterministic id tie-break. */
function bestFitAmong(
  npp: NPP,
  options: LegislationPolicyOption[]
): LegislationPolicyOption | null {
  let best: LegislationPolicyOption | null = null;
  let bestScore = -Infinity;
  for (const opt of options) {
    const score = platformFitForOption(npp, opt);
    if (score > bestScore || (score === bestScore && best && opt.id < best.id)) {
      bestScore = score;
      best = opt;
    }
  }
  return best;
}

/**
 * Pick the option that best serves the agenda item's direction (raise → increase
 * the metric, effectDirection +1; lower → decrease, -1), falling back to the
 * conditions-directed option when no directional match exists.
 */
function agendaDirectedOption(
  npp: NPP,
  legType: LegislationType,
  signal: ConditionsSignal,
  agendaItem: GoverningAgendaItem | null,
  /** Pre-filtered to the valid (non-enacted, non-duplicate) options. */
  validOptions?: LegislationPolicyOption[]
): LegislationPolicyOption | null {
  const options = validOptions ?? legType.policyOptions ?? [];
  if (agendaItem) {
    const preferred = agendaItem.direction === "raise" ? 1 : -1;
    const directed = options.filter((o) => o.effectDirection === preferred);
    const pick = bestFitAmong(npp, directed);
    if (pick) return pick;
  }
  return urgencyDirectedOption(npp, legType, signal, options);
}

// ── Fiscal restraint on cost-bearing ladders (domain-agnostic) ───────────────

/**
 * An option's comparable annual cost, whichever cost field the type authors
 * with (spending ladders carry `gdpCostFraction`/`annualCostPerCapita`; some
 * carry `gdpPerCapitaMultiplier`). Options with none of these (structural/
 * governance bills, tax-rate ladders keyed on `rate` instead) read 0.
 */
const COST_FIELDS = ["gdpCostFraction", "annualCostPerCapita", "gdpPerCapitaMultiplier"] as const;

/**
 * Pick ONE cost field for the whole ladder (the first of the preference order
 * any option authors), so ranking never compares incompatible units - a
 * 0.02 gdpCostFraction sorted against a 500 annualCostPerCapita is
 * meaningless. Options missing the ladder's chosen field read 0.
 */
function ladderCostField(options: LegislationPolicyOption[]): (typeof COST_FIELDS)[number] | null {
  for (const field of COST_FIELDS) {
    if (options.some((o) => typeof o[field] === "number")) return field;
  }
  return null;
}

function relativeCost(
  option: LegislationPolicyOption,
  field: (typeof COST_FIELDS)[number]
): number {
  const value = option[field];
  return typeof value === "number" ? value : 0;
}

/**
 * Fiscal-restraint pick for cost-bearing category ladders (health, defense,
 * education, infrastructure, welfare, ...) whose spending drives budgets but
 * is not covered by `FISCAL_TIGHTENING_DOMAINS`. Domain-agnostic: keys off each
 * option's own cost field. Returns null when a ladder has no real cost spread;
 * otherwise pulls proportionally from the middle rung toward the cheapest as
 * `intensity` climbs.
 */
export interface FiscalRestraintPick {
  option: LegislationPolicyOption | null;
  /**
   * True when restraint applies to this ladder (real cost spread, austere
   * stance) but the enacted rung is already at or below the desired one.
   * "Restraint" must never RAISE spending: without the enacted-rung ceiling, a
   * barely-austere government already sitting on its cheapest rung would get a
   * bill moving it back up toward the middle. On hold, the caller skips the
   * ladder entirely - falling through to the agenda would let its "raise" pull
   * re-ratchet the exact spending the stance exists to pull back.
   */
  hold: boolean;
}

/**
 * Resolve a fiscal-restraint target against the valid options. A valid target
 * is returned as-is; an invalid one (enacted rung or active duplicate) steps
 * DOWN the cost ladder to the nearest valid cheaper rung. Returns null when no
 * valid rung exists at or below the target's cost — restraint must never climb
 * to a pricier rung to fill the slot.
 */
function nearestValidAtOrBelowCost(
  allOptions: LegislationPolicyOption[],
  validOptions: LegislationPolicyOption[],
  target: LegislationPolicyOption | null
): LegislationPolicyOption | null {
  if (!target) return null;
  const validIds = new Set(validOptions.map((o) => o.id));
  if (validIds.has(target.id)) return target;
  const field = ladderCostField(allOptions);
  // No cost field means the restraint pick itself could not have been a cost
  // interpolation (it returns null there), so there is no principled fallback.
  if (!field) return null;
  const targetCost = relativeCost(target, field);
  let fallback: LegislationPolicyOption | null = null;
  let fallbackCost = -Infinity;
  for (const opt of validOptions) {
    const cost = relativeCost(opt, field);
    if (cost <= targetCost && cost > fallbackCost) {
      fallbackCost = cost;
      fallback = opt;
    }
  }
  return fallback;
}

function fiscalRestraintOption(
  options: LegislationPolicyOption[],
  intensity: number,
  enactedOptionId?: string
): FiscalRestraintPick {
  if (options.length < 2) return { option: null, hold: false };
  const field = ladderCostField(options);
  if (!field) return { option: null, hold: false };
  const ranked = [...options].sort((a, b) => relativeCost(a, field) - relativeCost(b, field));
  const cheapest = relativeCost(ranked[0], field);
  const priciest = relativeCost(ranked[ranked.length - 1], field);
  if (!(priciest > cheapest)) return { option: null, hold: false }; // no real cost spread - not a spending ladder

  const centerIdx = (ranked.length - 1) / 2;
  const idx = Math.round(centerIdx * (1 - Math.max(0, Math.min(1, intensity))));
  const clamped = Math.max(0, Math.min(ranked.length - 1, idx));

  // Ceiling at the enacted rung: only ever move DOWN the cost ladder. When
  // the enacted rung is unknown (no statePolicies row yet), keep the plain
  // interpolated pick - there is nothing to compare against.
  const enactedIdx = enactedOptionId ? ranked.findIndex((o) => o.id === enactedOptionId) : -1;
  if (enactedIdx >= 0 && clamped >= enactedIdx) return { option: null, hold: true };
  return { option: ranked[clamped], hold: false };
}

// ── Top-level selector ────────────────────────────────────────────────────────

export interface NppBillSelection {
  legType: LegislationType;
  option: LegislationPolicyOption;
  score: number;
  /**
   * Tax-slider laws (ruling #16, no options ladder): the direction the NPC
   * wants the rate moved (+1 hike, −1 cut). The propose command resolves the
   * concrete rate against the live budget (`taxSliderNotchRate`); `option` is
   * a synthetic scoring stand-in, not a real ladder option.
   */
  taxSliderDirection?: -1 | 1;
}

/**
 * The direction an NPC wants a tax slider moved: the government's fiscal
 * stance for fiscal bills when one is active (tighten = hike), otherwise the
 * NPC's economic lean matched against the tax bracket. Null = no move wanted.
 */
function taxSliderDirectionFor(
  npp: NPP,
  fiscalStance: { direction: -1 | 0 | 1; intensity: number } | undefined,
  isFiscalBill: boolean,
  increaseEconomicDirection: -1 | 1
): -1 | 1 | null {
  if (fiscalStance && fiscalStance.direction !== 0 && isFiscalBill) {
    return fiscalStance.direction;
  }
  const economic = npp.policies?.economic ?? 0;
  if (economic > 0) return increaseEconomicDirection;
  if (economic < 0) return increaseEconomicDirection === 1 ? -1 : 1;
  return null;
}

/**
 * Select the best legislation type + policy option for an autonomous NPP to sponsor.
 *
 * Pure, deterministic, no DB access. Returns null if no suitable candidate is found.
 *
 * @param candidates - National-scope legislation types with policyOptions.
 * @param npp - The NPP that will sponsor the bill (for platform-fit scoring).
 * @param signal - Current-conditions urgency signal for the country.
 * @param agenda - Optional governing agenda (V1.5) to bias selection toward.
 * @param fiscalStance - Optional government fiscal posture (V1.6) biasing tax/spending bills.
 */
export function selectNppBill(
  candidates: LegislationType[],
  npp: NPP,
  signal: ConditionsSignal,
  agenda?: GoverningAgendaItem[],
  fiscalStance?: { direction: -1 | 0 | 1; intensity: number },
  /**
   * Currently enacted policy option per legislation type id (the country's
   * national statePolicies rows). The enacted rung is excluded from candidacy
   * on every scoring path (and still lets the fiscal-restraint pick treat it
   * as a ceiling instead of choosing an absolute rung blind).
   */
  currentPolicyOptionIds?: ReadonlyMap<string, string>,
  /** Legislation types this sponsor party introduced inside the repeat window. */
  recentLegislationTypeIds?: ReadonlySet<string>,
  /**
   * V5 + difficulty inputs. Omitted entirely below v5 in a world at `normal`,
   * where every field resolves to the shipped behavior: every candidate is
   * evaluated, no minimum score, no goal bias.
   */
  options?: {
    /**
     * Domains the government currently holds a persistent goal on (V5). Bills in
     * these domains earn `NPP_SPONSOR_GOAL_WEIGHT` on top of the agenda bias, so
     * what the government legislates tracks what it committed to.
     */
    goalDomains?: ReadonlySet<string>;
    /** Difficulty behavior policy: candidate breadth and the decline threshold. */
    policy?: NppBehaviorPolicy;
    /**
     * Per-decision salt for the candidate slate (country + party + turn). Only
     * read when `policy.candidateLimit` is finite; it keeps a narrowed slate
     * deterministic per decision while still rotating between decisions.
     */
    slateSalt?: string;
    /**
     * Normalized country/type/option combinations already present in an active
     * bill (`activeProposalKey` form), loaded once per sponsorship pass so
     * selection costs no query per candidate. Options carrying one of these
     * keys are excluded before scoring: proposing them would be rejected as a
     * duplicate provision at propose time.
     */
    activeProposalKeys?: ReadonlySet<string>;
  }
): NppBillSelection | null {
  if (candidates.length === 0) return null;

  const policy = options?.policy ?? DEFAULT_NPP_BEHAVIOR_POLICY;
  const goalDomains = options?.goalDomains;
  // Difficulty: how wide a slate this sponsor actually reads before deciding.
  // `null` (normal/hard) returns the caller's array unchanged, so the loop below
  // is byte-identical to the shipped path.
  const slate = narrowCandidateSlate(
    candidates,
    (legType) => legType._id,
    policy.candidateLimit,
    options?.slateSalt ?? ""
  );

  const fiscalActive = !!fiscalStance && fiscalStance.direction !== 0;
  const activeProposalKeys = options?.activeProposalKeys;

  let best: NppBillSelection | null = null;

  for (const legType of slate) {
    if (recentLegislationTypeIds?.has(legType._id)) continue;
    const options = legType.policyOptions ?? [];
    // Validity filter shared by every scoring path below. The enacted rung is
    // excluded: re-proposing it is rejected as a no-op at propose time, and no
    // reaffirmation mechanic exists anywhere in the proposal path that would
    // give such a bill meaning (checkCurrentPolicyLevel rejects unconditionally
    // — if a genuine reaffirmation ladder is ever authored, it must arrive here
    // as an explicit allowlist, never as an inferred exception). Active-duplicate
    // type/option combos are excluded for the same reason (checkDuplicateProvisions).
    // With no validity inputs supplied the filter is the identity, so scoring is
    // byte-identical to the pre-filter path.
    const enactedOptionId = currentPolicyOptionIds?.get(legType._id);
    const validOptions = options.filter(
      (o) => o.id !== enactedOptionId && !isActiveDuplicate(legType._id, o.id, activeProposalKeys)
    );
    // Tax-slider laws carry no options ladder — synthesize a directional
    // stand-in so NPCs can sponsor rate moves (deferred-item fix).
    const isFiscalForSlider = FISCAL_TIGHTENING_DOMAINS.has(
      legType.policyDomain?.toLowerCase() ?? ""
    );
    const increaseEconomicDirection = taxIncreaseEconomicDirection(legType.taxSlider?.taxType);
    const sliderDirection = legType.taxSlider
      ? taxSliderDirectionFor(npp, fiscalStance, isFiscalForSlider, increaseEconomicDirection)
      : null;
    const sliderEconomic = (sliderDirection ?? 0) * increaseEconomicDirection * 2.5;
    const sliderPseudoOption: LegislationPolicyOption | null = sliderDirection
      ? {
          id: "slider",
          name: "Rate Adjustment",
          stance: sliderEconomic > 0 ? "right" : "left",
          effectDirection: sliderDirection,
          economic: sliderEconomic,
          social: 0,
        }
      : null;
    // A type with no valid option left is not abandoned mid-scoring: it is
    // skipped here so the next-best type can still win the sponsorship attempt.
    if (validOptions.length === 0 && !sliderPseudoOption) continue;

    const { score: platScore } = sliderPseudoOption
      ? { score: platformFitForOption(npp, sliderPseudoOption) }
      : bestPlatformFit(npp, validOptions);
    const urgScore = urgencyForType(legType, signal);
    // Agenda bias (V1.5): 0 when no agenda is supplied, so non-governing/v0
    // sponsorship scores exactly as before.
    const agendaItem = agendaItemForType(legType, agenda);
    const agendaScore = agendaItem?.priority ?? 0;
    // Fiscal-posture bias (V1.6): only for tax/spending bills, only when the
    // government holds a non-neutral stance.
    const isFiscalBill = FISCAL_TIGHTENING_DOMAINS.has(legType.policyDomain?.toLowerCase() ?? "");
    const fiscalScore = fiscalActive && isFiscalBill ? fiscalStance!.intensity : 0;
    // V5 goal bias: the government prefers bills that advance a domain it is
    // actually committed to. Zero when no goal set is supplied.
    const goalScore =
      goalDomains && agendaItem && goalDomains.has(agendaItem.domain) ? agendaItem.priority : 0;
    const combined =
      NPP_SPONSOR_PLATFORM_WEIGHT * platScore +
      NPP_SPONSOR_URGENCY_WEIGHT * urgScore +
      NPP_SPONSOR_AGENDA_WEIGHT * agendaScore +
      NPP_SPONSOR_FISCAL_WEIGHT * fiscalScore +
      NPP_SPONSOR_GOAL_WEIGHT * goalScore;

    if (
      best === null ||
      combined > best.score ||
      (combined === best.score && legType._id < best.legType._id)
    ) {
      // Slider laws carry the synthetic stand-in + direction; the propose
      // command resolves the concrete rate against the live budget.
      if (sliderPseudoOption && sliderDirection) {
        best = {
          legType,
          option: sliderPseudoOption,
          score: combined,
          taxSliderDirection: sliderDirection,
        };
        continue;
      }
      // Fiscal posture directs tax/spending options; otherwise the agenda does.
      // Every directed subset below is drawn from the valid options, so the
      // highest-scoring choice being invalid falls through to the next valid
      // option instead of abandoning the attempt.
      let option: LegislationPolicyOption | null = null;
      if (fiscalActive && isFiscalBill) {
        const directed = validOptions.filter((o) => o.effectDirection === fiscalStance!.direction);
        option = bestFitAmong(npp, directed);
      }
      // Fiscal restraint (domain-agnostic): an austere stance pulls any
      // cost-bearing ladder toward its cheaper rungs even when its
      // policyDomain isn't one of the fiscal/tax/budget strings above - this
      // is what lets debt distress actually reach health/defense/education/
      // infrastructure spending instead of only tax bills.
      // direction === 1 is the "austere/tighten" convention (see
      // PersistedFiscalStance.direction) - the narrower inline type this
      // function accepts doesn't carry `stance`, so key off direction instead.
      //
      // Crisis standdown: an active emergency on this domain outranks debt
      // distress (governingAgenda's stated contract - "a real emergency still
      // wins even under maximum debt distress"), so restraint yields to the
      // agenda's crisis item instead of starving the crisis domain.
      if (!option && fiscalActive && fiscalStance!.direction === 1 && !agendaItem?.crisis) {
        // Restraint interpolates on the full ladder (the hold ceiling is
        // defined against the enacted rung's position in it), then the pick is
        // resolved against the valid options: an invalid restraint target steps
        // DOWN the cost ladder to the nearest valid cheaper rung, never up.
        const restraint = fiscalRestraintOption(options, fiscalStance!.intensity, enactedOptionId);
        // Already at/below the desired rung: no bill on this ladder at all -
        // see FiscalRestraintPick.hold for why the agenda must not run here.
        if (restraint.hold) continue;
        // A null restraint pick means restraint does not apply to this ladder
        // at all (no cost spread): fall through to the agenda/urgency paths.
        // A non-null pick that resolves to no valid rung is the same as hold.
        if (restraint.option) {
          option = nearestValidAtOrBelowCost(options, validOptions, restraint.option);
          if (!option) continue;
        }
      }
      if (!option) option = agendaDirectedOption(npp, legType, signal, agendaItem, validOptions);
      if (!option) continue;
      // Defensive: every path above already chooses among the valid options,
      // but a selection that somehow still names an invalid rung must not beat
      // a valid rival type — drop this type and let scoring continue.
      if (
        option.id === enactedOptionId ||
        isActiveDuplicate(legType._id, option.id, activeProposalKeys)
      ) {
        continue;
      }
      best = { legType, option, score: combined };
    }
  }

  // Difficulty: decline a weak best. The sponsor keeps its cap slot and its
  // cooldown for a better opportunity rather than filing whatever scored
  // highest, however thin. `minBillScore: 0` (easy/normal) never declines, so
  // this is a no-op outside hard.
  if (best && best.score < policy.minBillScore) return null;

  return best;
}
