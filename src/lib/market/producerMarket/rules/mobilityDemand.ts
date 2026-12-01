/**
 * Public transit (`freight`) vs. private automobile (`vehicles`) & highway
 * mobility demand rules. Portable rules module: plain data in, weights and
 * purchase lines out.
 */
import type { CommodityType } from "@/lib/constants/commodities";
import {
  DEFAULT_INCOME_POPULATION,
  incomeBaseShares,
  type IncomeShares,
} from "@/lib/budget/rules/incomeTaxTiers";
import { isStateScopedCommodity } from "@/lib/market/rules/commodityMarketScope";
import type { HouseholdSpec } from "../householdDemandRules";
import { HOUSEHOLD_CONSUMER_BASKET } from "../householdRules";
import type { PublicBudgetLinePurchase, PublicPurchaseLine } from "../publicBuyerRules";
import { carryLineKey } from "../publicCarryRules";
import { shadowBook } from "../shadowCarryRules";

/**
 * State budget keys for a whole infrastructure line. Infrastructure-category
 * laws (utilities, development, ownership, condition) all land here alongside
 * transit and highways, so only the mobility slice of these lines is counted.
 */
export const STATE_INFRASTRUCTURE_BUDGET_KEYS = [
  "infrastructure",
  "Infrastructure",
  "transport",
  "transportation",
] as const;

/** State budget keys that hold only transit or highway spending, counted in full. */
export const STATE_MOBILITY_BUDGET_KEYS = ["publicTransit", "highways"] as const;

/** Neutral score (0-100) when a state has no transit or highway metric reading. */
export const DEFAULT_MOBILITY_SCORE = 50;

/** Weight of built infrastructure metrics vs. current enacted law funding (0.6 / 0.4). */
export const BUILT_NETWORK_WEIGHT = 0.6;
export const ACTIVE_FUNDING_WEIGHT = 0.4;

/**
 * Share of an infrastructure budget line that funds transit and highways,
 * federal and state alike.
 */
export const INFRA_MOBILITY_SLICE = 0.25;

/** Default baseline transit share of the household mobility pool when transit === highways. */
const BASE_FREIGHT_WEIGHT = HOUSEHOLD_CONSUMER_BASKET.freight ?? 0.03;
const BASE_VEHICLES_WEIGHT = HOUSEHOLD_CONSUMER_BASKET.vehicles ?? 0.06;
export const BASE_MOBILITY_POOL = BASE_FREIGHT_WEIGHT + BASE_VEHICLES_WEIGHT;
export const BASE_HOUSEHOLD_TRANSIT_SHARE = BASE_FREIGHT_WEIGHT / BASE_MOBILITY_POOL;

/**
 * Public transit operating procurement mix (sums to 1.0).
 * Logistics already buys `vehicles` (0.158) as its main fleet input, so transit
 * budgets fund local `freight` ops plus electrified rail/metro `energy` rather
 * than double-buying buses.
 */
export const TRANSIT_PUBLIC_MIX: Readonly<Partial<Record<CommodityType, number>>> = {
  freight: 0.85,
  energy: 0.15,
};

/**
 * Highway & road procurement mix (sums to 1.0): road/bridge construction,
 * aggregate/asphalt materials, DOT/highway patrol/maintenance vehicles, steel, and oil.
 */
export const HIGHWAY_PUBLIC_MIX: Readonly<Partial<Record<CommodityType, number>>> = {
  construction_services: 0.4,
  building_materials: 0.25,
  vehicles: 0.15,
  steel: 0.1,
  oil: 0.1,
};

/**
 * A state budget's annual transit and highway spending (native/yr): dedicated
 * mobility lines in full plus the mobility slice of whole infrastructure lines.
 */
export function sumStateTransportSpending(
  byCategory: Record<string, number> | undefined | null
): number {
  if (!byCategory) return 0;
  let total = 0;
  for (const key of STATE_MOBILITY_BUDGET_KEYS) total += finitePositive(byCategory[key]);
  for (const key of STATE_INFRASTRUCTURE_BUDGET_KEYS)
    total += INFRA_MOBILITY_SLICE * finitePositive(byCategory[key]);
  return total;
}

