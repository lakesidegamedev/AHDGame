export interface ContributionWeight {
  contributorKind: "character" | "corporation";
  contributorId: string;
  totalContributed: number;
}

export interface PayoutShare {
  characterId: string;
  amount: number;
}

export function clampDisbursementPct(pct: number | undefined, maxPct: number): number {
  if (typeof pct !== "number" || !Number.isFinite(pct)) return 0;
  const max = Number.isFinite(maxPct) && maxPct > 0 ? Math.min(1, maxPct) : 1;
  return Math.max(0, Math.min(max, pct));
}

export function eligiblePlayerContributions(
  contributions: readonly ContributionWeight[]
): ContributionWeight[] {
  return contributions.filter(
    (entry) =>
      entry.contributorKind === "character" &&
      Number.isFinite(entry.totalContributed) &&
      entry.totalContributed > 0
  );
}

export function distributeProRata(
  total: number,
  entries: readonly { id: string; weight: number }[]
): PayoutShare[] {
  if (!Number.isFinite(total) || total <= 0) return [];
  const eligible = entries
    .filter((entry) => Number.isFinite(entry.weight) && entry.weight > 0 && entry.id.length > 0)
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const sumWeight = eligible.reduce((sum, entry) => sum + entry.weight, 0);
  if (sumWeight <= 0) return [];

  const pool = Math.floor(total);
  const shares = eligible.map(({ id, weight }) => {
    const exact = (weight / sumWeight) * pool;
    const amount = Math.floor(exact);
    return { characterId: id, amount, remainder: exact - amount };
  });
  const remaining = pool - shares.reduce((sum, share) => sum + share.amount, 0);
  const ranked = [...shares].sort((a, b) => b.remainder - a.remainder);
  for (const share of ranked.slice(0, Math.max(0, remaining))) share.amount += 1;
  return shares
    .filter(({ amount }) => amount > 0)
    .map(({ characterId, amount }) => ({ characterId, amount }));
}

export function disbursementPayouts(
  receipts: number,
  pct: number | undefined,
  maxPct: number,
  contributions: readonly ContributionWeight[],
  availableTreasury = receipts
): { pool: number; payouts: PayoutShare[] } {
  if (!Number.isFinite(receipts) || receipts <= 0) return { pool: 0, payouts: [] };
  const clamped = clampDisbursementPct(pct, maxPct);
  const pool = Math.min(Math.round(receipts * clamped), Math.floor(availableTreasury));
  if (pool <= 0) return { pool: 0, payouts: [] };
  const entries = eligiblePlayerContributions(contributions)
    .filter((entry) => entry.contributorId.length > 0)
    .map((entry) => ({ id: entry.contributorId, weight: entry.totalContributed }));
  return { pool, payouts: distributeProRata(pool, entries) };
}

export function votingPowerShares(contributions: readonly ContributionWeight[]): Array<{
  contributorKind: "character" | "corporation";
  contributorId: string;
  weight: number;
  share: number;
}> {
  const positive = contributions.filter(
    (entry) => Number.isFinite(entry.totalContributed) && entry.totalContributed > 0
  );
  const total = positive.reduce((sum, entry) => sum + entry.totalContributed, 0);
  if (total <= 0) return [];
  return positive
    .map((entry) => ({
      contributorKind: entry.contributorKind,
      contributorId: entry.contributorId,
      weight: entry.totalContributed,
      share: entry.totalContributed / total,
    }))
    .sort((a, b) => b.weight - a.weight);
}
