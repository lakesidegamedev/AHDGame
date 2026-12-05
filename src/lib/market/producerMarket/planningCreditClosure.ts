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
  for (let attempt = 0; attempt < 16; attempt++) {
    onPass();
    const balances = ready.settleCreditPass();
    let changed = false;
    for (const { id, index } of ready.creditAccounts) {
      if (credit[id] == null || !cutCredit(id, balances.accountCash(index))) continue;
      ready.setAccountCredit(index, credit[id] ?? 0);
      changed = true;
    }
    if (!changed) return;
  }
}
