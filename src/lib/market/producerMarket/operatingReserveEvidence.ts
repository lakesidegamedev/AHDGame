import type { ProductionPlan, ProducerOperatingResult } from "./productionPlan";

/** Settled current-turn cash payments that can be identified without guessing. */
export interface OperatingReserveEvidence {
  worldEpoch: string;
  turn: number;
  sites: {
    producerId: string;
    accountId: string;
    wagesPaid: number;
    inputPurchasesPaid: number;
    upkeepPaid: number;
  }[];
}

type Site = Pick<ProductionPlan, "id" | "accountId">;
type Result = Pick<
  ProducerOperatingResult,
  "id" | "labourPaid" | "purchases" | "reserveEligibleUpkeepPaid"
>;

export function eligibleOperatingPayments(result: Result) {
  const wagesPaid = result.labourPaid;
  const inputPurchasesPaid = result.purchases;
  const upkeepPaid = result.reserveEligibleUpkeepPaid ?? 0;
  if (
    ![wagesPaid, inputPurchasesPaid, upkeepPaid].every(
      (amount) => Number.isFinite(amount) && amount >= 0
    )
  ) {
    throw new Error("Invalid settled operating payment");
  }
  return { wagesPaid, inputPurchasesPaid, upkeepPaid };
}

/**
 * Derive a stable witness from a frozen producer request and its final result.
 * Count only the classified upkeep portion of any mixed site bill.
 */
export function operatingReserveEvidence(input: {
  worldEpoch: string;
  turn: number;
  sites: readonly Site[];
  results: readonly Result[];
}): OperatingReserveEvidence {
  if (!input.worldEpoch || !Number.isSafeInteger(input.turn) || input.turn < 0)
    throw new Error("Invalid operating reserve turn identity");
  const results = new Map<string, Result>();
  for (const result of input.results) {
    if (!result.id || results.has(result.id)) throw new Error("Duplicate producer result");
    results.set(result.id, result);
  }
  const seen = new Set<string>();
  const sites = input.sites.map((site) => {
    if (!site.id || !site.accountId || seen.has(site.id)) throw new Error("Invalid producer site");
    seen.add(site.id);
    const result = results.get(site.id);
    if (!result) throw new Error("Missing producer result");
    return {
      producerId: site.id,
      accountId: site.accountId,
      ...eligibleOperatingPayments(result),
    };
  });
  if (seen.size !== results.size) throw new Error("Unexpected producer result");
  sites.sort((a, b) => (a.producerId < b.producerId ? -1 : a.producerId > b.producerId ? 1 : 0));
  return { worldEpoch: input.worldEpoch, turn: input.turn, sites };
}