/**
 * Caps a state transport purchase outlay to the state/regional budget's real
 * available cash so state orders never overdraw, pull federal cash, or mint
 * money.
 */
export function clampStateTransportFunding(requestedAmount: number, availableCash: number): number {
  const req = finitePositive(requestedAmount);
  const avail = finitePositive(availableCash);
  return Math.min(req, avail);
}

/**
 * Resolves built transit and highway scores (0-100) from v2 political-board
 * readings (preferring a 70/30 blend of `infrastructure.highways` and
 * `infrastructure.condition`) with fallback to legacy `stateMetrics`.
 */
export function resolveBuiltMobilityScoresFromMetrics(input: {
  politicalBoard?: Readonly<Record<string, number | undefined>> | null;
  legacyInfrastructure?: {
    publicTransit?: { value?: number };
    roadCondition?: { value?: number };
    transportEfficiency?: { value?: number };
  } | null;
}): { transitScore?: number; highwayScore?: number } {
  const board = input.politicalBoard;
  if (board) {
    const transit = board["infrastructure.transit"];
    const hw = board["infrastructure.highways"];
    const cond = board["infrastructure.condition"];
    const highwayScore =
      typeof hw === "number" && typeof cond === "number"
        ? 0.7 * hw + 0.3 * cond
        : typeof hw === "number"
          ? hw
          : typeof cond === "number"
            ? cond
            : undefined;
    return {
      transitScore: typeof transit === "number" ? transit : undefined,
      highwayScore,
    };
  }
  const infra = input.legacyInfrastructure;
  return {
    transitScore: infra?.publicTransit?.value,
    highwayScore: infra?.roadCondition?.value ?? infra?.transportEfficiency?.value,
  };
}

/** Baseline poverty rate (%) where income-based transit-vs-auto tilt is neutral (0). */
export const NEUTRAL_POVERTY_RATE_PCT = 12;

/**
 * Low-minus-high gap of the income-weighted shares of a canonical 30/50/20
 * population, where the income tilt is neutral. State income shares are stored
 * income-weighted, so the neutral point must be too.
 */
const NEUTRAL_INCOME_SHARES = incomeBaseShares(DEFAULT_INCOME_POPULATION);
const NEUTRAL_INCOME_GAP = NEUTRAL_INCOME_SHARES.low - NEUTRAL_INCOME_SHARES.high;

export interface StateMobilityInput {
  stateId: string;
  countryId: string;
  population: number;
  /** Relative state GDP weight (positive) for localizing base federal freight. */
  gdpWeight: number;
  /** Built public transit score (0-100): `infrastructure.transit` or `publicTransit`. */
  transitScore?: number;
  /** Built highway/road score (0-100): `infrastructure.highways`/condition or `roadCondition`. */
  highwayScore?: number;
  /** Optional enacted transit funding index (0-100) from primary transit laws for immediate response. */
  transitFundingIndex?: number;
  /** Optional enacted highway funding index (0-100) from primary highway laws for immediate response. */
  highwayFundingIndex?: number;
  /**
   * Optional income-weighted tier shares summing to 1, as `StateBudget.incomeTaxShares`
   * stores them (`incomeBaseShares`), not population percentages.
   */
  incomeShares?: Partial<IncomeShares>;
  /** Optional state poverty rate (%) fallback when incomeShares is absent (neutral = 12%). */
  povertyRatePct?: number;
  /** Enacted state annual transport/infrastructure budget in anchor currency. */
  stateTransportAnnualAnchor: number;
  /**
   * Optional real cash currently held by this state/regional budget in anchor
   * currency. When supplied, per-turn state transport procurement is capped to
   * this balance so broke states never emit unfunded phantom orders.
   */
  stateTransportCashAnchor?: number;
}

export interface MobilityHouseholdWeights {
  freightWeight: number;
  vehiclesWeight: number;
}

export interface StateMobilityProfile {
  stateId: string;
  countryId: string;
  effectiveTransit: number;
  effectiveHighways: number;
  /** Share of household mobility pool spent on public transit (`freight`) before induced scaling. */
  transitShare: number;
  /** Share of state transport budget routed to public transit vs. highways (0.05..0.65). */
  stateTransitBudgetShare: number;
  /** Induced-demand multiplier on private vehicles from highway quality/spending (0.75..1.30). */
  highwayAutoFactor: number;
  /** Induced-demand multiplier on passenger transit from transit quality/spending (0.75..1.25). */
  transitRidershipFactor: number;
  /** Baseline-scaled household weights for `HOUSEHOLD_CONSUMER_BASKET` (pool = 0.09). */
  freightWeight: number;
  vehiclesWeight: number;
}

