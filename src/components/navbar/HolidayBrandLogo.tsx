"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { SHELL_LOGO_URL } from "@/lib/images/cdnStaticUrls";
import {
  newYearCelebrationYear,
  useHolidayEffectsActive,
  useNewYearHolidayWindow,
} from "@/lib/ui/holidaySeason";

/** Initial delay before the first seasonal flip after page load. */
const FIRST_FLIP_DELAY_MS = 8_000;
/** Time between subsequent flips. */
const FLIP_INTERVAL_MS = 22_000;
/** How long the wreath stays visible before spinning back to the AHD logo. */
const WREATH_HOLD_MS = 3_500;

function HolidayWreathSvg() {
  return (
    <svg viewBox="0 0 100 100" className="h-full w-full" aria-hidden="true">
      <circle cx="50" cy="50" r="46" fill="none" stroke="#14452b" strokeWidth="2" opacity="0.25" />
      <circle cx="50" cy="50" r="34" fill="none" stroke="#14532d" strokeWidth="14" />
      <circle
        cx="50"
        cy="50"
        r="34"
        fill="none"
        stroke="#1d6f42"
        strokeWidth="9"
        strokeDasharray="10 6"
        strokeLinecap="round"
      />
      <circle
        cx="50"
        cy="50"
        r="37"
        fill="none"
        stroke="#228b4e"
        strokeWidth="4.5"
        strokeDasharray="6 9"
        strokeLinecap="round"
      />
      <circle
        cx="50"
        cy="50"
        r="31"
        fill="none"
        stroke="#0f3d21"
        strokeWidth="4"
        strokeDasharray="7 8"
        strokeLinecap="round"
      />
      <g stroke="#34a85a" strokeWidth="2.2" strokeLinecap="round">
        <line x1="50" y1="12" x2="55" y2="17" />
        <line x1="76" y1="24" x2="72" y2="30" />
        <line x1="87" y1="50" x2="81" y2="54" />
        <line x1="76" y1="76" x2="70" y2="73" />
        <line x1="24" y1="76" x2="29" y2="71" />
        <line x1="13" y1="50" x2="19" y2="46" />
        <line x1="24" y1="24" x2="30" y2="27" />
      </g>
      <g fill="#e6b84c">
        <circle cx="50" cy="15.5" r="2.6" />
        <circle cx="79.5" cy="34" r="2.4" />
        <circle cx="79.5" cy="66" r="2.4" />
        <circle cx="20.5" cy="66" r="2.4" />
        <circle cx="20.5" cy="34" r="2.4" />
      </g>
      <g fill="#c81e3a">
        <circle cx="34" cy="19" r="2.8" />
        <circle cx="38.5" cy="17.5" r="2.3" />
        <circle cx="66" cy="19" r="2.8" />
        <circle cx="61.5" cy="17.5" r="2.3" />
        <circle cx="84" cy="50" r="2.8" />
        <circle cx="82.5" cy="54.5" r="2.3" />
        <circle cx="16" cy="50" r="2.8" />
        <circle cx="17.5" cy="54.5" r="2.3" />
      </g>
      <path d="M50 81 L39 95 L45 94 L50 85 Z" fill="#9f1239" />
      <path d="M50 81 L61 95 L55 94 L50 85 Z" fill="#be123c" />
      <path d="M50 81 C42 74, 31 74, 33 83 C35 89, 44 87, 50 83 Z" fill="#c81e3a" />
      <path d="M50 81 C58 74, 69 74, 67 83 C65 89, 56 87, 50 83 Z" fill="#dc2645" />
      <circle cx="50" cy="81.5" r="4.2" fill="#9f1239" stroke="#f43f5e" strokeWidth="1" />
    </svg>
  );
}

