import type { CurrencyCode } from "@/lib/constants/currencies";
import type { FundedSovereignCouponClaim } from "@/lib/db/types/budget";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { perTurnCouponPayment } from "@/lib/constants/bonds";

export interface SovereignCouponCorporationQuote {
  id: string;
  countryId: string;
  currencyCode: CurrencyCode;
  localPerAnchor: number;
  currencyFieldPresent: boolean;
  currencyFieldValue?: string | null;
  currencyUsesCountryFallback: boolean;
  bankPropCharterActive?: boolean;
  bankPropCurrencyCode?: CurrencyCode;
  bankPropLocalPerAnchor?: number;
}

export interface SovereignCouponBondSnapshot {
  id: string;
  countryId?: string;
  currencyCode?: CurrencyCode;
  couponRate: number;
  publicFloat: number;
  holders: Array<{
    kind: "character" | "imperial" | "corporation" | "fund" | "npp" | "bank";
    id?: string;
    units: number;
    bankPropBook?: boolean;
  }>;
}

/** Pure holder snapshot calculation. Database ids and mutable docs stay in the shell. */
export function freezeSovereignCouponClaim(input: {
  bond: SovereignCouponBondSnapshot;
  turn: number;
  anchorRate: number;
  forexEnabled: boolean;
  corporateQuotes: ReadonlyMap<string, SovereignCouponCorporationQuote>;
}): FundedSovereignCouponClaim | null {
  const { bond, turn, anchorRate, forexEnabled, corporateQuotes } = input;
  const currencyCode = bond.currencyCode ?? "USD";
  const perUnit = perTurnCouponPayment(bond.couponRate, BOND_UNIT_FACE_VALUE);
  const amount = (units: number) => perUnit * Math.max(0, units);
  const holders: FundedSovereignCouponClaim["holders"] = [];
  if (bond.publicFloat > 0) {
    const amountLocal = amount(bond.publicFloat);
    holders.push({
      kind: "publicFloat",
      amountLocal,
      amountAnchor: amountLocal / anchorRate,
      currencyCode,
    });
  }
  for (const holder of bond.holders ?? []) {
    if (holder.kind === "bank" || holder.units <= 0) continue;
    const amountLocal = amount(holder.units);
    const base = { amountLocal, amountAnchor: amountLocal / anchorRate };
    const id = holder.id;
    if (!id) continue;
    if (holder.kind === "corporation") {
      const quote = corporateQuotes.get(id);
      if (!quote) throw new Error(`Missing corporate FX quote for sovereign coupon ${bond.id}`);
      if (holder.bankPropBook === true && quote.bankPropCharterActive === true) {
        if (
          !quote.bankPropCurrencyCode ||
          !Number.isFinite(quote.bankPropLocalPerAnchor) ||
          (quote.bankPropLocalPerAnchor ?? 0) <= 0
        ) {
          throw new Error(`Missing active bank charter FX quote for sovereign coupon ${bond.id}`);
        }
        holders.push({
          ...base,
          kind: "corporation",
          id,
          currencyCode,
          payeeCurrencyCode: quote.bankPropCurrencyCode,
          payeeLocalPerAnchor: quote.bankPropLocalPerAnchor,
          bankPropBook: true,
        });
      } else {
        holders.push({
          ...base,
          kind: "corporation",
          id,
          currencyCode,
          payeeCurrencyCode: quote.currencyCode,
          payeeLocalPerAnchor: quote.localPerAnchor,
          payeeCountryId: quote.countryId,
          payeeCurrencyFieldPresent: quote.currencyFieldPresent,
          payeeCurrencyFieldValue: quote.currencyFieldValue,
          payeeCurrencyUsesCountryFallback: quote.currencyUsesCountryFallback,
        });
      }
    } else if (holder.kind === "character" || holder.kind === "imperial") {
      holders.push({
        ...base,
        kind: holder.kind,
        id,
        currencyCode,
        personalBalancePath: forexEnabled
          ? `currencyBalances.personal.${currencyCode}`
          : "cashOnHand",
      });
    } else if (holder.kind === "fund") holders.push({ ...base, kind: "fund", id });
    else if (holder.kind === "npp") holders.push({ ...base, kind: "npp", id });
  }
  const amountLocal = holders.reduce((sum, row) => sum + row.amountLocal, 0);
  if (!(amountLocal > 0)) return null;
  return {
    id: `sovereign-coupon:${bond.id}:${turn}`,
    bondId: bond.id,
    dueTurn: turn,
    countryId: String(bond.countryId ?? ""),
    currencyCode,
    amountLocal,
    anchorRate,
    holders,
  };
}