export interface StateTransportFundingEntry {
  stateId: string;
  countryId: string;
  /** Per-turn state transport procurement total in anchor currency. */
  fundingAnchor: number;
  lines: PublicPurchaseLine[];
  byBudgetLine: PublicBudgetLinePurchase[];
}

export interface EnactedTransportPolicyRow {
  scope?: "national" | "state";
  stateId?: string;
  countryId?: string;
  legislationTypeId: string;
  policyOptionIndex?: number;
}

const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

function finitePositive(x: number | undefined): number {
  return typeof x === "number" && Number.isFinite(x) && x > 0 ? x : 0;
}

function resolveScore(raw: number | undefined): number {
  return typeof raw === "number" && Number.isFinite(raw)
    ? clamp(raw, 0, 100)
    : DEFAULT_MOBILITY_SCORE;
}

/**
 * Extracts per-country and per-state transit/highway funding indexes (0-100)
 * from enacted `*.infrastructure.transit.primary` and `*.infrastructure.highways.primary`
 * law levels (0-4). Regional enactments supplement national levels at 0.5x,
 * matching `politicalLegislation/dynamics.ts`.
 */
export function extractTransportFundingIndexes(rows: readonly EnactedTransportPolicyRow[]): {
  nationalByCountry: Map<string, { transit?: number; highways?: number }>;
  regionalByState: Map<string, { transit?: number; highways?: number }>;
} {
  const nationalByCountry = new Map<string, { transit?: number; highways?: number }>();
  const regionalByState = new Map<string, { transit?: number; highways?: number }>();

  for (const row of rows) {
    const id = row.legislationTypeId;
    const axis = id.endsWith(".infrastructure.transit.primary")
      ? "transit"
      : id.endsWith(".infrastructure.highways.primary")
        ? "highways"
        : null;
    if (!axis) continue;
    const rawLevel = row.policyOptionIndex;
    if (typeof rawLevel !== "number" || !Number.isFinite(rawLevel)) continue;
    const index = clamp(rawLevel, 0, 4) * 25;

    const isStateScope =
      row.scope === "state" ||
      (row.scope == null &&
        typeof row.stateId === "string" &&
        row.stateId.length > 0 &&
        !row.stateId.includes("national") &&
        row.stateId !== "federal");

    if (isStateScope && row.stateId) {
      const entry = regionalByState.get(row.stateId) ?? {};
      entry[axis] = index;
      regionalByState.set(row.stateId, entry);
    } else {
      const countryId = (row.countryId ?? id.split(".")[0] ?? "").toUpperCase();
      if (!countryId) continue;
      const entry = nationalByCountry.get(countryId) ?? {};
      entry[axis] = index;
      nationalByCountry.set(countryId, entry);
    }
  }

  return { nationalByCountry, regionalByState };
}

/**
 * A state's enacted funding index (0-100): the national level plus half the
 * regional supplement. Undefined without a national row, so the state keeps its
 * built score: reading a missing national law as 0 would let enacting a
 * regional law lower the score below having no law rows at all.
 */
export function resolveStateTransportFundingIndexes(
  countryId: string,
  stateId: string,
  extracted: ReturnType<typeof extractTransportFundingIndexes>
): { transitFundingIndex?: number; highwayFundingIndex?: number } {
  const nat = extracted.nationalByCountry.get(countryId);
  const reg = extracted.regionalByState.get(stateId);
  const combine = (n: number | undefined, r: number | undefined): number | undefined =>
    n == null ? undefined : clamp(n + 0.5 * (r ?? 0), 0, 100);
  return {
    transitFundingIndex: combine(nat?.transit, reg?.transit),
    highwayFundingIndex: combine(nat?.highways, reg?.highways),
  };
}

/**
 * Income-composition shift to public transit share: lower-income / higher-poverty
 * populations rely more on public transit, while wealthier populations lean toward
 * private vehicles. Centered at 0 for the income-weighted shares of a canonical
 * 30/50/20 population, or 12% poverty.
 */
