import { isValidSuperShareMultiplier } from "../superShares";

export type VotingStructureMultiplier = number | null;
export type VotingStructureConsentClass = "common" | "weighted";

export interface VotingStructureShareholder {
  characterId?: string;
  corporationId?: string;
  shares?: number;
  superShares?: number;
}

export function normalizeVotingStructureMultiplier(
  value: unknown
): VotingStructureMultiplier | undefined {
  if (value === null || value === 1) return null;
  if (isValidSuperShareMultiplier(value)) return value;
  return undefined;
}

export function currentVotingStructureMultiplier(corp: {
  superShareMultiplier?: number;
}): VotingStructureMultiplier {
  return isValidSuperShareMultiplier(corp.superShareMultiplier) ? corp.superShareMultiplier : null;
}

export function votingStructureChangeKind(
  current: VotingStructureMultiplier,
  target: VotingStructureMultiplier
): "noop" | "adopt" | "increase" | "decrease" | "remove" {
  if (current === target) return "noop";
  if (current === null) return "adopt";
  if (target === null) return "remove";
  return target > current ? "increase" : "decrease";
}

export function requiredConsentClass(
  current: VotingStructureMultiplier,
  target: VotingStructureMultiplier
): VotingStructureConsentClass | null {
  const kind = votingStructureChangeKind(current, target);
  if (kind === "adopt" || kind === "increase") return "common";
  if (kind === "decrease" || kind === "remove") return "weighted";
  return null;
}

function holderVoterKey(holder: VotingStructureShareholder): string | null {
  if (holder.characterId) return holder.characterId;
  if (holder.corporationId) return `corp:${holder.corporationId}`;
  return null;
}

function classWeightForHolder(
  holder: VotingStructureShareholder,
  targetClass: VotingStructureConsentClass
): number {
  const shares = Math.max(0, holder.shares ?? 0);
  const supers = Math.max(0, Math.min(holder.superShares ?? 0, shares));
  return targetClass === "weighted" ? supers : Math.max(0, shares - supers);
}

export function classConsentVoterWeight(opts: {
  voterKey: string;
  shareholders: ReadonlyArray<VotingStructureShareholder>;
  targetClass: VotingStructureConsentClass;
}): number {
  let weight = 0;
  for (const holder of opts.shareholders) {
    if (holderVoterKey(holder) !== opts.voterKey) continue;
    weight += classWeightForHolder(holder, opts.targetClass);
  }
  return weight;
}

export function tallyClassConsent(opts: {
  votes: Record<string, string>;
  shareholders: ReadonlyArray<VotingStructureShareholder>;
  targetClass: VotingStructureConsentClass;
}): { yesShares: number; noShares: number; totalCast: number; passed: boolean } {
  const weightsByVoter = new Map<string, number>();
  for (const holder of opts.shareholders) {
    const key = holderVoterKey(holder);
    if (!key) continue;
    const weight = classWeightForHolder(holder, opts.targetClass);
    if (weight <= 0) continue;
    weightsByVoter.set(key, (weightsByVoter.get(key) ?? 0) + weight);
  }
  let yesShares = 0;
  let noShares = 0;
  for (const [voterKey, vote] of Object.entries(opts.votes)) {
    if (vote !== "yes" && vote !== "no") continue;
    const weight = weightsByVoter.get(voterKey) ?? 0;
    if (weight <= 0) continue;
    if (vote === "yes") yesShares += weight;
    else noShares += weight;
  }
  const totalCast = yesShares + noShares;
  const eligibleWeight = [...weightsByVoter.values()].reduce((sum, w) => sum + w, 0);
  // Empty-class rule: a consent class with no eligible voters cannot block a
  // change that requires its consent, so an empty class consents by default.
  const passed = eligibleWeight === 0 ? true : totalCast > 0 && yesShares > noShares;
  return {
    yesShares,
    noShares,
    totalCast,
    passed,
  };
}

/**
 * Super-share counts per shareholder after a voting structure change.
 * Adopting WVR marks the sitting CEO's shares as supershares. Changing the
 * multiplier keeps existing super-share entitlements. Removing WVR clears all
 * entitlements so a later adoption starts from common stock.
 */
export function computeVotingStructureSuperShares(
  shareholders: ReadonlyArray<VotingStructureShareholder>,
  opts: {
    currentMultiplier: VotingStructureMultiplier;
    targetMultiplier: VotingStructureMultiplier;
    ceoCharacterId?: string | null;
  }
): number[] {
  return shareholders.map((holder) => {
    const shares = Math.max(0, holder.shares ?? 0);
    if (opts.targetMultiplier === null) return 0;
    if (opts.currentMultiplier === null) {
      return holder.characterId === opts.ceoCharacterId ? shares : 0;
    }
    return Math.max(0, Math.min(holder.superShares ?? 0, shares));
  });
}
