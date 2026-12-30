import { repeatShortCutter, type CreditCutter } from "./creditClearing";
import {
  buildPlanningTables,
  createPlanningSiteCache,
  planningStoreResale,
} from "./planningTables";

/** Rounds spent closing short lines before the planning loop takes another pass. */
const PLANNING_CREDIT_ROUNDS = 8;

interface PreparedCreditPass {
  creditAccounts: readonly { id: string; index: number }[];
  settlePlanningCreditPass(): { accountCash(index: number): number };
  setAccountCredit(index: number, credit: number): void;
}

export function planningCreditSitesChanged(
  tables: ReturnType<typeof buildPlanningTables>,
  cache: ReturnType<typeof createPlanningSiteCache>,
  output: {
    deliveredUnits(index: number): number;
    cost(index: number): number;
    deliveredBySlot?(): Readonly<Float64Array>;
  },
  routedCosts: Float64Array
): boolean {
  const deliveredOf = (_id: string, index: number) =>
    index < 0 ? undefined : output.deliveredUnits(index);
  const delivered = output.deliveredBySlot?.();
  if (tables.routedOrderIndices.length > 0) {
    planningStoreResale(tables, undefined, routedCosts, (index) => output.cost(index));
  } else if (routedCosts.length > 0) {
    routedCosts.fill(0);
  }
  const {
    planned,
    storeStateIndices,
    storeCapacityValue,
    stateCapacityValue,
    resaleValuePerRunUnit,
  } = tables;
  for (let pi = 0; pi < planned.length; pi++) {
    const stateIndex = storeStateIndices[pi];
    const resale =
      stateIndex < 0
        ? undefined
        : (routedCosts[stateIndex] * storeCapacityValue[pi]) /
          stateCapacityValue[pi] /
          resaleValuePerRunUnit[pi];
    if (!cache.unchanged(pi, planned[pi], resale, deliveredOf, delivered)) return true;
  }
  return false;
}

export function cutShortCreditAccounts(
  accounts: readonly { id: string; cash: number }[],
  cutCredit: (id: string, cash: number) => boolean
): boolean {
  let changed = false;
  for (const account of accounts) if (cutCredit(account.id, account.cash)) changed = true;
  return changed;
}

export function planningCreditCutter(
  credit: Record<string, number>,
  dirtyIds: Set<string>,
  threshold = -1e-9
): CreditCutter {
  return (id, cash, growth = 1) => {
    const line = credit[id];
    if (line == null || !(cash < threshold)) return false;
    // The margin scales with the line: a fixed 1e-9 is lost to rounding on a line in the billions.
    const margin = Math.max(1e-9, line * 1e-12);
    const next = Math.max(0, line + cash * growth * (1 + 1e-9) - margin);
    if (next > 0) credit[id] = next;
    else delete credit[id];
    dirtyIds.add(id);
    return true;
  };
}

/**
 * Close fractional credit cuts while the physical plan is unchanged. Only short
 * lines shrink. If some are still short when the rounds run out, this returns
 * false and the planning loop carries on from the smaller lines.
 */
export function closePlanningCredit(
  ready: PreparedCreditPass,
  credit: Record<string, number>,
  cutCredit: CreditCutter,
  onPass: () => void
): boolean {
  const cutShort = repeatShortCutter(cutCredit);
  for (let round = 0; round < PLANNING_CREDIT_ROUNDS; round++) {
    onPass();
    const balances = ready.settlePlanningCreditPass();
    let changed = false;
    for (const { id, index } of ready.creditAccounts) {
      if (credit[id] == null || !cutShort(id, balances.accountCash(index))) continue;
      ready.setAccountCredit(index, credit[id] ?? 0);
      changed = true;
    }
    if (!changed) return true;
  }
  return false;
}

export function closePlanningCreditAndCheckSites(
  ready: PreparedCreditPass & {
    readPlanningOutputs(): {
      deliveredUnits(index: number): number;
      cost(index: number): number;
      deliveredBySlot?(): Readonly<Float64Array>;
    };
  },
  credit: Record<string, number>,
  cutCredit: CreditCutter,
  onPass: () => void,
  tables: ReturnType<typeof buildPlanningTables>,
  cache: ReturnType<typeof createPlanningSiteCache>,
  routedCosts: Float64Array
): boolean {
  return (
    !closePlanningCredit(ready, credit, cutCredit, onPass) ||
    planningCreditSitesChanged(tables, cache, ready.readPlanningOutputs(), routedCosts)
  );
}