function incomeTransitShareShift(
  incomeShares?: Partial<IncomeShares>,
  povertyRatePct?: number
): number {
  if (incomeShares) {
    const lo = finitePositive(incomeShares.low);
    const mid = finitePositive(incomeShares.middle);
    const hi = finitePositive(incomeShares.high);
    const sum = lo + mid + hi;
    if (sum > 0) {
      const gap = (lo - hi) / sum - NEUTRAL_INCOME_GAP;
      return clamp(gap * 0.22, -0.08, 0.1);
    }
  }
  if (typeof povertyRatePct === "number" && Number.isFinite(povertyRatePct)) {
    const povDelta = (clamp(povertyRatePct, 0, 60) - NEUTRAL_POVERTY_RATE_PCT) / 100;
    return clamp(povDelta * 0.3, -0.08, 0.1);
  }
  return 0;
}

/** Computes one state's public transit vs. automobile/highway profile. */
export function computeStateMobilityProfile(input: StateMobilityInput): StateMobilityProfile {
  const builtTransit = resolveScore(input.transitScore);
  const builtHighways = resolveScore(input.highwayScore);

  const effectiveTransit =
    typeof input.transitFundingIndex === "number" && Number.isFinite(input.transitFundingIndex)
      ? clamp(
          BUILT_NETWORK_WEIGHT * builtTransit +
            ACTIVE_FUNDING_WEIGHT * clamp(input.transitFundingIndex, 0, 100),
          0,
          100
        )
      : builtTransit;
  const effectiveHighways =
    typeof input.highwayFundingIndex === "number" && Number.isFinite(input.highwayFundingIndex)
      ? clamp(
          BUILT_NETWORK_WEIGHT * builtHighways +
            ACTIVE_FUNDING_WEIGHT * clamp(input.highwayFundingIndex, 0, 100),
          0,
          100
        )
      : builtHighways;

  const contrast = (effectiveTransit - effectiveHighways) / 100;
  const incomeShift = incomeTransitShareShift(input.incomeShares, input.povertyRatePct);
  // Parity (T === H) with neutral income distribution preserves exact baseline 1/3 freight, 2/3 vehicles.
  const transitShare = clamp(
    BASE_HOUSEHOLD_TRANSIT_SHARE + 0.42 * contrast + incomeShift,
    0.08,
    0.68
  );
  const highwayAutoFactor = clamp(1 + 0.3 * ((effectiveHighways - 50) / 50), 0.75, 1.3);
  const transitRidershipFactor = clamp(1 + 0.25 * ((effectiveTransit - 50) / 50), 0.75, 1.25);

  const freightWeight = BASE_MOBILITY_POOL * transitShare * transitRidershipFactor;
  const vehiclesWeight = BASE_MOBILITY_POOL * (1 - transitShare) * highwayAutoFactor;
  // Real-world DOT calibration: neutral (T=H) -> 25% transit / 75% highways.
  const stateTransitBudgetShare = clamp(0.25 + 0.55 * contrast, 0.05, 0.65);

  return {
    stateId: input.stateId,
    countryId: input.countryId,
    effectiveTransit,
    effectiveHighways,
    transitShare,
    stateTransitBudgetShare,
    highwayAutoFactor,
    transitRidershipFactor,
    freightWeight,
    vehiclesWeight,
  };
}

/**
 * Computes basket-scaled household `freight` and `vehicles` weights for any
 * active household basket (preserving `HOUSEHOLD_CONSUMER_BASKET`'s 0.09 pool
 * or `CONSUMER_ECONOMY_BASKET`'s 0.08 pool without inventing spending).
 */
export function householdMobilityWeightsForBasket(
  basket: Readonly<Partial<Record<CommodityType, number>>>,
  profile: StateMobilityProfile
): MobilityHouseholdWeights {
  const pool = finitePositive(basket.freight) + finitePositive(basket.vehicles);
  const activePool = pool > 0 ? pool : BASE_MOBILITY_POOL;
  return {
    freightWeight: activePool * profile.transitShare * profile.transitRidershipFactor,
    vehiclesWeight: activePool * (1 - profile.transitShare) * profile.highwayAutoFactor,
  };
}

