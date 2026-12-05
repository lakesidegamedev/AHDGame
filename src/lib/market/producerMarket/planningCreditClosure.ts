interface PreparedCreditPass {
  creditAccounts: readonly { id: string; index: number }[];
  settleCreditPass(): { accountCash(index: number): number };
  setAccountCredit(index: number, credit: number): void;
}

/** Close fractional credit cuts while the physical plan is unchanged. */
export function closePlanningCredit(
  ready: PreparedCreditPass,
  credit: Record<string, number>,
  cutCredit: (id: string, cash: number) => boolean,
  onPass: () => void
): void {
  const applyCuts = (balances: { accountCash(index: number): number }) => {
    let changed = false;
    for (const { id, index } of ready.creditAccounts) {
      if (credit[id] == null || !cutCredit(id, balances.accountCash(index))) continue;
      ready.setAccountCredit(index, credit[id] ?? 0);
      changed = true;
    }
    return changed;
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    onPass();
    if (!applyCuts(ready.settleCreditPass())) return;
  }
  onPass();
  const check = ready.settleCreditPass();
  let anyNegative = false;
  for (const { id, index } of ready.creditAccounts) {
    if (check.accountCash(index) < -1e-9 && credit[id] != null) {
      delete credit[id];
      ready.setAccountCredit(index, 0);
      anyNegative = true;
    }
  }
  if (!anyNegative) return;
  onPass();
  if (!applyCuts(ready.settleCreditPass())) return;
  for (const { id, index } of ready.creditAccounts) {
    if (credit[id] != null) {
      delete credit[id];
      ready.setAccountCredit(index, 0);
    }
  }
  for (const id of Object.keys(credit)) delete credit[id];
}
