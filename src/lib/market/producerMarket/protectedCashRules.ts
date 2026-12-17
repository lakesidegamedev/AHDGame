import type { ProducerCashChanges } from "./cashChangesRules";
import { eligibleOperatingPayments } from "./operatingReserveEvidence";
import type { ProducerOperatingResult } from "./productionPlan";
import type { ProducerEconomyInput } from "./productionTypes";

export type OperatingReserveAccount = {
  corporationAccountId: string;
  reserveAccountId: string;
};

export function operatingReserveAccountId(corporationAccountId: string): string {
  return `operating-reserve:${corporationAccountId}`;
}

export class ProtectedOperatingCashError extends Error {
  constructor(readonly accounts: readonly string[]) {
    super(`No eligible payment supports the protected reserve draw for ${accounts.join(", ")}`);
  }
}

export function grantOperatingCash(
  input: ProducerEconomyInput,
  cash: Map<string, number>,
  fullRun: { fixedBills: ReadonlyMap<string, number>; variableNeed: ReadonlyMap<string, number> }
): Map<string, number> {
  const advances = new Map<string, number>();
  if (!input.protectedOperatingReserves?.length) return advances;

  const otherBuyers = new Set([
    ...(input.households ?? []).map((row) => row.accountId),
    ...(input.externalOrders ?? []).map((row) => row.accountId),
    ...(input.residualOrders ?? []).map((row) => row.accountId),
  ]);
  const excluded = new Set(input.excludedBuyerAccounts ?? []);
  for (const { corporationAccountId, reserveAccountId } of input.protectedOperatingReserves) {
    const liquid = cash.get(corporationAccountId);
    const reserve = cash.get(reserveAccountId);
    if (
      liquid === undefined ||
      reserve === undefined ||
      corporationAccountId === reserveAccountId
    ) {
      throw new Error("Missing protected reserve or operating account");
    }
    if (otherBuyers.has(corporationAccountId) || excluded.has(corporationAccountId)) continue;
    const budget =
      (fullRun.fixedBills.get(corporationAccountId) ?? 0) +
      (fullRun.variableNeed.get(corporationAccountId) ?? 0);
    const advance = Math.min(reserve, Math.max(0, budget - liquid));
    if (advance > 0) {
      advances.set(corporationAccountId, advance);
      cash.set(corporationAccountId, liquid + advance);
      cash.set(reserveAccountId, reserve - advance);
    }
  }
  return advances;
}

/** Record only the shortfall backed by current-turn operating payments. */
export function settleOperatingCash(
  input: ProducerEconomyInput,
  advances: ReadonlyMap<string, number>,
  results: readonly ProducerOperatingResult[],
  movements: ProducerCashChanges
): void {
  if (!advances.size) return;
  const bySite = new Map(input.producers.map((site) => [site.id, site.accountId]));
  const expenses = new Map<string, number>();
  for (const result of results) {
    const id = bySite.get(result.id);
    if (id === undefined || !advances.has(id)) continue;
    const paid = eligibleOperatingPayments(result);
    expenses.set(
      id,
      (expenses.get(id) ?? 0) + paid.wagesPaid + paid.inputPurchasesPaid + paid.upkeepPaid
    );
  }
  const changes = new Map(movements.rows().map(({ accountId, change }) => [accountId, change]));
  const opening = new Map(input.accounts.map(({ id, cash }) => [id, cash]));
  const unsupported: string[] = [];
  for (const { corporationAccountId: id, reserveAccountId } of input.protectedOperatingReserves ??
    []) {
    const advance = advances.get(id);
    if (!advance) continue;
    const deficit = Math.max(0, -opening.get(id)! - changes.get(id)!);
    const maximum = Math.min(advance, expenses.get(id) ?? 0);
    if (!Number.isFinite(maximum) || deficit - maximum > 1e-7) {
      unsupported.push(id);
      continue;
    }
    movements.transfer(reserveAccountId, id, Math.min(deficit, maximum));
  }
  if (unsupported.length > 0) throw new ProtectedOperatingCashError(unsupported);
}
