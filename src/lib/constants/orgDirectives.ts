/**
 * Curated catalog of organization **directives** — standing, bloc-wide policy
 * measures an (economic) organization may pass that nudge a single curated
 * metric across every member state while active.
 *
 * Design constraints (Phase 2A-ii):
 * - **Curated allow-list, not free-form.** A directive may only target one of
 *   these reviewed metrics with the fixed, server-controlled delta below — the
 *   proposer picks a catalog entry by `key`; the magnitude is never client-set.
 * - **Bounded deltas, below the economic-model synergy scale.** A held economic
 *   model nudges its synergy metrics by 6–10 in exchange for a deep, single-
 *   model commitment; a directive applies to all members with no such trade-off,
 *   so its deltas are deliberately smaller.
 * - **Node-backed metrics only.** Each `metricId` must be a registry node's bare
 *   metricId; the metric turn driver resolves it to a node id and adds the delta
 *   to that node's TARGET (smoothed through coexistence, not hard-set), exactly
 *   like `synergyNudges`. Root-only metrics receive no nudge, so they are absent.
 */

export interface DirectiveDef {
  /** Stable key stored on the resolution (`directiveKey`). */
  key: string;
  /** Human-facing directive name. */
  label: string;
  /** Bare registry metricId the directive nudges (resolved to a node id). */
  metricId: string;
  /** Signed, bounded target nudge applied to every member while active. */
  delta: number;
  /** One-line description of the bloc policy + its effect direction. */
  blurb: string;
  /**
   * Treaty terms: only these organisations may table it. Unset means any organisation
   * whose category may table directives.
   */
  organizationIds?: readonly string[];
  /** Turns the directive stays active; defaults to {@link DIRECTIVE_DURATION_TURNS}. */
  durationTurns?: number;
}

/**
 * How long a treaty's terms run before they lapse (240 turns, five in-game years).
 * Members renew them by passing the terms again; a renewal while the terms are still
 * in force does not stack their effect.
 */
export const TREATY_TERM_TURNS = 240;

/**
 * The directive menu. All five target node-backed metrics (verified against the
 * metric registry) with bounded deltas calibrated to each node's scale and the
 * "good direction":
 * - economic.productivityGrowth [-3, 6], higher better  → +0.5
 * - economic.costOfLiving       [40, 200], lower better → −2
 * - social.incomeInequality     [15, 70],  lower better → −2
 * - social.socialCohesion       [0, 100],  higher better → +2
 * - environment.carbonEmissions [0, 60],   lower better → −1.5
 */
