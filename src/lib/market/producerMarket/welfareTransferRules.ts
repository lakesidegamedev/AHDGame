/**
 * State-level welfare, social assistance, and direct-payment transfers into
 * state household wallets. Scales each state's enacted welfare budget by its
 * country's active plant-economy share and credits that state's wallet so
 * high-welfare states see directly stronger local demand.
 * Pure: plain data in, per-wallet transfer rows out.
 */

export const STATE_WELFARE_TRANSFER_KEYS = [
  "welfare",
  "social",
  "socialServices",
  "publicAssistance",
  "unemployment",
  "directPayments",
  "cashAssistance",
  "ubi",
] as const;

/** Sums all enacted welfare / direct-payment spending lines on a state budget (native currency/yr). */
export function sumStateWelfareSpending(
  byCategory: Record<string, number> | undefined | null
): number {
  if (!byCategory) return 0;
  let total = 0;
  for (const key of STATE_WELFARE_TRANSFER_KEYS) {
    const val = byCategory[key];
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      total += val;
    }
  }
  return total;
}

export interface StateWelfareTransferRow {
  walletId: string;
  stateId: string;
  countryId: string;
  /** Per-turn state welfare / direct-payment transfer to this state's households (anchor). */
  amount: number;
}

/**
 * Computes per-turn state welfare & direct-payment transfers into each state's
 * own household wallet, scaled by the country's plant-economy share (`0..1`).
 */
export function stateWelfareTransferFunding(input: {
  wallets: readonly { accountId: string; stateId: string; countryId: string }[];
  /** Annual state welfare/social/direct-payment budget in anchor currency, keyed by stateId. */
  stateWelfareAnnualAnchorByState: ReadonlyMap<string, number>;
  /** Country's active plant-economy share (0..1), matching federal budget scaling. */
  plantShareByCountry: ReadonlyMap<string, number>;
  turnsPerYear: number;
  /** Consumer-economy activation share (0..1); defaults to 1. */
  share?: number;
}): StateWelfareTransferRow[] {
  if (!Number.isFinite(input.turnsPerYear) || input.turnsPerYear <= 0) {
    throw new Error("Invalid turns per year");
  }
  const activeShare = Math.min(
    1,
    Math.max(0, Number.isFinite(input.share ?? 1) ? (input.share ?? 1) : 1)
  );
  if (!(activeShare > 0)) return [];

  const out: StateWelfareTransferRow[] = [];
  for (const w of [...input.wallets].sort((a, b) => (a.accountId < b.accountId ? -1 : 1))) {
    const annual = input.stateWelfareAnnualAnchorByState.get(w.stateId) ?? 0;
    if (!Number.isFinite(annual) || !(annual > 0)) continue;
    const rawCountryShare = input.plantShareByCountry.get(w.countryId) ?? 0;
    const countryShare = Number.isFinite(rawCountryShare)
      ? Math.max(0, Math.min(1, rawCountryShare))
      : 0;
    const perTurn = (annual / input.turnsPerYear) * countryShare * activeShare;
    if (perTurn > 0) {
      out.push({
        walletId: w.accountId,
        stateId: w.stateId,
        countryId: w.countryId,
        amount: perTurn,
      });
    }
  }
  return out;
}
