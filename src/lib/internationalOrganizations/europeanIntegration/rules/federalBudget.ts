/**
 * The common budget of a federal union. Each member pays in the same share of
 * its economy and draws out by population, so richer members support poorer
 * ones. Pure: amounts are in the world's anchor currency and only the
 * difference between the two moves.
 */

/** Share of each member's annual GDP that passes through the common budget. */
export const FEDERAL_BUDGET_RATE_ANNUAL = 0.01;

export interface FederalBudgetMember {
  countryId: string;
  gdpAnnual: number;
  population: number;
  /** Treasury cash on hand. A payer that cannot cover its share pays nothing. */
  cash: number;
}

/** What each member gains this turn; negative means it pays. Always sums to zero. */
export function federalTransfers(
  members: readonly FederalBudgetMember[],
  turnsPerYear: number
): Map<string, number> {
  const counted = members.filter(({ gdpAnnual, population }) => gdpAnnual > 0 && population > 0);
  if (counted.length < 2) return new Map();
  const rate = FEDERAL_BUDGET_RATE_ANNUAL / turnsPerYear;
  const pool = counted.reduce((sum, member) => sum + member.gdpAnnual * rate, 0);
  const people = counted.reduce((sum, member) => sum + member.population, 0);
  const entitled = counted.map((member) => ({
    ...member,
    net: (pool * member.population) / people - member.gdpAnnual * rate,
  }));
  const payers = entitled.filter(({ net, cash }) => net < 0 && cash >= -net);
  const receivers = entitled.filter(({ net }) => net > 0);
  const paid = payers.reduce((sum, { net }) => sum - net, 0);
  const owed = receivers.reduce((sum, { net }) => sum + net, 0);
  if (!(paid > 0) || !(owed > 0)) return new Map();
  return new Map([
    ...payers.map(({ countryId, net }) => [countryId, net] as const),
    ...receivers.map(({ countryId, net }) => [countryId, (net * paid) / owed] as const),
  ]);
}
