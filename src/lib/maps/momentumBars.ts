/**
 * Pure layout, ordering, and formatting helpers for President Infinity-style
 * Campaign Support momentum bars rendered on both Country Maps and Campaign Manager.
 *
 * Baseline = 50 Campaign Support (0 momentum):
 * - Support > 50 extends upward (+momentum)
 * - Support < 50 extends downward (-momentum)
 */

export const NEUTRAL_CAMPAIGN_SUPPORT = 50;
export const MAX_ABS_MOMENTUM = 50;
export const DEFAULT_MOMENTUM_SCALE_FLOOR = 15;
export const DEFAULT_MAX_BARS_PER_REGION = 6;

export interface MomentumBarCandidate {
  id: string;
  name: string;
  partyId: string;
  partyAbbr: string;
  /** Hex fill colour for this candidate's bar (party or primary shade). */
  color: string;
  /** Raw Campaign Support (0..100, neutral 50). */
  support: number;
  /** Signed momentum = support - 50 (-50..+50). */
  momentum: number;
  sharePct?: number;
  isYou?: boolean;
}

export interface RegionMomentumBars {
  regionId: string;
  regionLabel: string;
  raceId: string;
  raceLabel: string;
  electionType: string;
  stage: "primary" | "general" | "upcoming" | "final";
  isPrimary: boolean;
  isNational: boolean;
  bars: MomentumBarCandidate[];
}

export interface MomentumBarLayoutOptions {
  maxHeight?: number;
  barWidth?: number;
  gap?: number;
  minNonZeroHeight?: number;
  zeroNubHeight?: number;
}

export interface PlacedMomentumBar extends MomentumBarCandidate {
  x: number;
  y: number;
  width: number;
  height: number;
  direction: "up" | "down" | "flat";
}

export interface MomentumBarClusterLayout {
  totalWidth: number;
  maxUpHeight: number;
  maxDownHeight: number;
  bars: PlacedMomentumBar[];
}

/** Clamp Campaign Support to [0, 100], falling back to neutral 50 when missing. */
export function clampSupportScore(support: number | undefined | null): number {
  if (typeof support !== "number" || !Number.isFinite(support)) {
    return NEUTRAL_CAMPAIGN_SUPPORT;
  }
  return Math.max(0, Math.min(100, support));
}

/** Signed momentum relative to neutral 50 Campaign Support (-50..+50). */
export function computeSignedMomentum(support: number | undefined | null): number {
  const clamped = clampSupportScore(support);
  return Math.round((clamped - NEUTRAL_CAMPAIGN_SUPPORT) * 10) / 10;
}

/** Format signed momentum outside JSX so numeric contract rules stay happy. */
export function formatSignedMomentum(momentum: number): string {
  const rounded = Math.round(momentum * 10) / 10;
  if (rounded > 0) return `+${rounded.toFixed(1)}`;
  if (rounded < 0) return rounded.toFixed(1);
  return "0.0";
}

/** Format Campaign Support score (0..100) outside JSX. */
export function formatSupportScore(support: number): string {
  const clamped = clampSupportScore(support);
  const rounded = Math.round(clamped * 10) / 10;
  if (Math.abs(rounded - Math.round(rounded)) < 0.05) {
    return String(Math.round(rounded));
  }
  return rounded.toFixed(1);
}

/**
 * Order candidates for consistent left-to-right bar placement across regions:
 * - General / upcoming: cap by prominence when crowded, then sort by partyId
 *   (with name/id tie-break) so every state keeps the same party column order.
 * - Primary: sort by share desc, then |momentum| desc so leading contenders
 *   stay prominent.
 */
