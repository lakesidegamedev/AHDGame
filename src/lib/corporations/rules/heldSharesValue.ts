/**
 * The floor under a company that owns shares in others: it is worth at least those
 * shares, less its debts. Held shares otherwise count only through the profit they bring
 * in, so a company could trade for less than what is inside it.
 *
 * Each company starts from its own value and is raised only where its shares are worth
 * more. That settles even when companies own each other, because no more of a company can
 * be owned than exists. Nothing is remembered between turns, so a price cannot hold
 * itself up, and traded prices are not used, so pumping a share does not lift its owner.
 */
export interface HeldShares {
  issuerCorpId: string;
  shares: number;
}

export interface ValuedCompany {
  /** Whole company, before the shares it owns are considered. */
  value: number;
  owed: number;
  totalShares: number;
  heldShares: readonly HeldShares[];
}

/** Real ownership chains settle in a few passes. This only stops a bad record from looping. */
const MOST_PASSES = 50;

/** Every company's value with the floor applied, in the unit it was given. */
export function valuesWithHeldShares(
  companies: ReadonlyMap<string, ValuedCompany>
): Map<string, number> {
  const values = new Map([...companies].map(([id, { value }]) => [id, value]));
  for (let pass = 0; pass < MOST_PASSES; pass++) {
    let raised = false;
    for (const [id, company] of companies) {
      const held = company.heldShares.reduce((sum, { issuerCorpId, shares }) => {
        const issuer = companies.get(issuerCorpId);
        if (!issuer || issuerCorpId === id || !(issuer.totalShares > 0) || !(shares > 0))
          return sum;
        return sum + Math.min(1, shares / issuer.totalShares) * values.get(issuerCorpId)!;
      }, 0);
      const floor = held - company.owed;
      // Ignores changes too small to move a price.
      if (floor > values.get(id)! * (1 + 1e-9)) {
        values.set(id, floor);
        raised = true;
      }
    }
    if (!raised) break;
  }
  return values;
}
