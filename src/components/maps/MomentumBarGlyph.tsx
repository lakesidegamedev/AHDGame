"use client";

import {
  computeMomentumBarLayout,
  type MomentumBarCandidate,
  type MomentumBarLayoutOptions,
} from "@/lib/maps/momentumBars";

export interface MomentumBarGlyphProps {
  bars: ReadonlyArray<MomentumBarCandidate>;
  scaleMax: number;
  /** X origin in parent SVG coordinates (defaults to 0). */
  x?: number;
  /** Y baseline in parent SVG coordinates (defaults to 0). */
  y?: number;
  /** Uniform scale multiplier for zoom normalization. */
  scale?: number;
  layout?: MomentumBarLayoutOptions;
}

/**
 * President Infinity-style vertical momentum bars anchored on a shared
 * baseline: positive momentum rises above the baseline, negative drops below.
 */
export function MomentumBarGlyph({
  bars,
  scaleMax,
  x = 0,
  y = 0,
  scale = 1,
  layout,
}: MomentumBarGlyphProps) {
  if (bars.length === 0) return null;

  const placed = computeMomentumBarLayout(bars, scaleMax, layout);
  const halfExtent = placed.totalWidth / 2 + 2;
  const transform =
    x === 0 && y === 0 && scale === 1
      ? undefined
      : `translate(${x}, ${y})${scale === 1 ? "" : ` scale(${scale})`}`;

  return (
    <g
      transform={transform}
      style={{ pointerEvents: "none" }}
      aria-hidden="true"
      data-testid="momentum-bar-glyph"
    >
      {/* Shadow + crisp baseline rule separating upward (+) and downward (-) momentum */}
      <line
        x1={-halfExtent}
        x2={halfExtent}
        y1={0}
        y2={0}
        stroke="rgba(15, 23, 42, 0.85)"
        strokeWidth={2.2}
        strokeLinecap="round"
      />
      <line
        x1={-halfExtent}
        x2={halfExtent}
        y1={0}
        y2={0}
        stroke="rgba(248, 250, 252, 0.9)"
        strokeWidth={1.1}
        strokeLinecap="round"
      />
      {placed.bars.map((bar) => (
        <rect
          key={bar.id}
          x={bar.x}
          y={bar.y}
          width={bar.width}
          height={bar.height}
          rx={0.7}
          fill={bar.color}
          stroke={bar.isYou ? "rgba(255, 255, 255, 0.95)" : "rgba(15, 23, 42, 0.88)"}
          strokeWidth={bar.isYou ? 0.9 : 0.7}
          data-direction={bar.direction}
        />
      ))}
    </g>
  );
}
