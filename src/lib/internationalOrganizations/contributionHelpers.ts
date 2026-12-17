import { createHash } from "node:crypto";
import type { TransitionProjection } from "@/lib/banking/rules/boundary";
import type { CountryId } from "@/lib/constants/countries";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { fundedOrganizationCashWitnesses } from "./fundedCashWitness";
import {
  organizationLocalPerAnchor,
  organizationTreasuryLocalPerAnchor,
  type OrganizationCashContext,
  type OrganizationFundedCashMove,
} from "./cashLedger";
import { cashDebitLegTarget } from "@/lib/resetFinance/treasuryTarget";

/** Deterministic per-organization turn-value settlement phase id for dues or tribute. */
export function organizationContributionPhase(kind: "dues" | "tribute", organizationId: string) {
  return `organization-${kind}-${createHash("sha256").update(organizationId).digest("hex")}`;
}

/** Build a funded treasury-to-fund contribution cash move for a country and organization. */
export function organizationContributionMove(
  context: OrganizationCashContext,
  kind: "dues" | "tribute",
  organizationId: string,
  countryId: CountryId,
  currencyCountryId: CountryId,
  amount: number
): OrganizationFundedCashMove {
  const payerRate = organizationTreasuryLocalPerAnchor(context, countryId);
  const fundRate = organizationLocalPerAnchor(context, currencyCountryId);
  const sourceTarget = cashDebitLegTarget(
    context.resetTreasuryTargets,
    countryId,
    { countryId },
    amount
  );
  return {
    key: `organization-${kind}:${context.turn}:${organizationId}:${countryId}`,
    kind: `organization_${kind}`,
    source: {
      collection: sourceTarget.collection,
      filter: sourceTarget.filter,
      path: sourceTarget.path,
      amount,
      currencyCode:
        context.budgetCurrencies.get(countryId) ?? COUNTRY_CURRENCY_MAP[countryId] ?? "USD",
      localPerAnchor: payerRate,
    },
    destination: {
      collection: "organizationFunds",
      filter: { organizationId },
      path: "balanceLocal",
      amount: (amount / payerRate) * fundRate,
      currencyCode: COUNTRY_CURRENCY_MAP[currencyCountryId] ?? "USD",
      localPerAnchor: fundRate,
    },
    sourceTreasuryCountry: countryId,
    command: `organization.${kind}.collect`,
  };
}

/** Collect witness ledger entry inserts for funded organization contributions. */
export function fundedContributionInserts(
  moves: readonly OrganizationFundedCashMove[],
  context: OrganizationCashContext
): Record<string, unknown>[] {
  return moves.flatMap((move) =>
    fundedOrganizationCashWitnesses(move, context).flatMap(({ insert }) => (insert ? [insert] : []))
  );
}

/** Build batched ledger entry projection for funded organization contributions. */
export function fundedContributionWitnessProjection(
  moves: readonly OrganizationFundedCashMove[],
  context: OrganizationCashContext
): TransitionProjection[] {
  const inserts = fundedContributionInserts(moves, context);
  return inserts.length
    ? [{ collection: "ledgerEntries", inserts, note: "Witness funded organization contributions" }]
    : [];
}
