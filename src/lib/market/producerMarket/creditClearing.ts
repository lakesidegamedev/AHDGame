type Balance = { id: string; cash: number };

type IndexedBalances = {
  byIndex: readonly { id: string; index: number }[];
  accountCash(index: number): number;
};

type CreditBalances = readonly Balance[] | IndexedBalances;

export type CreditCutter = (id: string, closingCash: number, growth?: number) => boolean;

/** A line that comes up short again is cut by this many times more than before. */
const REPEAT_CUT_GROWTH = 4;
/** Rounds that shrink short lines before the ones still short are cleared. */
const CREDIT_CUT_ROUNDS = 6;

/**
 * Cuts a line by its shortfall, and by a growing multiple if the same line is
 * short again, so a line far above its spending still closes in a few rounds.
 * Lines that balance are never touched.
 */
export function repeatShortCutter(
  cutCredit: CreditCutter
): (id: string, closingCash: number) => boolean {
  const growthById = new Map<string, number>();
  return (id, closingCash) => {
    const growth = growthById.get(id) ?? 1;
    if (!cutCredit(id, closingCash, growth)) return false;
    growthById.set(id, growth * REPEAT_CUT_GROWTH);
    return true;
  };
}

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

/**
 * Settles with every credit line covered by the sales it was advanced against.
 * Only lines that are short are cut or cleared. A company that balances keeps its
 * line however many others fail, because losing it would stop a run that pays for itself.
 */
export function settleWithinProducerCredit<Result extends { accounts: CreditBalances }>(
  fullTrial: () => Result,
  creditTrial: (() => CreditBalances) | undefined,
  credit: Record<string, number>,
  cutCredit: CreditCutter,
  options: { creditLikelyClean?: boolean; onClearCredit?: (id: string) => void } = {}
): Result {
  const cutShort = repeatShortCutter(cutCredit);
  const cut = (accounts: CreditBalances) => scanBalances(accounts, cutShort);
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
  // Clearing one line can leave its suppliers short in the next pass. Every round
  // clears at least one line, so both clearing loops end.
  if (!creditTrial) {
    for (let round = 0; round < CREDIT_CUT_ROUNDS; round++) {
      const settled = fullTrial();
      if (!cut(settled.accounts)) return settled;
    }
    for (;;) {
      const settled = fullTrial();
      if (!clearNegative(settled.accounts)) return settled;
    }
  }
  if (options.creditLikelyClean) {
    const settled = fullTrial();
    if (!cut(settled.accounts)) return settled;
  }
  for (let round = 0; round < CREDIT_CUT_ROUNDS; round++) {
    if (!cut(creditTrial())) return fullTrial();
  }
  while (clearNegative(creditTrial()));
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
  cutCredit: CreditCutter,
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
    (id, cash, growth) => {
      if (!cutCredit(id, cash, growth)) return false;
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
