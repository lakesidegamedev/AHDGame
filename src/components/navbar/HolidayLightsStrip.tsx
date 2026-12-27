"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useBrowserPreferences } from "@/contexts/BrowserPreferencesContext";
import { useHolidayEffectsActive } from "@/lib/ui/holidaySeason";

const MULTICOLOR_BULBS = [
  { fill: "#ef4444", glow: "#f87171" },
  { fill: "#22c55e", glow: "#4ade80" },
  { fill: "#fbbf24", glow: "#fde047" },
  { fill: "#38bdf8", glow: "#7dd3fc" },
] as const;

// Bulb spacing in rendered pixels. The SVG viewBox tracks the strip's measured
// width 1:1 so bulbs keep their size instead of stretching on wide monitors.
const BULB_PITCH_PX = 44;
const FALLBACK_WIDTH_PX = 1280;

function useStripWidth(enabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(FALLBACK_WIDTH_PX);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const measure = (w: number) => {
      const next = Math.round(w);
      if (next > 0) setWidth(next);
    };

    measure(el.getBoundingClientRect().width);

    if (typeof ResizeObserver === "undefined") {
      const onResize = () => measure(el.getBoundingClientRect().width);
      window.addEventListener("resize", onResize);
      return () => window.removeEventListener("resize", onResize);
    }

    const ro = new ResizeObserver(([entry]) => measure(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [enabled]);

  return [ref, width] as const;
}

interface BulbSpec {
  id: number;
  xMid: number;
  sag: number;
  fill: string;
  glow: string;
  durationSec: string;
  delaySec: string;
}

function buildStrandGeometry(bulbCount: number, viewBoxWidth: number) {
  const step = viewBoxWidth / bulbCount;
  const sag = 8;
  let wirePath = "M 0 1";
  const bulbs: BulbSpec[] = [];

  for (let i = 0; i < bulbCount; i++) {
    const x0 = i * step;
    const xMid = x0 + step / 2;
    const x1 = x0 + step;
    wirePath += ` Q ${xMid.toFixed(1)} ${sag}, ${x1.toFixed(1)} 1`;

    const color = MULTICOLOR_BULBS[i % MULTICOLOR_BULBS.length];
    const durationSec = (2.6 + ((i * 7) % 11) * 0.24).toFixed(2);
    const delaySec = (((i * 5) % 9) * -0.45).toFixed(2);

    bulbs.push({
      id: i,
      xMid,
      sag,
      fill: color.fill,
      glow: color.glow,
      durationSec,
      delaySec,
    });
  }

  return { wirePath, bulbs };
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(query);
    setMatches(mql.matches);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}

function LightStrandSvg({
  bulbCount,
  viewBoxWidth,
  animate,
}: {
  bulbCount: number;
  viewBoxWidth: number;
  animate: boolean;
}) {
  const { wirePath, bulbs } = buildStrandGeometry(bulbCount, viewBoxWidth);
  const bulbClass = animate ? "ahd-holiday-bulb" : undefined;

  return (
    <svg
      viewBox={`0 0 ${viewBoxWidth} 20`}
      preserveAspectRatio="none"
      className="block h-5 w-full overflow-visible"
    >
      <path d={wirePath} fill="none" stroke="rgba(160, 174, 165, 0.34)" strokeWidth="1.15" />
      {bulbs.map((b) => {
        const twinkleStyle = animate
          ? ({
              "--ahd-twinkle-dur": `${b.durationSec}s`,
              "--ahd-twinkle-delay": `${b.delaySec}s`,
            } as CSSProperties)
          : undefined;

        return (
          <g key={b.id}>
            <rect
              x={b.xMid - 1.6}
              y={b.sag - 2.6}
              width="3.2"
              height="3.2"
              rx="0.8"
              fill="#2c3531"
            />
            {/* Concentric low-opacity halos avoid expensive live SVG blur filters on mobile GPUs. */}
            <circle
              className={bulbClass}
              cx={b.xMid}
              cy={b.sag + 3.8}
              r="7.4"
              fill={b.glow}
              opacity="0.10"
              style={twinkleStyle}
            />
            <circle
              className={bulbClass}
              cx={b.xMid}
              cy={b.sag + 3.8}
              r="4.8"
              fill={b.glow}
              opacity="0.22"
              style={twinkleStyle}
            />
            <ellipse
              className={bulbClass}
              cx={b.xMid}
              cy={b.sag + 3.8}
              rx="2.5"
              ry="3.7"
              fill={b.fill}
              style={twinkleStyle}
            />
            <circle cx={b.xMid - 0.7} cy={b.sag + 2.6} r="0.8" fill="#ffffff" opacity="0.75" />
          </g>
        );
      })}
    </svg>
  );
}

export interface HolidayLightsStripProps {
  position?: "bottom" | "top";
  variant?: "navbar" | "footer";
  /** Optional override for tests or previews. Defaults to the seasonal window. */
  holidayActive?: boolean;
}

/**
 * Delicate scalloped fairy-light strand rendered along the navbar bottom border
 * (or homepage footer top border) during the winter holiday season.
 */
export function HolidayLightsStrip({
  position = "bottom",
  variant = "navbar",
  holidayActive,
}: HolidayLightsStripProps) {
  const seasonalActive = useHolidayEffectsActive();
  const { lowRam } = useBrowserPreferences();
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const isHoliday = holidayActive ?? seasonalActive;
  const [stripRef, stripWidth] = useStripWidth(isHoliday);

  if (!isHoliday) return null;

  const positionClass = position === "top" ? "top-0" : "top-[calc(100%-2px)]";
  const bulbCount = Math.max(2, Math.round(stripWidth / BULB_PITCH_PX));

  return (
    <div
      ref={stripRef}
      className={`pointer-events-none absolute inset-x-0 ${positionClass} z-[3] h-5 select-none overflow-visible`}
      aria-hidden="true"
      data-holiday-lights={variant}
    >
      <LightStrandSvg
        bulbCount={bulbCount}
        viewBoxWidth={stripWidth}
        animate={!lowRam && !prefersReducedMotion}
      />
    </div>
  );
}
