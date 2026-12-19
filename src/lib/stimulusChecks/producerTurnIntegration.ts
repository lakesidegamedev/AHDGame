/**
 * Funded producer-turn integration for legislative Stimulus Checks.
 *
 * Kept out of `producerTurnDemand.ts` and `fundedProducerTurn.ts` to preserve
 * the 1,500-LOC file-size guardrail and keep all stimulus logic modular.
 */
import type { Db } from "mongodb";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { HouseholdSpec } from "@/lib/market/producerMarket/householdDemandRules";
import {
  FUNDED_BUYER_PRICE_HEADROOM,
  withHouseholdBidCeiling,
} from "@/lib/market/producerMarket/householdRules";
import { DEFAULT_HOUSEHOLD_PRICE_HEADROOM } from "@/lib/market/producerMarket/tieredHouseholdDemandRules";
import type { HouseholdBankTransferRow } from "@/lib/turn/corporation/consumerEconomyDemand";
import type { applyConsumerEconomyHouseholdFlows } from "@/lib/turn/corporation/consumerEconomyTurnHelpers";
import { disburseActiveStimulusChecksForTurn, type StimulusWalletTarget } from "./disbursement";

/**
 * Settle active legislative stimulus checks for `turn` against live state
 * household wallets in `producerEconomyAccounts`. Returns confirmed anchor
 * credits keyed by wallet id (empty map when no country has an active program).
 */
export async function settleStimulusChecksForFundedProducerTurn(
  db: Db,
  input: {
    turn: number;
    householdWallets?: ReadonlyMap<
      string,
      { accountId: string; stateId: string; countryId: string }
    >;
    states?: ReadonlyArray<{ _id: unknown; countryId?: string; population?: number; gdp?: number }>;
    plantShareByCountry?: ReadonlyMap<string, number>;
    countryCurrency?: ReadonlyMap<string, CurrencyCode>;
    rateOf: (currency: string | undefined) => number;
  }
): Promise<Map<string, number>> {
  const walletsByCountry = new Map<string, StimulusWalletTarget[]>();
  for (const w of input.householdWallets?.values() ?? []) {
    const list = walletsByCountry.get(w.countryId) ?? [];
    list.push({ accountId: w.accountId, stateId: w.stateId, countryId: w.countryId });
    walletsByCountry.set(w.countryId, list);
  }
  const stateWeightsByCountry = new Map<string, Map<string, number>>();
  for (const s of input.states ?? []) {
    if (!s.countryId) continue;
    const weight =
      typeof s.population === "number" && Number.isFinite(s.population) && s.population > 0
        ? s.population
        : typeof s.gdp === "number" && Number.isFinite(s.gdp) && s.gdp > 0
          ? s.gdp
          : 1;
    const byState = stateWeightsByCountry.get(s.countryId) ?? new Map<string, number>();
    byState.set(String(s._id), weight);
    stateWeightsByCountry.set(s.countryId, byState);
  }
  const rateByCurrency = new Map<string, number>();
  for (const currency of new Set(input.countryCurrency?.values() ?? [])) {
    const rate = input.rateOf(currency);
    if (Number.isFinite(rate) && rate > 0) rateByCurrency.set(currency, rate);
  }
  const result = await disburseActiveStimulusChecksForTurn(db, {
    turn: input.turn,
    walletsByCountry,
    stateWeightsByCountry,
    plantShareByCountry: input.plantShareByCountry ?? new Map(),
    rateByCurrency,
  });
  return result.walletCreditsAnchor;
}

/**
 * Fold confirmed legislative stimulus wallet credits into the current turn's
 * household opening balances and immediate turn income so households spend
 * them on consumer goods in the same turn's market clearing.
 */
