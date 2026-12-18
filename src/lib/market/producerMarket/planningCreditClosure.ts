import {
  buildPlanningTables,
  createPlanningSiteCache,
  planningStoreResale,
} from "./planningTables";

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
): (id: string, cash: number) => boolean {
  return (id, cash) => {
    const line = credit[id];
    if (line == null || !(cash < threshold)) return false;
    const next = Math.max(0, line + cash * (1 + 1e-9) - 1e-9);
    if (next > 0) credit[id] = next;
    else delete credit[id];
    dirtyIds.add(id);
    return true;
  };
}

/** Close fractional credit cuts while the physical plan is unchanged. */
export function closePlanningCredit(
  ready: PreparedCreditPass,
  credit: Record<string, number>,
  cutCredit: (id: string, cash: number) => boolean,
  onPass: () => void
): boolean {
  const creditAccounts = ready.creditAccounts;
  const applyCuts = (balances: { accountCash(index: number): number }) => {
    let changed = false;
    for (let i = 0; i < creditAccounts.length; i++) {
      const account = creditAccounts[i];
      const id = account.id;
      if (credit[id] == null) continue;
      const index = account.index;
      if (!cutCredit(id, balances.accountCash(index))) continue;
      ready.setAccountCredit(index, credit[id] ?? 0);
      changed = true;
    }
    return changed;
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    onPass();
    if (!applyCuts(ready.settlePlanningCreditPass())) return true;
  }
  onPass();
  const check = ready.settlePlanningCreditPass();
  let anyNegative = false;
  for (let i = 0; i < creditAccounts.length; i++) {
    const account = creditAccounts[i];
    const id = account.id;
    if (check.accountCash(account.index) < -1e-9 && credit[id] != null) {
      delete credit[id];
      ready.setAccountCredit(account.index, 0);
      anyNegative = true;
    }
  }
  if (!anyNegative) return true;
  onPass();
  if (!applyCuts(ready.settlePlanningCreditPass())) return true;
  for (let i = 0; i < creditAccounts.length; i++) {
    const account = creditAccounts[i];
    const id = account.id;
    if (credit[id] != null) {
      delete credit[id];
      ready.setAccountCredit(account.index, 0);
    }
  }
  for (const id of Object.keys(credit)) delete credit[id];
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
  cutCredit: (id: string, cash: number) => boolean,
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