/**
 * Applies per-state public transit (`freight`) vs. automobile (`vehicles`)
 * weights onto a standard `HouseholdSpec`'s products, adding `freight` cleanly
 * if the active basket omitted it (e.g. `CONSUMER_ECONOMY_BASKET`).
 */
export function applyMobilityWeightsToProducts(input: {
  products: readonly HouseholdSpec["products"][number][];
  mobilityWeights: MobilityHouseholdWeights;
  stateId: string;
  countryId: string;
  referencePrice: (commodity: CommodityType, stateId: string) => number | null;
  priceHeadroom: number;
}): HouseholdSpec["products"][number][] {
  const { mobilityWeights, stateId, countryId } = input;
  let hasFreight = false;
  const next = input.products.map((p) => {
    if (p.commodity === "freight") {
      hasFreight = true;
      return { ...p, weight: mobilityWeights.freightWeight };
    }
    if (p.commodity === "vehicles") {
      return { ...p, weight: mobilityWeights.vehiclesWeight };
    }
    return p;
  });
  if (!hasFreight && mobilityWeights.freightWeight > 0) {
    const px = input.referencePrice("freight", stateId);
    if (px != null && Number.isFinite(px) && px > 0) {
      next.push({
        commodity: "freight",
        book: shadowBook(`state:${stateId}`, "freight", countryId),
        maximumUnitPrice: px * input.priceHeadroom,
        weight: mobilityWeights.freightWeight,
      });
    }
  }
  return next;
}

export interface FundingEntryWithBudgetLines {
  countryId: string;
  fundingLocal: number;
  lines: PublicPurchaseLine[];
  byBudgetLine: PublicBudgetLinePurchase[];
}

function bookForPublicCommodity(
  commodity: CommodityType,
  countryId: string,
  stateId?: string
): string {
  const rawBook = isStateScopedCommodity(commodity) && stateId ? `state:${stateId}` : "world";
  return shadowBook(rawBook, commodity, countryId);
}

function mergePurchaseLines(
  byBudgetLine: readonly PublicBudgetLinePurchase[]
): PublicPurchaseLine[] {
  const merged = new Map<string, PublicPurchaseLine>();
  for (const row of byBudgetLine) {
    if (!(row.amountLocal > 0)) continue;
    const key = carryLineKey(row.commodity, row.book, row.stateId);
    const existing = merged.get(key);
    if (existing) {
      existing.amountLocal += row.amountLocal;
    } else {
      merged.set(key, {
        commodity: row.commodity,
        book: row.book,
        ...(row.stateId ? { stateId: row.stateId } : {}),
        amountLocal: row.amountLocal,
      });
    }
  }
  return [...merged.values()];
}

/**
 * Reallocates `INFRA_MOBILITY_SLICE` (25%) of each country's existing federal
 * `infrastructure` budget between state-tagged Public Transit and Highways
 * (exact zero-sum on federal funding) and returns enacted state transport
 * procurement separately per state so state orders are funded strictly from
 * each state/regional budget — never from federal cash and never by minting.
 */
