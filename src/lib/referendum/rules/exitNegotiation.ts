/**
 * Bilateral exit negotiation terms, fiscal split previews, and consent-vote
 * modifiers for passed independence or reunification referendums. Pure.
 */
/**
 * Every successor keeps using its parent's money, so the choice is who stands
 * behind it: a formal union the parent backs, or use of the currency without one.
 */
export type CurrencyTransition = "keep_union_peg" | "shared_currency_2yr";
export type MilitaryBaseLease = "evacuate" | "lease_5yr" | "joint_command";
export type TradeRegime = "customs_union" | "fta" | "standard_border";

export interface ExitTerms {
  /** Percent of population/GDP pro-rata sovereign debt assumed by successor (0..200). */
  debtSharePct: number;
  /** Percent of pro-rata national treasury cash/reserves transferred (0..150). */
  treasuryAssetSplitPct: number;
  currencyTransition: CurrencyTransition;
  militaryBaseLease: MilitaryBaseLease;
  tradeRegime: TradeRegime;
  transitionTurns: 12 | 24 | 48;
}

export interface ExitNegotiationState {
  status: "open" | "agreed" | "deadlocked" | "withdrawn";
  revision: number;
  deadlineTurn: number;
  proposedBy: "regional" | "national";
  acceptedBy: {
    regionalRevision?: number;
    nationalRevision?: number;
  };
  terms: ExitTerms;
  /** Turn independence took effect on these terms. */
  effectiveTurn?: number;
}

export const EXIT_NEGOTIATION_WINDOW_TURNS = 24;

export const DEFAULT_EXIT_TERMS: ExitTerms = {
  debtSharePct: 100,
  treasuryAssetSplitPct: 100,
  currencyTransition: "shared_currency_2yr",
  militaryBaseLease: "lease_5yr",
  tradeRegime: "fta",
  transitionTurns: 24,
};

export function validateExitTerms(
  terms: ExitTerms
): { ok: true; terms: ExitTerms } | { ok: false; error: string } {
  if (!Number.isFinite(terms.debtSharePct) || terms.debtSharePct < 0 || terms.debtSharePct > 200) {
    return { ok: false, error: "Debt share must be between 0% and 200% of pro-rata." };
  }
  if (
    !Number.isFinite(terms.treasuryAssetSplitPct) ||
    terms.treasuryAssetSplitPct < 0 ||
    terms.treasuryAssetSplitPct > 150
  ) {
    return { ok: false, error: "Treasury asset split must be between 0% and 150% of pro-rata." };
  }
  if (
    terms.currencyTransition !== "keep_union_peg" &&
    terms.currencyTransition !== "shared_currency_2yr"
  ) {
    return { ok: false, error: "Invalid currency transition option." };
  }
  if (
    terms.militaryBaseLease !== "evacuate" &&
    terms.militaryBaseLease !== "lease_5yr" &&
    terms.militaryBaseLease !== "joint_command"
  ) {
    return { ok: false, error: "Invalid military base arrangement." };
  }
  if (
    terms.tradeRegime !== "customs_union" &&
    terms.tradeRegime !== "fta" &&
    terms.tradeRegime !== "standard_border"
  ) {
    return { ok: false, error: "Invalid trade regime option." };
  }
  if (
    terms.transitionTurns !== 12 &&
    terms.transitionTurns !== 24 &&
    terms.transitionTurns !== 48
  ) {
    return { ok: false, error: "Transition period must be 12, 24, or 48 turns." };
  }
  return { ok: true, terms };
}

/** Opening investor confidence lost by a new country with nobody behind its currency. */
export const UNBACKED_CURRENCY_CONFIDENCE_LOSS = 12;
const BASE_LEASE_YEARS = 5;
/** Yearly rent as a share of the region's pro rata slice of the parent's defense budget. */
const BASE_RENT_SHARE = 0.05;

/** The three shares a split uses. Only the economy itself always follows GDP. */
export function exitSplitWeights(
  gdpShare: number,
  terms?: ExitTerms
): { economy: number; debt: number; cash: number } {
  const scaled = (pct: number) => Math.max(0, Math.min(0.95, gdpShare * (pct / 100)));
  return {
    economy: gdpShare,
    debt: terms ? scaled(terms.debtSharePct) : gdpShare,
    cash: terms ? scaled(terms.treasuryAssetSplitPct) : gdpShare,
  };
}

