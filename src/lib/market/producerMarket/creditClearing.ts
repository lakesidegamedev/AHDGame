type Balance = { id: string; cash: number };

type IndexedBalances = {
  byIndex: readonly { id: string; index: number }[];
  accountCash(index: number): number;
};

type CreditBalances = readonly Balance[] | IndexedBalances;

function scanBalances(
  balances: CreditBalances,
  visit: (id: string, cash: number) => boolean
): boolean {
  let changed = false;
  if ("byIndex" in balances) {
    for (const { id, index } of balances.byIndex)
      if (visit(id, balances.accountCash(index))) changed = true;
  } else {
    for (const { id, cash } of balances) if (visit(id, cash)) changed = true;
  }
  return changed;
}

export function settleWithinProducerCredit<Result extends { accounts: CreditBalances }>(
  fullTrial: () => Result,
  creditTrial: (() => CreditBalances) | undefined,
  credit: Record<string, number>,
  cutCredit: (id: string, closingCash: number) => boolean,
  options: { creditLikelyClean?: boolean; onClearCredit?: (id: string) => void } = {}
): Result {
  const cut = (accounts: CreditBalances) => scanBalances(accounts, cutCredit);
  const clear = (id: string) => {
    delete credit[id];
    options.onClearCredit?.(id);
  };
  const clearNegative = (accounts: CreditBalances) =>
    scanBalances(accounts, (id, cash) => {
      if (!(cash < 0) || credit[id] == null) return false;
      clear(id);
      return true;
    });
  if (!creditTrial) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const settled = fullTrial();
      if (!cut(settled.accounts)) return settled;
    }
    const check = fullTrial();
    if (!clearNegative(check.accounts)) return check;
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
  if (!clearNegative(creditTrial())) return fullTrial();
  const afterZero = creditTrial();
  if (!cut(afterZero)) return fullTrial();
  for (const id of Object.keys(credit)) clear(id);
  return fullTrial();
}

interface PreparedCompactCreditPass<Preview> {
  creditAccounts: IndexedBalances["byIndex"];
  settleCreditPass(includeSeededFills: boolean): Pick<IndexedBalances, "accountCash">;
  readLastCompactPreviewPass(): Preview;
}

export function settlePreparedCompactWithinCredit<Preview>(
  ready: PreparedCompactCreditPass<Preview>,
  includeSeededFills: boolean,
  creditLikelyClean: boolean,
  credit: Record<string, number>,
  cutCredit: (id: string, cash: number) => boolean,
  onClearCredit: (id: string) => void,
  onPass: () => void
): Preview {
  let checked: { accounts: IndexedBalances } | undefined;
  const trial = () => {
    if (!checked) {
      onPass();
      const result = ready.settleCreditPass(includeSeededFills);
      checked = { accounts: { byIndex: ready.creditAccounts, accountCash: result.accountCash } };
    }
    return checked;
  };
  settleWithinProducerCredit(
    trial,
    () => trial().accounts,
    credit,
    (id, cash) => {
      if (!cutCredit(id, cash)) return false;
      checked = undefined;
      return true;
    },
    {
      creditLikelyClean,
      onClearCredit: (id) => {
        checked = undefined;
        onClearCredit(id);
      },
    }
  );
  return ready.readLastCompactPreviewPass();
}
