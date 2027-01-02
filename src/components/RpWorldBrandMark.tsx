import type { CSSProperties } from "react";

const RED_BRUSH_X_STYLE: CSSProperties = {
  position: "absolute",
  left: "-7%",
  top: "-12%",
  width: "114%",
  height: "124%",
  pointerEvents: "none",
  overflow: "visible",
};

const WORLD_STYLE: CSSProperties = {
  position: "relative",
  display: "inline-block",
  fontFamily: 'var(--font-marker), "Permanent Marker", "Marker Felt", cursive',
  fontWeight: 400,
  fontSize: "0.94em",
  lineHeight: 1,
  letterSpacing: "0.01em",
  color: "#faf6ed",
  transform: "rotate(-3.5deg) translateY(-0.04em)",
  textShadow: "0 3px 18px rgba(0, 0, 0, 0.65)",
  marginLeft: "0.06em",
};

const UNDERLINE_STYLE: CSSProperties = {
  position: "absolute",
  left: "-3%",
  right: "-3%",
  bottom: "-0.14em",
  height: "0.22em",
  width: "106%",
  overflow: "visible",
  pointerEvents: "none",
};

export interface RpWorldBrandMarkProps {
  /** Include a trailing period for hero headlines ("A House/WORLD Divided."). */
  trailingPeriod?: boolean;
  /** Compact mode slightly tightens spacing for navbars and login headers. */
  compact?: boolean;
  className?: string;
}

/**
 * Option C RP-mode wordmark: keeps "A House Divided" visible with a hand-drawn
 * red brush X through "House" and a chalk-white marker "WORLD" next to it.
 */
export function RpWorldBrandMark({
  trailingPeriod = false,
  compact = false,
  className,
}: RpWorldBrandMarkProps) {
  const spoken = trailingPeriod ? "A World Divided." : "A World Divided";
  return (
    <span className={className}>
      <span className="sr-only">{spoken}</span>
      <span
        aria-hidden="true"
        style={{
          display: "inline-flex",
          flexWrap: "wrap",
          alignItems: "baseline",
          columnGap: compact ? "0.2em" : "0.24em",
        }}
      >
        <span>A</span>
        <span style={{ position: "relative", display: "inline-block", padding: "0 2px" }}>
          <span style={{ color: "rgba(255, 255, 255, 0.52)" }}>House</span>
          <svg style={RED_BRUSH_X_STYLE} viewBox="0 0 180 72" preserveAspectRatio="none">
            <path
              d="M6,9 C52,27 118,45 174,64"
              stroke="#e53935"
              strokeWidth={compact ? "8" : "7.2"}
              strokeLinecap="round"
              fill="none"
            />
            <path
              d="M12,63 C60,41 124,20 170,7"
              stroke="#e53935"
              strokeWidth={compact ? "7.2" : "6.4"}
              strokeLinecap="round"
              fill="none"
            />
          </svg>
        </span>
        <span style={WORLD_STYLE}>
          WORLD
          <svg style={UNDERLINE_STYLE} viewBox="0 0 190 14" preserveAspectRatio="none">
            <path
              d="M3,10 C60,3 130,4 187,8"
              stroke="#e53935"
              strokeWidth={compact ? "4.6" : "4"}
              strokeLinecap="round"
              fill="none"
            />
          </svg>
        </span>
        <span>{trailingPeriod ? "Divided." : "Divided"}</span>
      </span>
    </span>
  );
}