export function applyStimulusWalletCreditsToDemand(input: {
  creditsAnchor: ReadonlyMap<string, number>;
  householdWallets: ReadonlyMap<string, { accountId: string; stateId: string; countryId: string }>;
  /** Household opening balances captured BEFORE `runHouseholdFlows` (no state welfare/float/bank moves). */
  preFlowOpening: ReadonlyMap<string, number>;
  newIncomeByWallet: ReadonlyMap<string, number>;
  broadMoneyByCountry?: ReadonlyMap<string, number>;
  runHouseholdFlows: (
    opening: Map<string, number>,
    newIncome: ReadonlyMap<string, number>,
    broadMoney?: ReadonlyMap<string, number>,
    extraTransfers?: readonly { walletId: string; countryId: string; amount: number }[]
  ) => ReturnType<typeof applyConsumerEconomyHouseholdFlows>;
  publicTransitOn: boolean;
  demand: {
    households: HouseholdSpec[];
    householdBankTransfers: HouseholdBankTransferRow[];
    householdBankDepositsAnchor: number;
    householdBankWithdrawalsAnchor: number;
    nextHouseholdBankDepositByState: Record<string, number>;
    accounts: { id: string; cash: number }[];
    openingById: Map<string, number>;
  };
}): boolean {
  if (input.creditsAnchor.size === 0) return false;

  const eligibleByKey = new Map<string, readonly string[]>();
  for (const h of input.demand.households) {
    for (const p of h.products) {
      const eligible = (p as { eligibleOfferIds?: readonly string[] }).eligibleOfferIds;
      if (eligible) eligibleByKey.set(`${h.accountId}|${p.commodity}|${p.book}`, eligible);
    }
  }

  // Start from the clean pre-flow opening balances so `runHouseholdFlows` applies
  // state welfare, float pool income, and bank deposit moves exactly once.
  const nextOpening = new Map(input.preFlowOpening);

  const extraTransfers: Array<{ walletId: string; countryId: string; amount: number }> = [];
  for (const [walletId, amountAnchor] of input.creditsAnchor) {
    if (!(amountAnchor > 0)) continue;
    const wallet = input.householdWallets.get(walletId);
    if (!wallet) continue;
    nextOpening.set(walletId, (nextOpening.get(walletId) ?? 0) + amountAnchor);
    extraTransfers.push({ walletId, countryId: wallet.countryId, amount: amountAnchor });
  }
  if (extraTransfers.length === 0) return false;

  const rebuilt = input.runHouseholdFlows(
    nextOpening,
    input.newIncomeByWallet,
    input.broadMoneyByCountry,
    extraTransfers
  );
  if (rebuilt.tieredHouseholdSpecs.length > 0) {
    const withCeiling = withHouseholdBidCeiling(
      rebuilt.tieredHouseholdSpecs,
      FUNDED_BUYER_PRICE_HEADROOM / DEFAULT_HOUSEHOLD_PRICE_HEADROOM
    );
    const nextHouseholds = input.publicTransitOn
      ? withCeiling.map((h) => ({ ...h, stateFirstAfterHigherPriority: true }))
      : withCeiling;
    if (eligibleByKey.size > 0) {
      for (const h of nextHouseholds) {
        for (const p of h.products) {
          const eligible = eligibleByKey.get(`${h.accountId}|${p.commodity}|${p.book}`);
          if (eligible) (p as { eligibleOfferIds?: readonly string[] }).eligibleOfferIds = eligible;
        }
      }
    }
    input.demand.households = nextHouseholds;
  }
  input.demand.householdBankTransfers = rebuilt.householdBankTransfers;
  input.demand.householdBankDepositsAnchor = rebuilt.householdBankDepositsAnchor;
  input.demand.householdBankWithdrawalsAnchor = rebuilt.householdBankWithdrawalsAnchor;
  input.demand.nextHouseholdBankDepositByState = rebuilt.nextHouseholdBankDepositByState;
  for (const acct of input.demand.accounts) {
    const updated = nextOpening.get(acct.id);
    if (updated !== undefined) {
      acct.cash = updated;
      input.demand.openingById.set(acct.id, updated);
    }
  }
  return true;
}
