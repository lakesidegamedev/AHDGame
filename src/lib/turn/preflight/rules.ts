/**
 * Pre-turn data check rules.
 *
 * The check reads the live records the funded producer market will value before
 * the turn's first phase runs. A blocking finding is a condition the funded turn
 * code already throws on (`rateOf` in fundedProducerReads.ts), so the turn can
 * stop with the record named and the world still clean instead of failing from
 * inside a phase. A warning is a record that is wrong but harmless.
 *
 * Plain data in, findings out: nothing here reads the database or throws.
 */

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

export type TurnPreflightInput = {
  /** True when this turn settles on the funded producer market. */
  fundedTurn: boolean;
  /** Countries with a currency in this world, keyed by country id. */
  countryCurrency: ReadonlyMap<string, string>;
  /** Observed exchange rates to the anchor currency, keyed by currency code. */
  rates: ReadonlyMap<string, number>;
  centralBanks: readonly PreflightCentralBank[];
};

/** True when the currency has a finite, positive observed rate. */
function hasObservedRate(rates: ReadonlyMap<string, number>, code: string | undefined): boolean {
  if (!code) return false;
  const rate = rates.get(code);
  return typeof rate === "number" && Number.isFinite(rate) && rate > 0;
}

export function evaluateTurnPreflight(input: TurnPreflightInput): TurnPreflightFinding[] {
  const findings: TurnPreflightFinding[] = [];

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
  }

  return findings;
}