/**
 * Which grouped claim a coupon holder's leg joins. Players hold real money and
 * settle first under the fiscal scale's debt service split, so their legs
 * stay apart from the bond pool, index funds and NPPs.
 */
export type SovereignCouponPayeeGroup = "player" | "market";

const PLAYER_PAYEE_KINDS: ReadonlySet<string> = new Set(["character", "imperial", "corporation"]);

export const SOVEREIGN_COUPON_PLAYER_HOLDER_KINDS: readonly FundedSovereignCouponClaim["holders"][number]["kind"][] =
  ["character", "imperial", "corporation"];

export const MIN_PARTIAL_SOVEREIGN_COUPON_LOCAL = 1;
export const MIN_PARTIAL_SOVEREIGN_COUPON_SHARE = 1e-6;
export const SOVEREIGN_COUPON_REMAINING_EPS = 1e-9;

export function sovereignCouponPayeeGroup(
  kind: FundedSovereignCouponClaim["holders"][number]["kind"]
): SovereignCouponPayeeGroup {
  return PLAYER_PAYEE_KINDS.has(kind) ? "player" : "market";
}

export function sovereignCouponHasPlayerHolder(claim: {
  holders: ReadonlyArray<{ kind: string }>;
}): boolean {
  return claim.holders.some((holder) => PLAYER_PAYEE_KINDS.has(holder.kind));
}

/**
 * Settlement priority for funded sovereign coupons: claims carrying any
 * player-money holder settle ahead of synthetic-only claims, oldest due turn
 * first within each tier, preserving book order on ties.
 */
export function sovereignCouponSettlementOrder<
  C extends { dueTurn: number; holders: ReadonlyArray<{ kind: string }> },
>(claims: readonly C[]): C[] {
  return [...claims].sort(
    (a, b) =>
      Number(sovereignCouponHasPlayerHolder(b)) - Number(sovereignCouponHasPlayerHolder(a)) ||
      a.dueTurn - b.dueTurn
  );
}

/** Unpaid local amount still owed on an open claim after any prior partial paydowns. */
export function remainingSovereignCouponLocal(
  claim: Pick<FundedSovereignCouponClaim, "amountLocal">,
  alreadyPaidLocal: number | undefined
): number {
  const total = Number.isFinite(claim.amountLocal) ? Math.max(0, claim.amountLocal) : 0;
  if (!(total > 0)) return 0;
  const paid =
    typeof alreadyPaidLocal === "number" && Number.isFinite(alreadyPaidLocal)
      ? Math.max(0, Math.min(total, alreadyPaidLocal))
      : 0;
  const remaining = total - paid;
  return remaining <= Math.max(SOVEREIGN_COUPON_REMAINING_EPS, total * 1e-12) ? 0 : remaining;
}

/** Unpaid share of an open claim in [0, 1], shared by settlement and arrears views. */
export function remainingSovereignCouponFraction(
  claim: Pick<FundedSovereignCouponClaim, "amountLocal">,
  alreadyPaidLocal: number | undefined
): number {
  const total = Number.isFinite(claim.amountLocal) ? Math.max(0, claim.amountLocal) : 0;
  if (!(total > 0)) return 0;
  return remainingSovereignCouponLocal(claim, alreadyPaidLocal) / total;
}

export interface SovereignCouponInstallmentPlan {
  /** Scaled claim carrying the exact holder legs and local total for this payout. */
  installment: FundedSovereignCouponClaim;
  /** Cumulative local amount paid after this payout lands. */
  paidLocalAfter: number;
  /** True when this payout retires the remaining balance and closes the claim. */
  completesClaim: boolean;
  /** True when this payout is a partial paydown that leaves the claim open. */
  isPartial: boolean;
}

/**
 * Plan a full payoff or pro-rata partial paydown against a frozen coupon claim.
 * Cumulative-difference scaling keeps every installment double-entry balanced
 * in native currency and anchor and retires 100% of the original frozen claim
 * across installments without mutating the frozen quote.
 */