function NewYearMedallionSvg({ year }: { year: number }) {
  return (
    <svg viewBox="0 0 100 100" className="h-full w-full" aria-hidden="true">
      <circle cx="50" cy="50" r="46" fill="#0f172a" stroke="#e6b84c" strokeWidth="4" />
      <circle cx="50" cy="50" r="39" fill="none" stroke="#fef08a" strokeWidth="1.2" opacity="0.6" />
      <g stroke="#fbbf24" strokeWidth="2.2" strokeLinecap="round" opacity="0.9">
        <line x1="50" y1="12" x2="50" y2="21" />
        <line x1="50" y1="79" x2="50" y2="88" />
        <line x1="12" y1="50" x2="21" y2="50" />
        <line x1="79" y1="50" x2="88" y2="50" />
        <line x1="23" y1="23" x2="29" y2="29" />
        <line x1="71" y1="71" x2="77" y2="77" />
        <line x1="77" y1="23" x2="71" y2="29" />
        <line x1="29" y1="71" x2="23" y2="77" />
      </g>
      <g fill="#fef08a">
        <circle cx="35" cy="24" r="2.1" />
        <circle cx="65" cy="24" r="2.1" />
        <circle cx="35" cy="76" r="2.1" />
        <circle cx="65" cy="76" r="2.1" />
      </g>
      <text
        x="50"
        y="57"
        textAnchor="middle"
        fill="#fef08a"
        fontSize="24"
        fontWeight="800"
        fontFamily="ui-sans-serif, system-ui, sans-serif"
        letterSpacing="-0.5"
      >
        {year}
      </text>
    </svg>
  );
}

export interface HolidayBrandLogoProps {
  size: number;
  alt?: string;
  className?: string;
  /** Optional override for tests or previews. Defaults to the seasonal window + preference. */
  holidayActive?: boolean;
  /** Optional override for the Dec 31 to Jan 2 New Year medallion. */
  newYearActive?: boolean;
}

/**
 * Circular AHD navbar medallion that occasionally spins 180 degrees during the
 * winter holiday window to show an evergreen wreath (or a gold New Year
 * medallion from Dec 31 through Jan 2) on the reverse side.
 */
export function HolidayBrandLogo({
  size,
  alt = "",
  className = "",
  holidayActive,
  newYearActive,
}: HolidayBrandLogoProps) {
  const seasonalActive = useHolidayEffectsActive();
  const isNewYearWindow = useNewYearHolidayWindow();
  const isHoliday = holidayActive ?? seasonalActive;
  const showNewYear = newYearActive ?? isNewYearWindow;
  const [flipped, setFlipped] = useState(false);

  useEffect(() => {
    if (!isHoliday) return;
    if (
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }

    let cycleTimer: number | undefined;
    let holdTimer: number | undefined;

    const triggerSpin = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      setFlipped(true);
      holdTimer = window.setTimeout(() => {
        setFlipped(false);
      }, WREATH_HOLD_MS);
    };

    const scheduleNext = (delayMs: number) => {
      cycleTimer = window.setTimeout(() => {
        triggerSpin();
        scheduleNext(FLIP_INTERVAL_MS);
      }, delayMs);
    };

    scheduleNext(FIRST_FLIP_DELAY_MS);

    return () => {
      if (cycleTimer !== undefined) window.clearTimeout(cycleTimer);
      if (holdTimer !== undefined) window.clearTimeout(holdTimer);
    };
  }, [isHoliday]);

  const frontImage = (
    <Image
      src={SHELL_LOGO_URL}
      priority
      unoptimized
      alt={alt}
      width={size}
      height={size}
      className="h-full w-full object-contain"
    />
  );

  if (!isHoliday) {
    return (
      <span
        style={{ width: size, height: size }}
        className={`flex shrink-0 items-center justify-center rounded-full bg-white p-0.5 ring-1 ring-white/10 ${className}`}
      >
        {frontImage}
      </span>
    );
  }

  return (
    <span
      style={{ width: size, height: size }}
      className={`ahd-coin-scene shrink-0 ${className}`}
      data-holiday-logo="true"
    >
      <span
        className={`ahd-coin-card ${flipped ? "is-flipped" : ""}`}
        data-flipped={flipped ? "true" : "false"}
      >
        <span className="ahd-coin-face rounded-full bg-white p-0.5 ring-1 ring-white/10">
          {frontImage}
        </span>
        <span
          className="ahd-coin-face ahd-coin-back rounded-full p-[1px] ring-1 ring-white/15"
          aria-hidden="true"
        >
          {showNewYear ? (
            <NewYearMedallionSvg year={newYearCelebrationYear()} />
          ) : (
            <HolidayWreathSvg />
          )}
        </span>
      </span>
    </span>
  );
}