/** Five years of base rent, paid on independence out of cash the parent has left. */
export function baseLeasePayment(args: {
  terms?: ExitTerms;
  parentDefenseLine: number;
  gdpShare: number;
  parentCash: number;
}): number {
  if (args.terms?.militaryBaseLease !== "lease_5yr") return 0;
  const rent = args.parentDefenseLine * args.gdpShare * BASE_RENT_SHARE * BASE_LEASE_YEARS;
  return Math.round(Math.max(0, Math.min(rent, args.parentCash)));
}

export type ExitSide = "regional" | "national";

/** How good the terms are for one side, in percentage points of a pro rata share. */
export function exitTermsScore(side: ExitSide, terms: ExitTerms): number {
  const money = terms.debtSharePct - 100 - (terms.treasuryAssetSplitPct - 100);
  const bases =
    terms.militaryBaseLease === "joint_command"
      ? 5
      : terms.militaryBaseLease === "evacuate"
        ? -5
        : 0;
  const trade = terms.tradeRegime === "customs_union" ? 4 : terms.tradeRegime === "fta" ? 2 : -6;
  return (side === "national" ? money + bases : -money - bases) + trade;
}

/**
 * What a government run by the game does with the terms on the table: accept a
 * fair offer, otherwise meet halfway. It gives a little more ground each round,
 * so talks end in a deal or a deliberate refusal and never in silence.
 */
export function automatedExitReply(
  side: ExitSide,
  terms: ExitTerms,
  revision: number
): { action: "accept" } | { action: "counter"; terms: ExitTerms } {
  const tolerance = Math.min(40, 8 + 4 * Math.max(0, revision));
  if (exitTermsScore(side, terms) >= -tolerance) return { action: "accept" };
  const ideal = side === "national" ? { debt: 110, cash: 90 } : { debt: 90, cash: 110 };
  const halfway = (value: number, goal: number) => Math.round((value + goal) / 2 / 5) * 5;
  return {
    action: "counter",
    terms: {
      ...terms,
      debtSharePct: halfway(terms.debtSharePct, ideal.debt),
      treasuryAssetSplitPct: halfway(terms.treasuryAssetSplitPct, ideal.cash),
      tradeRegime: terms.tradeRegime === "standard_border" ? "fta" : terms.tradeRegime,
    },
  };
}

export interface ExitFiscalPreview {
  successorDebt: number;
  parentDebtRemaining: number;
  successorCash: number;
  parentCashRemaining: number;
  debtWeightFraction: number;
  cashWeightFraction: number;
}

/** Preview parent and successor debt/cash outcomes for negotiated terms. */
export function computeExitFiscalPreview(args: {
  terms: ExitTerms;
  parentDebtPrincipal: number;
  parentTreasuryCash: number;
  regionGdpShare: number;
}): ExitFiscalPreview {
  const share = Math.max(0.001, Math.min(0.999, args.regionGdpShare));
  const debtWeightFraction = Math.min(0.95, Math.max(0, share * (args.terms.debtSharePct / 100)));
  const cashWeightFraction = Math.min(
    0.95,
    Math.max(0, share * (args.terms.treasuryAssetSplitPct / 100))
  );
  const successorDebt = Math.round(Math.max(0, args.parentDebtPrincipal) * debtWeightFraction);
  const parentDebtRemaining = Math.max(0, Math.round(args.parentDebtPrincipal) - successorDebt);
  const successorCash = Math.round(Math.max(0, args.parentTreasuryCash) * cashWeightFraction);
  const parentCashRemaining = Math.max(0, Math.round(args.parentTreasuryCash) - successorCash);
  return {
    successorDebt,
    parentDebtRemaining,
    successorCash,
    parentCashRemaining,
    debtWeightFraction: Math.round(debtWeightFraction * 10000) / 10000,
    cashWeightFraction: Math.round(cashWeightFraction * 10000) / 10000,
  };
}

/**
 * Consent-bill vote force modifier [-15, +15].
 * Balanced pro-rata terms ease moderate passage; punitive or lopsided terms stiffen opposition.
 */
export function negotiationConsentModifier(terms?: ExitTerms): number {
  if (!terms) return 0;
  let score = 0;
  const debtDeviation = Math.abs(terms.debtSharePct - 100);
  const cashDeviation = Math.abs(terms.treasuryAssetSplitPct - 100);
  if (debtDeviation <= 15 && cashDeviation <= 15) score += 8;
  else score -= Math.min(12, Math.round((debtDeviation + cashDeviation) / 12));

  if (terms.tradeRegime === "customs_union") score += 4;
  else if (terms.tradeRegime === "fta") score += 2;
  else score -= 3;

  if (terms.militaryBaseLease === "joint_command") score += 3;
  else if (terms.militaryBaseLease === "evacuate") score -= 2;

  return Math.max(-15, Math.min(15, score));
}