export const DIRECTIVE_CATALOG: DirectiveDef[] = [
  {
    key: "productivity_compact",
    label: "Productivity Compact",
    metricId: "productivityGrowth",
    delta: 1.4,
    blurb: "Coordinated investment and standards visibly lift member productivity growth.",
  },
  {
    key: "price_stability_pact",
    label: "Price Stability Pact",
    metricId: "costOfLiving",
    delta: -5,
    blurb: "Common-market competition and supply coordination meaningfully ease cost of living.",
  },
  {
    key: "cohesion_funds",
    label: "Cohesion & Convergence Funds",
    metricId: "incomeInequality",
    delta: -4.5,
    blurb: "Large convergence transfers across the bloc compress income inequality.",
  },
  {
    key: "solidarity_framework",
    label: "Solidarity Framework",
    metricId: "socialCohesion",
    delta: 4.5,
    blurb: "Shared institutions and mobility strengthen social cohesion across members.",
  },
  {
    key: "green_transition",
    label: "Green Transition Directive",
    metricId: "carbonEmissions",
    delta: -3.5,
    blurb: "Binding bloc-wide emissions standards cut carbon emissions per capita.",
  },
  // High-impact Statecraft & Steel bloc policies (usable by G7, BRICS, G20, Paris, AI, Refugee orgs).
  {
    key: "carbon_border_tariff",
    label: "Carbon Border Adjustment (CBAM)",
    metricId: "carbonEmissions",
    delta: -4,
    blurb: "Joint border tariffs penalize high-emission imports and accelerate decarbonization.",
  },
  {
    key: "ai_compute_guardrails",
    label: "AI Compute & Safety Guardrails",
    metricId: "publicTrust",
    delta: 3.5,
    blurb: "Shared frontier-model audits and compute reporting restore public trust in AI.",
  },
  {
    key: "chip_supply_alliance",
    label: "Semiconductor Supply Alliance",
    metricId: "investorConfidence",
    delta: 3.5,
    blurb: "Pooled fab capacity and export coordination shield high-tech supply chains.",
  },
  {
    key: "energy_price_cap",
    label: "Joint Energy Price Cap",
    metricId: "costOfLiving",
    delta: -6,
    blurb: "Coordinated buyer-bloc price caps cut heating, power, and freight shocks.",
  },
  {
    key: "strategic_minerals_reserve",
    label: "Strategic Minerals Reserve",
    metricId: "investorConfidence",
    delta: 4,
    blurb: "Joint stockpiles protect manufacturing from mining embargoes and chokepoints.",
  },
  {
    key: "refugee_burden_sharing",
    label: "Refugee Burden-Sharing Pact",
    metricId: "socialCohesion",
    delta: 4,
    blurb: "Pooled reception finance and quotas prevent frontline borders from buckling.",
  },
  {
    key: "joint_defense_industrial_base",
    label: "Joint Defense Industrial Pact",
    metricId: "militaryReadiness",
    delta: 5,
    blurb: "Standardized munitions and shared procurement visibly raise allied readiness.",
  },
  // Treaty terms of the post-2027 organisations. Each belongs to one organisation and
  // lapses after TREATY_TERM_TURNS unless the members renew it.
  // - governance.publicTrust          [0, 100], higher better → +1.5
  // - economic.investorConfidence     [0, 100], higher better → +1.5
  // - environment.floodRisk           [1, 30],  lower better  → -1
  // - economic.tradeGrowth            [-30, 30], higher better → +0.5
  // - infrastructure.broadbandAccess  [0, 100], higher better → +1.5
  {
    key: "ai_safety_terms",
    label: "AI Safety Accord Terms",
    metricId: "publicTrust",
    delta: 3.5,
    blurb: "Shared testing and incident reporting for advanced AI visibly raise public trust.",
    organizationIds: ["AI_SAFETY_ACCORD"],
    durationTurns: TREATY_TERM_TURNS,
  },
  {
    key: "critical_minerals_terms",
    label: "Critical Minerals Club Terms",
    metricId: "investorConfidence",
    delta: 3.5,
    blurb: "Shared stockpiles and supply guarantees steady investors in mineral-hungry industry.",
    organizationIds: ["CRITICAL_MINERALS_CLUB"],
    durationTurns: TREATY_TERM_TURNS,
  },
  {
    key: "climate_adaptation_terms",
    label: "Climate Adaptation Finance Terms",
    metricId: "floodRisk",
    delta: -3,
    blurb: "Pooled finance for sea walls and drainage sharply cuts flood risk across members.",
    organizationIds: ["CLIMATE_ADAPTATION_PACT", "PARIS_ACCORD"],
    durationTurns: TREATY_TERM_TURNS,
  },
  {
    key: "arctic_terms",
    label: "Arctic Agreement Terms",
    metricId: "tradeGrowth",
    delta: 1.5,
    blurb: "Agreed shipping lanes and search and rescue open northern trade routes.",
    organizationIds: ["ARCTIC_AGREEMENT"],
    durationTurns: TREATY_TERM_TURNS,
  },
  {
    key: "space_traffic_terms",
    label: "Space Traffic Rules",
    metricId: "broadbandAccess",
    delta: 3,
    blurb: "Shared tracking and debris rules keep satellite services running.",
    organizationIds: ["SPACE_TRAFFIC_RULES"],
    durationTurns: TREATY_TERM_TURNS,
  },
];

const DIRECTIVE_BY_KEY = new Map<string, DirectiveDef>(DIRECTIVE_CATALOG.map((d) => [d.key, d]));

/** Look up a directive definition by its stored key, or undefined if unknown. */
export function getDirectiveDef(key: string | undefined): DirectiveDef | undefined {
  return key == null ? undefined : DIRECTIVE_BY_KEY.get(key);
}

/** Whether an organisation may table this directive (treaty terms belong to one). */
export function isDirectiveAvailableTo(def: DirectiveDef, organizationId: string): boolean {
  return def.organizationIds == null || def.organizationIds.includes(organizationId);
}

/** The directives an organisation may table: the general menu plus its own treaty terms. */
export function directivesForOrganization(organizationId: string): DirectiveDef[] {
  return DIRECTIVE_CATALOG.filter((def) => isDirectiveAvailableTo(def, organizationId));
}

/** True for treaty terms, which do not stack when renewed while still in force. */
export function isTreatyTerm(def: DirectiveDef): boolean {
  return def.organizationIds != null;
}

/** True if `key` names a known directive in the catalog. */
export function isDirectiveKey(key: string): boolean {
  return DIRECTIVE_BY_KEY.has(key);
}

/**
 * Turns a directive stays active before it auto-expires (96 turns ≈ 2 in-game
 * years). A standing bloc policy lasts longer than the 48-turn sanctions term;
 * members re-affirm it with a fresh vote. On expiry the metric nudge simply
 * stops being read and the engine smooths the metric back — no cleanup write.
 */
export const DIRECTIVE_DURATION_TURNS = 96;

/** Turns a passed directive stays active. */
export function directiveDurationTurns(key: string | undefined): number {
  return getDirectiveDef(key)?.durationTurns ?? DIRECTIVE_DURATION_TURNS;
}
