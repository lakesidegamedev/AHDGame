/**
 * Pure pre-turn data check rules.
 *
 * Blocking findings mirror conditions the turn already throws on so the turn
 * stops with the record named before any phase writes. Warnings flag stale or
 * oversized records without stopping the turn.
 */

import { PRODUCER_CATCH_UP_TURNS } from "@/lib/market/producerMarket/capacityRules";

/** Unpaid maturing bond count above this warns before bondTurn starts. */
export const BOND_MATURITY_WAVE_WARN_THRESHOLD = 2_000;

export type TurnPreflightSeverity = "block" | "warn";

export type TurnPreflightFinding = {
  /** Stable rule id for logs and tests. */
  rule: string;
  severity: TurnPreflightSeverity;
  /** The record the finding is about, e.g. "centralBanks/MX". */
  subject: string;
  /** One plain-English sentence naming the record and what is wrong. */
  message: string;
};

export type PreflightCentralBank = {
  id: string;
  countryId?: string | null;
  externalBroadMoney?: number | null;
};

export type PreflightProducerTurn = {
  turn: number;
  status?: string | null;
};

export type PreflightProducerWallet = {
  id: string;
  currency?: string | null;
  cash?: number | null;
};

export type PreflightCorporation = {
  id: string;
  countryId?: string | null;
  liquidCurrencyCode?: string | null;
  liquidCapital?: number | null;
};

export type TurnPreflightInput = {
  /** Turn number about to run. */
  turn: number;
  /** True when this turn settles on the funded producer market. */
  fundedTurn: boolean;
  /** Countries with a currency in this world, keyed by country id. */
  countryCurrency: ReadonlyMap<string, string>;
  /** Observed exchange rates to the anchor currency, keyed by currency code. */
  rates: ReadonlyMap<string, number>;
  centralBanks: readonly PreflightCentralBank[];
  /** Latest producerEconomyTurns record before `turn` for the current world epoch. */
  lastProducerTurn?: PreflightProducerTurn | null;
  /** Stored opening marker turn when no funded turn exists yet for this epoch. */
  storedOpeningTurn?: number | null;
  /** Maximum gap allowed before fundedProducerOpening stops the turn. */
  maxCatchUpTurns?: number;
  producerWallets?: readonly PreflightProducerWallet[];
  corporations?: readonly PreflightCorporation[];
  /** Count of unpaid bonds with maturityTurn <= turn (capped at threshold + 1). */
  dueBondCount?: number;
};

/** True when the currency has a finite, positive observed rate. */
function hasObservedRate(rates: ReadonlyMap<string, number>, code: string | undefined): boolean {
  if (!code) return false;
  const rate = rates.get(code);
  return typeof rate === "number" && Number.isFinite(rate) && rate > 0;
}

function checkCentralBanks(input: TurnPreflightInput, findings: TurnPreflightFinding[]): void {
  for (const bank of input.centralBanks) {
    const holdings = Math.max(0, bank.externalBroadMoney ?? 0);
    const countryId = bank.countryId ? String(bank.countryId) : null;
    if (!countryId) {
      if (holdings > 0) {
        findings.push({
          rule: "central-bank-no-country",
          severity: "warn",
          subject: `centralBanks/${bank.id}`,
          message: `Central bank ${bank.id} holds ${holdings} but names no country, so the economy turns ignore that holding.`,
        });
      }
      continue;
    }
    const currency = input.countryCurrency.get(countryId);
    if (!currency) {
      // fundedProducerReadBasis.rateOf receives undefined for this bank's country,
      // so a bank that holds money stops the funded turn.
      const blocksTurn = input.fundedTurn && holdings > 0;
      findings.push({
        rule: "central-bank-country-not-in-world",
        severity: blocksTurn ? "block" : "warn",
        subject: `centralBanks/${bank.id}`,
        message: blocksTurn
          ? `Central bank ${bank.id} holds ${holdings} for ${countryId}, which has no federal budget or currency in this world, so the funded turn cannot value it. Remove the record or add the country.`
          : `Central bank ${bank.id} belongs to ${countryId}, which has no federal budget or currency in this world.`,
      });
      continue;
    }
    if (input.fundedTurn && holdings > 0 && !hasObservedRate(input.rates, currency)) {
      findings.push({
        rule: "central-bank-currency-no-rate",
        severity: "block",
        subject: `centralBanks/${bank.id}`,
        message: `Central bank ${bank.id} holds ${holdings} ${currency}, but there is no observed exchange rate for ${currency}, so the funded turn cannot value it.`,
      });
    }
  }
}

