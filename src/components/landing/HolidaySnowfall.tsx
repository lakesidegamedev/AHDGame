"use client";

import type { CSSProperties } from "react";
import { useHolidayEffectsActive } from "@/lib/ui/holidaySeason";

interface FlakeSpec {
  id: number;
  leftPct: number;
  sizePx: number;
  opacity: number;
  durationSec: number;
  delaySec: number;
  driftPx: number;
}

const SNOWFLAKES: readonly FlakeSpec[] = [
  { id: 0, leftPct: 4, sizePx: 2.5, opacity: 0.32, durationSec: 15, delaySec: -2, driftPx: 18 },
  { id: 1, leftPct: 10, sizePx: 3.2, opacity: 0.4, durationSec: 19, delaySec: -9, driftPx: -14 },
  { id: 2, leftPct: 16, sizePx: 2.0, opacity: 0.28, durationSec: 17, delaySec: -5, driftPx: 12 },
  { id: 3, leftPct: 22, sizePx: 3.5, opacity: 0.44, durationSec: 21, delaySec: -14, driftPx: -20 },
  { id: 4, leftPct: 28, sizePx: 2.4, opacity: 0.3, durationSec: 16, delaySec: -7, driftPx: 16 },
  { id: 5, leftPct: 35, sizePx: 2.8, opacity: 0.36, durationSec: 22, delaySec: -11, driftPx: -12 },
  { id: 6, leftPct: 41, sizePx: 2.2, opacity: 0.26, durationSec: 18, delaySec: -3, driftPx: 22 },
  { id: 7, leftPct: 47, sizePx: 3.4, opacity: 0.42, durationSec: 20, delaySec: -16, driftPx: -16 },
  { id: 8, leftPct: 53, sizePx: 2.4, opacity: 0.32, durationSec: 15, delaySec: -8, driftPx: 14 },
  { id: 9, leftPct: 59, sizePx: 3.8, opacity: 0.48, durationSec: 23, delaySec: -4, driftPx: -22 },
  { id: 10, leftPct: 65, sizePx: 2.2, opacity: 0.28, durationSec: 17, delaySec: -12, driftPx: 18 },
  { id: 11, leftPct: 71, sizePx: 3.2, opacity: 0.42, durationSec: 19, delaySec: -6, driftPx: -14 },
  { id: 12, leftPct: 77, sizePx: 2.6, opacity: 0.34, durationSec: 21, delaySec: -15, driftPx: 20 },
  { id: 13, leftPct: 83, sizePx: 3.6, opacity: 0.46, durationSec: 16, delaySec: -10, driftPx: -18 },
  { id: 14, leftPct: 89, sizePx: 2.2, opacity: 0.3, durationSec: 18, delaySec: -1, driftPx: 12 },
  { id: 15, leftPct: 95, sizePx: 3.0, opacity: 0.38, durationSec: 20, delaySec: -13, driftPx: -16 },
  { id: 16, leftPct: 13, sizePx: 2.0, opacity: 0.24, durationSec: 24, delaySec: -17, driftPx: 10 },
  { id: 17, leftPct: 38, sizePx: 2.6, opacity: 0.32, durationSec: 25, delaySec: -19, driftPx: -14 },
  { id: 18, leftPct: 62, sizePx: 2.4, opacity: 0.3, durationSec: 22, delaySec: -18, driftPx: 16 },
  { id: 19, leftPct: 86, sizePx: 2.8, opacity: 0.35, durationSec: 23, delaySec: -7, driftPx: -12 },
];

/**
 * Sparse, low-contrast snow drifting behind the landing page hero copy.
 * Automatically disabled outside the winter holiday window, when seasonal
 * effects are toggled off, or when prefers-reduced-motion is set.
 */
export function HolidaySnowfall({ holidayActive }: { holidayActive?: boolean }) {
  const seasonalActive = useHolidayEffectsActive();
  const active = holidayActive ?? seasonalActive;

  if (!active) return null;

  return (
    <div
      className="pointer-events-none absolute inset-0 z-[2] select-none overflow-hidden"
      aria-hidden="true"
      data-holiday-snowfall="true"
    >
      {SNOWFLAKES.map((flake) => {
        const style = {
          left: `${flake.leftPct}%`,
          width: `${flake.sizePx}px`,
          height: `${flake.sizePx}px`,
          opacity: flake.opacity,
          "--ahd-snow-dur": `${flake.durationSec}s`,
          "--ahd-snow-delay": `${flake.delaySec}s`,
          "--ahd-snow-drift": `${flake.driftPx}px`,
        } as CSSProperties;

        return (
          <span
            key={flake.id}
            className="ahd-snow-flake absolute -top-2 rounded-full bg-white"
            style={style}
          />
        );
      })}
    </div>
  );
}