export function orderMomentumBars(
  candidates: ReadonlyArray<MomentumBarCandidate>,
  options: { isPrimary?: boolean; maxBars?: number } = {}
): MomentumBarCandidate[] {
  const isPrimary = options.isPrimary ?? false;
  const maxBars = Math.max(1, options.maxBars ?? DEFAULT_MAX_BARS_PER_REGION);
  if (candidates.length === 0) return [];

  if (isPrimary) {
    return [...candidates]
      .sort((a, b) => {
        if (b.isYou !== a.isYou) return a.isYou ? -1 : 1;
        const shareDiff = (b.sharePct ?? 0) - (a.sharePct ?? 0);
        if (Math.abs(shareDiff) > 0.05) return shareDiff;
        const momDiff = Math.abs(b.momentum) - Math.abs(a.momentum);
        if (Math.abs(momDiff) > 0.05) return momDiff;
        return a.id.localeCompare(b.id);
      })
      .slice(0, maxBars);
  }

  let kept = [...candidates];
  if (kept.length > maxBars) {
    kept.sort((a, b) => {
      if (b.isYou !== a.isYou) return a.isYou ? -1 : 1;
      const momDiff = Math.abs(b.momentum) - Math.abs(a.momentum);
      if (Math.abs(momDiff) > 0.05) return momDiff;
      const shareDiff = (b.sharePct ?? 0) - (a.sharePct ?? 0);
      if (Math.abs(shareDiff) > 0.05) return shareDiff;
      return a.partyId.localeCompare(b.partyId) || a.id.localeCompare(b.id);
    });
    kept = kept.slice(0, maxBars);
  }

  return kept.sort((a, b) => {
    const partyCmp = a.partyId.localeCompare(b.partyId);
    if (partyCmp !== 0) return partyCmp;
    const shareDiff = (b.sharePct ?? 0) - (a.sharePct ?? 0);
    if (Math.abs(shareDiff) > 0.05) return shareDiff;
    return a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  });
}

/** Pick a shared vertical scale ceiling (in |momentum| units, 15..50) across visible regions. */
export function computeMapMomentumScale(regions: Iterable<RegionMomentumBars>): number {
  let peak = 0;
  for (const region of regions) {
    for (const bar of region.bars) {
      const mag = Math.abs(bar.momentum);
      if (mag > peak) peak = mag;
    }
  }
  const roundedUp = Math.ceil(peak / 5) * 5;
  return Math.min(MAX_ABS_MOMENTUM, Math.max(DEFAULT_MOMENTUM_SCALE_FLOOR, roundedUp));
}

/** Compute SVG coordinates relative to (0, 0) baseline for a region's bar cluster. */
export function computeMomentumBarLayout(
  bars: ReadonlyArray<MomentumBarCandidate>,
  scaleMax: number,
  options: MomentumBarLayoutOptions = {}
): MomentumBarClusterLayout {
  const maxHeight = options.maxHeight ?? 26;
  const barWidth = options.barWidth ?? 4.5;
  const gap = options.gap ?? 1.2;
  const minNonZeroHeight = options.minNonZeroHeight ?? 2.2;
  const zeroNubHeight = options.zeroNubHeight ?? 1.4;
  const safeScale = Math.max(1, scaleMax);

  if (bars.length === 0) {
    return { totalWidth: 0, maxUpHeight: 0, maxDownHeight: 0, bars: [] };
  }

  const totalWidth = bars.length * barWidth + (bars.length - 1) * gap;
  const startX = -totalWidth / 2;
  let maxUpHeight = 0;
  let maxDownHeight = 0;

  const placed: PlacedMomentumBar[] = bars.map((bar, index) => {
    const x = startX + index * (barWidth + gap);
    const mag = Math.abs(bar.momentum);
    if (bar.momentum > 0) {
      const rawH = (Math.min(mag, safeScale) / safeScale) * maxHeight;
      const height = Math.max(minNonZeroHeight, rawH);
      maxUpHeight = Math.max(maxUpHeight, height);
      return { ...bar, x, y: -height, width: barWidth, height, direction: "up" };
    }
    if (bar.momentum < 0) {
      const rawH = (Math.min(mag, safeScale) / safeScale) * maxHeight;
      const height = Math.max(minNonZeroHeight, rawH);
      maxDownHeight = Math.max(maxDownHeight, height);
      return { ...bar, x, y: 0, width: barWidth, height, direction: "down" };
    }
    return {
      ...bar,
      x,
      y: -zeroNubHeight / 2,
      width: barWidth,
      height: zeroNubHeight,
      direction: "flat",
    };
  });

  return { totalWidth, maxUpHeight, maxDownHeight, bars: placed };
}

/** Width of a bar cluster before scaling, useful for keeping neighboring labels clear. */
export function estimateMomentumClusterWidth(barCount: number, barWidth = 4.5, gap = 1.2): number {
  if (barCount <= 0) return 0;
  return barCount * barWidth + (barCount - 1) * gap;
}
