/**
 * Mechanical national laws: three 0 to 4 dials every country can legislate,
 * read by game code rather than by the political metrics.
 *
 * - Competition: merger review and, at higher levels, breakup orders.
 * - Subsidiary Limits: how many subsidiaries one corporate group may run here.
 * - Foreign Investment: how far foreign-controlled groups may operate here.
 *
 * Pure: plain data in, plain data out. No database, clock or randomness.
 */

export const MECHANICAL_LAW_KEYS = [
  "competition",
  "subsidiaryLimits",
  "foreignInvestment",
  "smallBusinessTax",
  "smallBusinessLending",
] as const;
export type MechanicalLawKey = (typeof MECHANICAL_LAW_KEYS)[number];
export type MechanicalLawLevel = 0 | 1 | 2 | 3 | 4;

/** Clamp any stored option index to a valid level. */
export function clampMechanicalLevel(value: unknown): MechanicalLawLevel {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 0;
  return Math.max(0, Math.min(4, n)) as MechanicalLawLevel;
}

/**
 * Level of a law that replaced an older act. A world seeded with the newer law
 * holds a record for it, so a record decides. Without one the world predates
 * the newer law and keeps running the older act: its record, else its
 * starting level.
 */
export function resolveSupersededLevel(input: {
  current: number | undefined;
  superseded: number | undefined;
  supersededBaseline: MechanicalLawLevel;
}): MechanicalLawLevel {
  if (input.current != null) return clampMechanicalLevel(input.current);
  if (input.superseded != null) return clampMechanicalLevel(input.superseded);
  return input.supersededBaseline;
}

/** Most subsidiaries one group may run in the country; null means no cap. */
export const SUBSIDIARY_CAP_BY_LEVEL: readonly (number | null)[] = [null, 12, 8, 5, 3];

export function subsidiaryCapForLevel(level: MechanicalLawLevel): number | null {
  return SUBSIDIARY_CAP_BY_LEVEL[level] ?? null;
}

export type ForeignInvestmentRule =
  | { kind: "open" }
  | { kind: "screening" }
  | { kind: "cap"; maxIndustrySharePct: number }
  | { kind: "ban" };

/**
 * What foreign-controlled groups may do. "Foreign" means the group's ultimate
 * controller is headquartered in another country.
 * - open: no restriction;
 * - screening: a new foreign-controlled subsidiary or acquisition needs the
 *   competition authority's approval;
 * - cap: screening, and foreign-controlled groups together may hold at most
 *   this share of any national industry;
 * - ban: foreign-controlled subsidiaries may not operate here.
 */
const FOREIGN_INVESTMENT_RULE_BY_LEVEL: readonly ForeignInvestmentRule[] = [
  { kind: "open" },
  { kind: "screening" },
  { kind: "cap", maxIndustrySharePct: 25 },
  { kind: "cap", maxIndustrySharePct: 10 },
  { kind: "ban" },
];

export function foreignInvestmentRuleForLevel(level: MechanicalLawLevel): ForeignInvestmentRule {
  return FOREIGN_INVESTMENT_RULE_BY_LEVEL[level] ?? { kind: "open" };
}

/**
 * Effective foreign-investment rule combining the statutory level with the
 * phased `foreignOwnershipStrictness` law lever (-2..+2).
 *
 * - Neutral (0): returns the statutory rule unchanged.
 * - Strictness >= 1: activates screening and enforces a 30% foreign share cap
 *   (>= 2 tightens to 15%), never loosening a stricter statutory cap or ban.
 * - Strictness <= -1: waives routine screening unless the statutory level is
 *   an outright ban (4).
 */
export function effectiveForeignInvestmentRule(
  statutoryLevel: MechanicalLawLevel,
  foreignOwnershipStrictness = 0
): ForeignInvestmentRule {
  const base = foreignInvestmentRuleForLevel(statutoryLevel);
  const strictness =
    typeof foreignOwnershipStrictness === "number" && Number.isFinite(foreignOwnershipStrictness)
      ? foreignOwnershipStrictness
      : 0;
  if (strictness === 0 || base.kind === "ban") return base;
  if (strictness <= -1) return { kind: "open" };
  if (strictness >= 2) {
    return {
      kind: "cap",
      maxIndustrySharePct: base.kind === "cap" ? Math.min(base.maxIndustrySharePct, 15) : 15,
    };
  }
  if (strictness >= 1) {
    return {
      kind: "cap",
      maxIndustrySharePct: base.kind === "cap" ? Math.min(base.maxIndustrySharePct, 30) : 30,
    };
  }
  return base;
}

/** Turns a group gets to comply after a law tightens, before a forced sale. */
export const MECHANICAL_LAW_COMPLIANCE_TURNS = 48;

/**
 * Minimum corporate cross-shareholding (voting power %) that triggers
 * look-through attribution for group dominance and Competition Act breakups.
 * Stakes above 50% already roll up 100% as controlling subsidiaries; stakes
 * from 20% to 50% attribute proportionally so a parent cannot split a monopoly
 * across 30–40%-owned affiliates.
 */
export const CROSS_OWNERSHIP_ATTRIBUTION_MIN_PERCENT = 20;

