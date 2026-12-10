/**
 * Pure rules for transferring an absorbed corporation's investment holdings
 * (shares, bonds, index fund units, and IMF receivables) to its surviving
 * parent or sibling corporation.
 */

interface PlainShareholderRow {
  corporationId?: string;
  shares: number;
  superShares?: number;
}

interface PlainControlCorp {
  id: string;
  totalShares: number;
  superShareMultiplier?: number;
  shareholders: readonly PlainShareholderRow[];
}

interface SelfHeldShareReleasePlan {
  mode: "retire" | "float";
  shares: number;
}

export function weightedAverageCost(
  existingValue: number | undefined,
  existingQty: number,
  incomingValue: number | undefined,
  incomingQty: number
): number | undefined {
  const totalQty = existingQty + incomingQty;
  if (
    typeof existingValue === "number" &&
    Number.isFinite(existingValue) &&
    typeof incomingValue === "number" &&
    Number.isFinite(incomingValue) &&
    totalQty > 0
  ) {
    return (existingValue * existingQty + incomingValue * incomingQty) / totalQty;
  }
  return existingValue;
}

/**
 * Decides how self-held shares in the surviving corporation are released when
 * an absorbed subsidiary held equity in `toCorp`. Public survivors return the
 * shares to `publicFloat`; private survivors retire them out of `totalShares`
 * so `publicFloat` stays zero and `sum(shareholders) === totalShares`.
 */
export function planSelfHeldShareRelease(input: {
  isPrivate: boolean;
  totalShares: number;
  incomingShares: number;
}): SelfHeldShareReleasePlan {
  const shares = Math.max(0, Math.round(input.incomingShares));
  if (input.isPrivate && input.totalShares > shares) {
    return { mode: "retire", shares };
  }
  return { mode: "float", shares };
}

/**
 * Removes self-held shares that `fromCorp` owns in `toCorp` before a
 * stock-for-stock cap-table rollover so the deleted `fromCorp` is never
 * re-written onto `toCorp.shareholders` and post-merge voting power reflects
 * the released float.
 */
export function stripSelfHeldFromStockSwapToHolders<
  T extends { key: string; shares: number; superShares?: number },
>(input: {
  fromKey: string;
  toHolders: readonly T[];
  toPublicFloat: number;
}): {
  toHolders: T[];
  toPublicFloat: number;
  releasedShares: number;
} {
  let releasedShares = 0;
  const kept: T[] = [];
  for (const holder of input.toHolders) {
    if (holder.key === input.fromKey) {
      releasedShares += Math.max(0, Math.round(holder.shares));
    } else {
      kept.push(holder);
    }
  }
  return {
    toHolders: kept,
    toPublicFloat: Math.max(0, Math.round(input.toPublicFloat)) + releasedShares,
    releasedShares,
  };
}

function effectiveSupers(row: PlainShareholderRow): number {
  return Math.max(0, Math.min(row.superShares ?? 0, row.shares));
}

function validSuperMultiplier(multiplier: number | undefined): number {
  return typeof multiplier === "number" &&
    Number.isInteger(multiplier) &&
    multiplier >= 2 &&
    multiplier <= 10
    ? multiplier
    : 1;
}

function controllingCorporateParentId(corp: PlainControlCorp): string | null {
  const mult = validSuperMultiplier(corp.superShareMultiplier);
  let totalVotes = Math.max(0, corp.totalShares);
  if (mult > 1) {
    for (const sh of corp.shareholders) {
      totalVotes += effectiveSupers(sh) * (mult - 1);
    }
  }
  if (!(totalVotes > 0)) return null;

  const votesByCorp = new Map<string, number>();
  for (const sh of corp.shareholders) {
    if (!sh.corporationId || !(sh.shares > 0)) continue;
    const votes = sh.shares + (mult > 1 ? effectiveSupers(sh) * (mult - 1) : 0);
    votesByCorp.set(sh.corporationId, (votesByCorp.get(sh.corporationId) ?? 0) + votes);
  }

  let bestId: string | null = null;
  let bestPct = 0;
  for (const [corpId, votes] of votesByCorp) {
    const pct = (votes / totalVotes) * 100;
    if (pct > bestPct || (pct === bestPct && bestId !== null && corpId < bestId)) {
      bestPct = pct;
      bestId = corpId;
    }
  }
  return bestPct > 50 ? bestId : null;
}

/**
 * Checks whether transferring `fromCorpId`'s corporate shareholdings onto
 * `toCorpId` would give `toCorpId` (directly or transitively) majority voting
 * control over an ancestor that controls `toCorpId`, forming an ownership cycle.
 */
export function wouldHoldingsTransferCreateControlCycle(input: {
  fromCorpId: string;
  toCorpId: string;
  corporations: readonly PlainControlCorp[];
}): boolean {
  const { fromCorpId, toCorpId, corporations } = input;
  if (fromCorpId === toCorpId) return true;

  const childrenByParent = new Map<string, string[]>();
  for (const corp of corporations) {
    if (corp.id === fromCorpId) continue;
    const projectedHolders: PlainShareholderRow[] = [];
    for (const sh of corp.shareholders) {
      if (!(sh.shares > 0)) continue;
      if (sh.corporationId === fromCorpId) {
        if (corp.id === toCorpId) continue;
        projectedHolders.push({
          corporationId: toCorpId,
          shares: sh.shares,
        });
      } else {
        projectedHolders.push(sh);
      }
    }
    const parentId = controllingCorporateParentId({
      ...corp,
      shareholders: projectedHolders,
    });
    if (!parentId) continue;
    const list = childrenByParent.get(parentId) ?? [];
    list.push(corp.id);
    childrenByParent.set(parentId, list);
  }

  // Descend from `toCorpId`; if any control chain leads back to `toCorpId`, a cycle exists.
  const seen = new Set<string>();
  const stack = [...(childrenByParent.get(toCorpId) ?? [])];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === toCorpId) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    const next = childrenByParent.get(current);
    if (next) {
      for (const child of next) stack.push(child);
    }
  }
  return false;
}