function checkProducerOpening(input: TurnPreflightInput, findings: TurnPreflightFinding[]): void {
  const maxGap = input.maxCatchUpTurns ?? PRODUCER_CATCH_UP_TURNS;
  if (input.lastProducerTurn) {
    const last = input.lastProducerTurn;
    if (last.status !== "settled") {
      findings.push({
        rule: "producer-turn-unsettled",
        severity: "block",
        subject: `producerEconomyTurns/${last.turn}`,
        message: `Funded producer turn ${last.turn} was frozen with status "${last.status ?? "missing"}" and never settled, so turn ${input.turn} cannot open from it.`,
      });
      return;
    }
    if (input.turn - 1 - last.turn > maxGap) {
      findings.push({
        rule: "producer-turn-gap-too-wide",
        severity: "block",
        subject: `producerEconomyTurns/${last.turn}`,
        message: `Funded producer market last settled turn ${last.turn}, more than ${maxGap} turns before turn ${input.turn}.`,
      });
    }
    return;
  }
  if (
    typeof input.storedOpeningTurn === "number" &&
    input.turn - 1 - input.storedOpeningTurn > maxGap
  ) {
    findings.push({
      rule: "producer-turn-gap-too-wide",
      severity: "block",
      subject: `gameState/producerOpening`,
      message: `Funded producer market opening turn ${input.storedOpeningTurn} is more than ${maxGap} turns before turn ${input.turn}.`,
    });
  }
}

function checkProducerWallets(input: TurnPreflightInput, findings: TurnPreflightFinding[]): void {
  for (const wallet of input.producerWallets ?? []) {
    const cash = wallet.cash;
    if (typeof cash !== "number" || !Number.isFinite(cash) || cash < 0) {
      findings.push({
        rule: "producer-wallet-invalid-cash",
        severity: "block",
        subject: `producerEconomyAccounts/${wallet.id}`,
        message: `Producer wallet ${wallet.id} has invalid cash (${String(cash)}), so the funded turn cannot open it.`,
      });
    }
    const currency = wallet.currency ? String(wallet.currency) : undefined;
    if (!hasObservedRate(input.rates, currency)) {
      findings.push({
        rule: "producer-wallet-currency-no-rate",
        severity: "block",
        subject: `producerEconomyAccounts/${wallet.id}`,
        message: `Producer wallet ${wallet.id} uses currency ${currency ?? "missing"}, which has no observed exchange rate.`,
      });
    }
  }
}

function checkCorporations(input: TurnPreflightInput, findings: TurnPreflightFinding[]): void {
  for (const corp of input.corporations ?? []) {
    const countryId = corp.countryId ? String(corp.countryId) : null;
    if (!countryId || !input.countryCurrency.has(countryId)) {
      findings.push({
        rule: "corporation-country-not-in-world",
        severity: "warn",
        subject: `corporations/${corp.id}`,
        message: `Corporation ${corp.id} belongs to ${countryId ?? "no country"}, which has no federal budget or currency in this world.`,
      });
    }
    if (!input.fundedTurn) continue;
    const currency = corp.liquidCurrencyCode ? String(corp.liquidCurrencyCode) : undefined;
    const cash = corp.liquidCapital;
    if (!currency || typeof cash !== "number" || !Number.isFinite(cash)) {
      findings.push({
        rule: "corporation-invalid-cash",
        severity: "block",
        subject: `corporations/${corp.id}`,
        message: `Corporation ${corp.id} is missing its currency or has non-finite cash (${String(cash)}), so the funded turn cannot reconcile it.`,
      });
      continue;
    }
    if (!hasObservedRate(input.rates, currency)) {
      findings.push({
        rule: "corporation-currency-no-rate",
        severity: "block",
        subject: `corporations/${corp.id}`,
        message: `Corporation ${corp.id} holds cash in ${currency}, which has no observed exchange rate.`,
      });
    }
  }
}

export function evaluateTurnPreflight(input: TurnPreflightInput): TurnPreflightFinding[] {
  const findings: TurnPreflightFinding[] = [];

  checkCentralBanks(input, findings);

  if (input.fundedTurn) {
    for (const [countryId, currency] of input.countryCurrency) {
      if (hasObservedRate(input.rates, currency)) continue;
      findings.push({
        rule: "budget-country-currency-no-rate",
        severity: "block",
        subject: `federalBudget/${countryId}`,
        message: `${countryId} has a federal budget in ${currency}, but there is no observed exchange rate for ${currency}, so the funded turn cannot convert its spending.`,
      });
    }
    checkProducerOpening(input, findings);
    checkProducerWallets(input, findings);
  }

  checkCorporations(input, findings);

  if (
    typeof input.dueBondCount === "number" &&
    input.dueBondCount > BOND_MATURITY_WAVE_WARN_THRESHOLD
  ) {
    findings.push({
      rule: "bond-maturity-wave-large",
      severity: "warn",
      subject: "bonds",
      message: `More than ${BOND_MATURITY_WAVE_WARN_THRESHOLD} unpaid bonds are due on or before turn ${input.turn}, so bond settlement may run slowly.`,
    });
  }

  return findings;
}