/**
 * Maximum corporate stake (%) in a same-sector competitor in the target's
 * country, indexed by the Competition Act level (0..4). Null means no cap.
 * Levels 0–2 leave minority cross-holdings open; levels 3 and 4 cap horizontal
 * cross-stakes at 25% and 15% respectively.
 */
export const HORIZONTAL_CROSS_OWNERSHIP_CAP_BY_LEVEL: readonly (number | null)[] = [
  null,
  null,
  null,
  25,
  15,
];

export function horizontalCrossOwnershipCapForLevel(level: MechanicalLawLevel): number | null {
  return HORIZONTAL_CROSS_OWNERSHIP_CAP_BY_LEVEL[level] ?? null;
}

/**
 * Industry share (%) at or above which a corporate group is considered
 * over-concentrated in a national sector and subject to the 10% passive
 * cross-ownership cap in same-sector competitors (at Competition Act >= 1).
 */
export const DOMINANT_CROSS_OWNERSHIP_TRIGGER_SHARE_PERCENT = 25;

/**
 * Maximum corporate stake (%) an already over-concentrated group (>=25%
 * national industry share) may accumulate in a same-sector competitor on the
 * open market without formal acquisition review.
 */
export const DOMINANT_HORIZONTAL_CROSS_OWNERSHIP_CAP_PERCENT = 10;

/**
 * Small Business Tax Relief Act (all countries): federal corporate tax
 * reduction (%) for qualifying small firms, indexed by law level 0..4.
 */
export const SMALL_BUSINESS_TAX_REDUCTION_PCT_BY_LEVEL: readonly number[] = [0, 15, 25, 35, 50];

export function smallBusinessTaxReductionPctForLevel(level: MechanicalLawLevel): number {
  return SMALL_BUSINESS_TAX_REDUCTION_PCT_BY_LEVEL[level] ?? 0;
}

/**
 * Small Business Credit Program Act (SBA / SME lending program, all countries):
 * interest-rate subsidy (percentage points) on qualifying small-business
 * commercial bank loans, indexed by law level 0..4.
 */
export const SMALL_BUSINESS_LOAN_SUBSIDY_PP_BY_LEVEL: readonly number[] = [0, 1, 2, 3, 4];

export function smallBusinessLoanSubsidyPpForLevel(level: MechanicalLawLevel): number {
  return SMALL_BUSINESS_LOAN_SUBSIDY_PP_BY_LEVEL[level] ?? 0;
}

/**
 * Small Business Credit Program Act: SBA-backed credit-line / LOC headroom
 * multiplier applied to income and leverage caps for qualifying independent
 * small businesses, indexed by law level 0..4.
 */
export const SMALL_BUSINESS_CREDIT_MULTIPLIER_BY_LEVEL: readonly number[] = [
  1, 1.25, 1.5, 1.75, 2.0,
];

export function smallBusinessCreditMultiplierForLevel(level: MechanicalLawLevel): number {
  return SMALL_BUSINESS_CREDIT_MULTIPLIER_BY_LEVEL[level] ?? 1;
}

export const SMALL_BUSINESS_MIN_LOAN_RATE_PERCENT = 1;
export const SMALL_BUSINESS_PERCENT = 40;

export type SmallBusinessRank = {
  group: "player" | "npp";
  rank: number;
  count: number;
  limit: number;
};

/** Nearest-rank percentile. Equal capitalizations share the lowest rank in the tie. */
export function smallBusinessRanks(
  rows: readonly {
    id: string;
    group: SmallBusinessRank["group"];
    capAnchor: number;
  }[],
  onlyId?: string
) {
  const ranks = new Map<string, SmallBusinessRank>();
  for (const group of ["player", "npp"] as const) {
    const eligible = rows.filter(
      (r) => r.group === group && Number.isFinite(r.capAnchor) && r.capAnchor > 0
    );
    const count = eligible.length;
    const limit = Math.ceil((count * SMALL_BUSINESS_PERCENT) / 100);
    if (onlyId !== undefined) {
      // A single quote only needs the number strictly below the applicant.
      // Keep the last sorted value if two ids stringify to the same key.
      let cap = 0;
      for (const row of eligible) if (row.id === onlyId && row.capAnchor > cap) cap = row.capAnchor;
      if (cap > 0) {
        let rank = 1;
        for (const row of eligible) if (row.capAnchor < cap) rank++;
        ranks.set(onlyId, { group, rank, count, limit });
      }
      continue;
    }
    const sorted = eligible.sort((a, b) => a.capAnchor - b.capAnchor);
    let rank = 0;
    sorted.forEach((row, i) => {
      if (row.capAnchor !== sorted[i - 1]?.capAnchor) rank = i + 1;
      ranks.set(row.id, { group, rank, count, limit });
    });
  }
  return ranks;
}

export function isSmallBusinessQualifier(input: {
  isStateOwned: boolean;
  hasControllingParent: boolean;
  size: SmallBusinessRank | undefined;
}): boolean {
  const { size } = input;
  return !input.isStateOwned && !input.hasControllingParent && !!size && size.rank <= size.limit;
}
