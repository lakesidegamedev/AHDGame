import { isRpMode, type RegionMode } from "./rpModeManifest";

export type RpFounderRequirementReason = "founders-not-3" | "founders-not-2" | "founders-not-1";

export interface RpFounderRequirement {
  minFounders: number;
  reasonCode: RpFounderRequirementReason;
}

export interface RpQuorumResult {
  requiredVotes: number;
  scaledForSmallCountry: boolean;
}

/** Pure clamp so party-creation state requirements never exceed live country regions. */
export function clampStatesRequired(statesRequired: number, liveCountryStateCount: number): number {
  if (!Number.isFinite(liveCountryStateCount) || liveCountryStateCount <= 0) return statesRequired;
  return Math.min(statesRequired, liveCountryStateCount);
}

/** Determine required human founders for charter creation by world mode and active players. */
export function resolveRpFounderRequirement(opts: {
  regionMode?: RegionMode | string | null;
  activeHumanPlayers?: number | null;
}): RpFounderRequirement {
  if (!isRpMode(opts.regionMode)) {
    return { minFounders: 3, reasonCode: "founders-not-3" };
  }
  if (
    opts.activeHumanPlayers != null &&
    Number.isFinite(opts.activeHumanPlayers) &&
    opts.activeHumanPlayers <= 1
  ) {
    return { minFounders: 1, reasonCode: "founders-not-1" };
  }
  return { minFounders: 2, reasonCode: "founders-not-2" };
}

/** Scale minimum vote quorum for 1 to 3 active human players in RP mode. */
export function resolveRpQuorum(opts: {
  regionMode?: RegionMode | string | null;
  activeHumanPlayers?: number | null;
  totalSeats: number;
  baseMinVotes: number;
}): RpQuorumResult {
  const totalSeats = Number.isFinite(opts.totalSeats) ? Math.floor(opts.totalSeats) : 0;
  if (totalSeats <= 0) {
    return { requiredVotes: 0, scaledForSmallCountry: false };
  }

  const base = Number.isFinite(opts.baseMinVotes) ? Math.ceil(opts.baseMinVotes) : 1;
  const clampedBase = Math.max(1, Math.min(totalSeats, base));

  if (
    !isRpMode(opts.regionMode) ||
    opts.activeHumanPlayers == null ||
    !Number.isFinite(opts.activeHumanPlayers) ||
    opts.activeHumanPlayers > 3
  ) {
    return { requiredVotes: clampedBase, scaledForSmallCountry: false };
  }

  const players = Math.max(1, Math.floor(opts.activeHumanPlayers));
  const scaled =
    players === 1
      ? 1
      : players === 2
        ? Math.max(1, Math.ceil(clampedBase * 0.5))
        : Math.max(1, Math.ceil(clampedBase * 0.75));
  const requiredVotes = Math.max(1, Math.min(clampedBase, scaled));

  return {
    requiredVotes,
    scaledForSmallCountry: requiredVotes < clampedBase,
  };
}