export function planSovereignCouponInstallment(input: {
  claim: FundedSovereignCouponClaim;
  alreadyPaidLocal: number | undefined;
  availableCashLocal: number;
  allowPartial: boolean;
}): SovereignCouponInstallmentPlan | null {
  const { claim, availableCashLocal, allowPartial } = input;
  const totalLocal = Number.isFinite(claim.amountLocal) ? claim.amountLocal : 0;
  if (!(totalLocal > 0) || !Number.isFinite(availableCashLocal) || !(availableCashLocal > 0))
    return null;
  const paidBefore =
    typeof input.alreadyPaidLocal === "number" && Number.isFinite(input.alreadyPaidLocal)
      ? Math.max(0, Math.min(totalLocal, input.alreadyPaidLocal))
      : 0;
  const remainingLocal = remainingSovereignCouponLocal(claim, paidBefore);
  if (!(remainingLocal > 0)) return null;

  const priorRatio = paidBefore / totalLocal;
  const buildHolders = (nextRatio: number) =>
    claim.holders.map((holder) => ({
      ...holder,
      amountLocal: holder.amountLocal * nextRatio - holder.amountLocal * priorRatio,
      amountAnchor: holder.amountAnchor * nextRatio - holder.amountAnchor * priorRatio,
    }));

  if (
    availableCashLocal + Math.max(SOVEREIGN_COUPON_REMAINING_EPS, totalLocal * 1e-12) >=
    remainingLocal
  ) {
    if (paidBefore === 0) {
      if (claim.amountLocal > availableCashLocal) return null;
      return {
        installment: claim,
        paidLocalAfter: totalLocal,
        completesClaim: true,
        isPartial: false,
      };
    }
    let holders = buildHolders(1);
    let installmentLocal = holders.reduce((sum, holder) => sum + holder.amountLocal, 0);
    if (installmentLocal > availableCashLocal) {
      const capRatio = availableCashLocal / installmentLocal;
      holders = holders.map((holder) => ({
        ...holder,
        amountLocal: holder.amountLocal * capRatio,
        amountAnchor: holder.amountAnchor * capRatio,
      }));
      installmentLocal = holders.reduce((sum, holder) => sum + holder.amountLocal, 0);
    }
    if (!(installmentLocal > 0) || installmentLocal > availableCashLocal) return null;
    if (
      claim.holders.some(
        (original, index) =>
          original.amountLocal > 0 &&
          (!(holders[index]!.amountLocal > 0) || !(holders[index]!.amountAnchor > 0))
      )
    )
      return null;
    return {
      installment: { ...claim, amountLocal: installmentLocal, holders },
      paidLocalAfter: totalLocal,
      completesClaim: true,
      isPartial: false,
    };
  }

  if (!allowPartial) return null;
  const minLocal =
    totalLocal >= MIN_PARTIAL_SOVEREIGN_COUPON_LOCAL
      ? MIN_PARTIAL_SOVEREIGN_COUPON_LOCAL
      : totalLocal * 0.01;
  if (
    availableCashLocal < minLocal ||
    availableCashLocal / totalLocal < MIN_PARTIAL_SOVEREIGN_COUPON_SHARE
  )
    return null;

  const nextRatio = Math.min(1, (paidBefore + availableCashLocal) / totalLocal);
  if (nextRatio <= priorRatio) return null;
  let holders = buildHolders(nextRatio);
  let installmentLocal = holders.reduce((sum, holder) => sum + holder.amountLocal, 0);
  if (installmentLocal > availableCashLocal) {
    const safeNextRatio = Math.min(1, (paidBefore + availableCashLocal * (1 - 1e-12)) / totalLocal);
    if (safeNextRatio <= priorRatio) return null;
    holders = buildHolders(safeNextRatio);
    installmentLocal = holders.reduce((sum, holder) => sum + holder.amountLocal, 0);
  }
  if (!(installmentLocal > 0) || installmentLocal > availableCashLocal) return null;
  if (
    claim.holders.some(
      (original, index) =>
        original.amountLocal > 0 &&
        (!(holders[index]!.amountLocal > 0) || !(holders[index]!.amountAnchor > 0))
    )
  )
    return null;
  const paidLocalAfter = Math.min(totalLocal, paidBefore + installmentLocal);
  const completesClaim = remainingSovereignCouponLocal(claim, paidLocalAfter) === 0;
  return {
    installment: { ...claim, amountLocal: installmentLocal, holders },
    paidLocalAfter: completesClaim ? totalLocal : paidLocalAfter,
    completesClaim,
    isPartial: !completesClaim,
  };
}