export function applyPublicMobilityFunding<T extends FundingEntryWithBudgetLines>(input: {
  funding: readonly T[];
  states: readonly StateMobilityInput[];
  plantShareByCountry: ReadonlyMap<string, number>;
  turnsPerYear: number;
  basket?: Readonly<Partial<Record<CommodityType, number>>>;
}): {
  funding: T[];
  stateTransportFunding: StateTransportFundingEntry[];
  profilesByState: Map<string, StateMobilityProfile>;
  householdWeightsByState: Map<string, MobilityHouseholdWeights>;
} {
  if (!Number.isFinite(input.turnsPerYear) || input.turnsPerYear <= 0) {
    throw new Error("Invalid turns per year");
  }
  const activeBasket = input.basket ?? HOUSEHOLD_CONSUMER_BASKET;
  const profilesByState = new Map<string, StateMobilityProfile>();
  const householdWeightsByState = new Map<string, MobilityHouseholdWeights>();
  const statesByCountry = new Map<
    string,
    Array<{ state: StateMobilityInput; profile: StateMobilityProfile }>
  >();

  for (const state of [...input.states].sort((a, b) =>
    a.countryId === b.countryId
      ? a.stateId < b.stateId
        ? -1
        : a.stateId > b.stateId
          ? 1
          : 0
      : a.countryId < b.countryId
        ? -1
        : 1
  )) {
    const profile = computeStateMobilityProfile(state);
    profilesByState.set(state.stateId, profile);
    householdWeightsByState.set(
      state.stateId,
      householdMobilityWeightsForBasket(activeBasket, profile)
    );
    const list = statesByCountry.get(state.countryId) ?? [];
    list.push({ state, profile });
    statesByCountry.set(state.countryId, list);
  }

  const nextFunding = input.funding.map((entry) => {
    const countryStates = statesByCountry.get(entry.countryId) ?? [];
    if (countryStates.length === 0) return entry;

    const nextByBudgetLine: PublicBudgetLinePurchase[] = [];
    let fedInfraTotal = 0;

    // 1. Preserve all non-infrastructure federal budget lines untouched; collect federal infra total.
    for (const row of entry.byBudgetLine) {
      if (row.category === "infrastructure") {
        fedInfraTotal += finitePositive(row.amountLocal);
      } else {
        nextByBudgetLine.push({
          ...row,
          book: shadowBook(row.book, row.commodity, entry.countryId),
        });
      }
    }

    const totalGdpWeight = countryStates.reduce(
      (sum, s) => sum + Math.max(0, finitePositive(s.state.gdpWeight)),
      0
    );
    const gdpShareOf = (s: StateMobilityInput) =>
      totalGdpWeight > 0
        ? Math.max(0, finitePositive(s.gdpWeight)) / totalGdpWeight
        : 1 / countryStates.length;

    // 2. Reallocate federal `infrastructure`: 75% stays in base civil/materials (with freight localized),
    //    25% shifts dynamically between state-tagged Public Transit & Highways (exact sum preserved!).
    if (fedInfraTotal > 0) {
      const coreScale = 1 - INFRA_MOBILITY_SLICE;
      let unlocalizedFedFreight = 0;
      for (const row of entry.byBudgetLine) {
        if (row.category !== "infrastructure") continue;
        const scaled = finitePositive(row.amountLocal) * coreScale;
        if (!(scaled > 0)) continue;
        if (row.commodity === "freight") {
          const rowStateId =
            row.stateId ?? (row.book.startsWith("state:") ? row.book.slice(6) : undefined);
          if (rowStateId) {
            nextByBudgetLine.push({
              category: "infrastructure",
              commodity: "freight",
              book: shadowBook(`state:${rowStateId}`, "freight", entry.countryId),
              stateId: rowStateId,
              amountLocal: scaled,
            });
          } else {
            unlocalizedFedFreight += scaled;
          }
        } else {
          nextByBudgetLine.push({
            ...row,
            book: shadowBook(row.book, row.commodity, entry.countryId),
            amountLocal: scaled,
          });
        }
      }
      if (unlocalizedFedFreight > 0) {
        for (const { state } of countryStates) {
          const amountLocal = unlocalizedFedFreight * gdpShareOf(state);
          if (amountLocal > 0) {
            nextByBudgetLine.push({
              category: "infrastructure",
              commodity: "freight",
              book: shadowBook(`state:${state.stateId}`, "freight", entry.countryId),
              stateId: state.stateId,
              amountLocal,
            });
          }
        }
      }

      const mobilityFedPool = fedInfraTotal * INFRA_MOBILITY_SLICE;
      const weighted = countryStates.map(({ state, profile }) => {
        const pop = Math.max(1, finitePositive(state.population));
        return {
          state,
          profile,
          transitW: pop * Math.max(5, profile.effectiveTransit),
          highwayW: pop * Math.max(5, profile.effectiveHighways),
        };
      });
      const totTransitW = weighted.reduce((sum, w) => sum + w.transitW, 0);
      const totHighwayW = weighted.reduce((sum, w) => sum + w.highwayW, 0);
      const natContrast = (totTransitW - totHighwayW) / Math.max(1, totTransitW + totHighwayW);
      const natTransitShare = clamp(0.25 + 0.55 * natContrast, 0.05, 0.65);

      const fedTransitPool = mobilityFedPool * natTransitShare;
      const fedHighwayPool = mobilityFedPool * (1 - natTransitShare);

      for (const { state, transitW } of weighted) {
        const stateFedTransit = totTransitW > 0 ? (fedTransitPool * transitW) / totTransitW : 0;
        if (!(stateFedTransit > 0)) continue;
        for (const [commodity, weight] of Object.entries(TRANSIT_PUBLIC_MIX) as [
          CommodityType,
          number,
        ][]) {
          const amountLocal = stateFedTransit * weight;
          if (!(amountLocal > 0)) continue;
          nextByBudgetLine.push({
            category: "infrastructure",
            commodity,
            book: bookForPublicCommodity(commodity, entry.countryId, state.stateId),
            ...(commodity === "freight" ? { stateId: state.stateId } : {}),
            amountLocal,
          });
        }
      }
      if (fedHighwayPool > 0) {
        for (const [commodity, weight] of Object.entries(HIGHWAY_PUBLIC_MIX) as [
          CommodityType,
          number,
        ][]) {
          const amountLocal = fedHighwayPool * weight;
          if (!(amountLocal > 0)) continue;
          nextByBudgetLine.push({
            category: "infrastructure",
            commodity,
            book: bookForPublicCommodity(
              commodity,
              entry.countryId,
              countryStates[0]?.state.stateId
            ),
            amountLocal,
          });
        }
      }
    }

    const lines = mergePurchaseLines(nextByBudgetLine);
    return {
      ...entry,
      lines,
      byBudgetLine: nextByBudgetLine,
      fundingLocal: lines.reduce((sum, l) => sum + l.amountLocal, 0),
    };
  });

  // 3. Build separate per-state transport procurement entries funded strictly
  //    from each state/regional budget (never mixed into the federal wallet).
  const stateTransportFunding: StateTransportFundingEntry[] = [];
  for (const [countryId, countryStates] of statesByCountry) {
    const rawPlantShare = input.plantShareByCountry.get(countryId) ?? 0;
    const plantShare = Number.isFinite(rawPlantShare) ? clamp(rawPlantShare, 0, 1) : 0;
    if (!(plantShare > 0)) continue;
    for (const { state, profile } of countryStates) {
      const annual = finitePositive(state.stateTransportAnnualAnchor);
      const requested = (annual / input.turnsPerYear) * plantShare;
      const perTurn =
        state.stateTransportCashAnchor !== undefined
          ? clampStateTransportFunding(requested, state.stateTransportCashAnchor)
          : requested;
      if (!(perTurn > 0)) continue;
      const transitSpend = perTurn * profile.stateTransitBudgetShare;
      const highwaySpend = perTurn * (1 - profile.stateTransitBudgetShare);
      const stateByBudgetLine: PublicBudgetLinePurchase[] = [];

      for (const [commodity, weight] of Object.entries(TRANSIT_PUBLIC_MIX) as [
        CommodityType,
        number,
      ][]) {
        const amountLocal = transitSpend * weight;
        if (!(amountLocal > 0)) continue;
        stateByBudgetLine.push({
          category: "state_transit",
          commodity,
          book: bookForPublicCommodity(commodity, countryId, state.stateId),
          ...(commodity === "freight" ? { stateId: state.stateId } : {}),
          amountLocal,
        });
      }
      for (const [commodity, weight] of Object.entries(HIGHWAY_PUBLIC_MIX) as [
        CommodityType,
        number,
      ][]) {
        const amountLocal = highwaySpend * weight;
        if (!(amountLocal > 0)) continue;
        stateByBudgetLine.push({
          category: "state_highways",
          commodity,
          book: bookForPublicCommodity(commodity, countryId, state.stateId),
          amountLocal,
        });
      }
      const lines = mergePurchaseLines(stateByBudgetLine);
      const fundingAnchor = lines.reduce((sum, l) => sum + l.amountLocal, 0);
      if (!(fundingAnchor > 0)) continue;
      stateTransportFunding.push({
        stateId: state.stateId,
        countryId,
        fundingAnchor,
        lines,
        byBudgetLine: stateByBudgetLine,
      });
    }
  }

  return {
    funding: nextFunding,
    stateTransportFunding,
    profilesByState,
    householdWeightsByState,
  };
}
