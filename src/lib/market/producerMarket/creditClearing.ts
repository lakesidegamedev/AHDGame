type Balance = { id: string; cash: number };

export function settleWithinProducerCredit<Result extends { accounts: readonly Balance[] }>(
  fullTrial: () => Result,
  creditTrial: (() => readonly Balance[]) | undefined,
  credit: Record<string, number>,
  cutCredit: (id: string, closingCash: number) => boolean,
  options: { creditLikelyClean?: boolean; onClearCredit?: (id: string) => void } = {}
): Result {
  const cut = (accounts: readonly Balance[]) => {
    let changed = false;
    for (const account of accounts) if (cutCredit(account.id, account.cash)) changed = true;
    return changed;
  };
  const clear = (id: string) => {
    delete credit[id];
    options.onClearCredit?.(id);
  };
  if (!creditTrial) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const settled = fullTrial();
      if (!cut(settled.accounts)) return settled;
    }
    const check = fullTrial();
    let anyNegative = false;
    for (const account of check.accounts) {
      if (account.cash < 0 && credit[account.id] != null) {
        clear(account.id);
        anyNegative = true;
      }
    }
    if (!anyNegative) return check;
    const afterZero = fullTrial();
    if (!cut(afterZero.accounts)) return afterZero;
    for (const id of Object.keys(credit)) clear(id);
    return fullTrial();
  }
  if (options.creditLikelyClean) {
    const settled = fullTrial();
    if (!cut(settled.accounts)) return settled;
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!cut(creditTrial())) return fullTrial();
  }
  const check = creditTrial();
  let anyNegative = false;
  for (const account of check) {
    if (account.cash < 0 && credit[account.id] != null) {
      clear(account.id);
      anyNegative = true;
    }
  }
  if (!anyNegative) return fullTrial();
  const afterZero = creditTrial();
  if (!cut(afterZero)) return fullTrial();
  for (const id of Object.keys(credit)) clear(id);
  return fullTrial();
}