/**
 * Stands in for the bond id of a grouped claim, so a grouped claim id has the
 * same `sovereign-coupon:<token>:<dueTurn>` shape as a per-bond one. Budget ids
 * and currency codes never contain `~` or `:`.
 */
export function sovereignCouponGroupToken(
  budgetId: string,
  currencyCode: string,
  group: SovereignCouponPayeeGroup
): string {
  return `grp~${budgetId}~${currencyCode}~${group}`;
}

/** Prefix every grouped token of one budget starts with. */
export const sovereignCouponGroupTokenPrefix = (budgetId: string) => `grp~${budgetId}~`;

/** A holder leg is the same payee, under the same frozen quote, when every field but the amounts match. */
function payeeKey(holder: FundedSovereignCouponClaim["holders"][number]): string {
  return JSON.stringify([
    holder.kind,
    holder.id ?? null,
    holder.currencyCode ?? null,
    holder.payeeCurrencyCode ?? null,
    holder.payeeLocalPerAnchor ?? null,
    holder.payeeCountryId ?? null,
    holder.payeeCurrencyFieldPresent ?? null,
    holder.payeeCurrencyFieldValue === undefined ? "u" : holder.payeeCurrencyFieldValue,
    holder.payeeCurrencyUsesCountryFallback ?? null,
    holder.personalBalancePath ?? null,
    holder.bankPropBook ?? null,
  ]);
}

/** One grouped claim and the per-bond claims folded into it. */
export interface GroupedSovereignCouponClaim {
  claim: FundedSovereignCouponClaim;
  group: SovereignCouponPayeeGroup;
  /** Bonds whose legs it carries, in fold order. */
  bondIds: string[];
}

/**
 * Fold per-bond coupon claims into one claim per due turn, currency, frozen
 * native quote and payee group. Each payee's legs are summed in input order,
 * so a payee is owed exactly what its per-bond legs added up to and the claim
 * amount is the sum of its legs, as a frozen claim's always is.
 *
 * `idSuffix` is appended to every grouped id (the one-time heal names its
 * claims apart from the accrual's).
 */
export function groupSovereignCouponClaims(
  budgetId: string,
  claims: readonly FundedSovereignCouponClaim[],
  idSuffix = ""
): GroupedSovereignCouponClaim[] {
  const out = new Map<
    string,
    GroupedSovereignCouponClaim & {
      legs: Map<string, FundedSovereignCouponClaim["holders"][number]>;
      bondSet: Set<string>;
    }
  >();
  for (const source of claims) {
    for (const holder of source.holders) {
      const group = sovereignCouponPayeeGroup(holder.kind);
      const key = JSON.stringify([source.dueTurn, source.currencyCode, source.anchorRate, group]);
      let row = out.get(key);
      if (!row) {
        const token = sovereignCouponGroupToken(budgetId, source.currencyCode, group);
        row = {
          claim: {
            id: `sovereign-coupon:${token}:${source.dueTurn}${idSuffix}`,
            bondId: token,
            dueTurn: source.dueTurn,
            countryId: source.countryId,
            currencyCode: source.currencyCode,
            amountLocal: 0,
            anchorRate: source.anchorRate,
            holders: [],
          },
          group,
          bondIds: [],
          legs: new Map(),
          bondSet: new Set(),
        };
        out.set(key, row);
      }
      if (!row.bondSet.has(source.bondId)) {
        row.bondSet.add(source.bondId);
        row.bondIds.push(source.bondId);
      }
      const leg = payeeKey(holder);
      const merged = row.legs.get(leg);
      if (merged) {
        merged.amountLocal += holder.amountLocal;
        merged.amountAnchor += holder.amountAnchor;
      } else {
        const copy = { ...holder };
        row.legs.set(leg, copy);
        row.claim.holders.push(copy);
      }
    }
  }
  return [...out.values()].map(({ claim, group, bondIds }) => ({
    claim: { ...claim, amountLocal: claim.holders.reduce((sum, row) => sum + row.amountLocal, 0) },
    group,
    bondIds,
  }));
}
