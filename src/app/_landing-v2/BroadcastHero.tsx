"use client";

/**
 * Hero chrome for the broadcast lander (the 1991 world): the headline with its
 * year odometer, the tier key along the foot of the first viewport, and the
 * blue ground glow the globe sits in.
 *
 * Signal red is deliberately off the brand palette, the same way the 1953 CRT
 * green is: it belongs to the broadcast, not to the site. Nothing here uses a
 * backdrop blur over the globe.
 */
import { useEffect, useState } from "react";
import {
  BACKGROUND_MACRO_COLOR,
  TIER_COLORS,
  TIER_LABELS,
  TIER_ORDER,
  type CountryTier,
} from "@/components/landing/countryTiers";
import { GLOBE_BORDER_PALETTE } from "@/app/world/politicalMapColors";
import { RpWorldBrandMark } from "@/components/RpWorldBrandMark";

/** Sans, tight and heavy, with the era's year picked out in signal red. */
export function BroadcastHeadline({
  text,
  year,
  currentYear,
  rpWorldMark = false,
}: {
  text: string;
  /** The era's seed year, as written in `text`. */
  year: number;
  /** The world's year now. The headline rolls from `year` up to it. */
  currentYear?: number;
  /** Render the Option C crossed-out House + chalk-white marker WORLD mark. */
  rpWorldMark?: boolean;
}) {
  if (rpWorldMark) {
    return (
      <h1 className="ahd-bc-headline text-balance text-display font-semibold leading-[1.08] tracking-[-0.035em] text-white sm:text-display">
        <RpWorldBrandMark trailingPeriod />
      </h1>
    );
  }
  const written = String(year);
  const at = text.lastIndexOf(written);
  return (
    <h1 className="ahd-bc-headline text-balance text-display font-semibold leading-[1.04] tracking-[-0.035em] text-white sm:text-display">
      {at < 0 ? (
        text
      ) : (
        <>
          {text.slice(0, at)}
          <YearOdometer from={year} to={Math.max(year, currentYear ?? year)} />
          {text.slice(at + written.length)}
        </>
      )}
    </h1>
  );
}

/** How long the page shows the seed year before rolling to the world's year. */
const ODOMETER_HOLD_MS = 900;

/**
 * The year as an odometer: the page loads on the seed year (1991) and each
 * digit rolls to the year the world has reached, so a world in its fourth year
 * turns its last digit up three places to 1994. Screen readers get the settled
 * year once; the rolling digits are hidden from them. Reduced motion settles
 * straight away, and the CSS drops the roll.
 */
export function YearOdometer({ from, to }: { from: number; to: number }) {
  const [shown, setShown] = useState(from);

  useEffect(() => {
    if (to === from) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => setShown(to), reduce ? 0 : ODOMETER_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [from, to]);

  return (
    <span className="ahd-bc-odometer text-[var(--landing-accent)]">
      <span className="sr-only">{to}</span>
      <span aria-hidden="true" className="inline-flex">
        {String(shown)
          .split("")
          .map((digit, place, all) => (
            <span key={place} className="ahd-bc-odometer-digit">
              {/* The 0 to 9 strip is drawn by CSS, so the headline's text stays
                  the year alone for search engines and copy and paste. */}
              <span
                className="ahd-bc-odometer-strip"
                style={{
                  transform: `translateY(${-Number(digit) * 10}%)`,
                  // Lower places start first, the way an odometer carries.
                  transitionDelay: `${(all.length - 1 - place) * 70}ms`,
                }}
              />
            </span>
          ))}
      </span>
    </span>
  );
}

/**
 * The globe's four tiers as one row at the foot of the hero, in place of the
 * globe's own corner key.
 * It fades with the hero copy while the idle showcase is running.
 */
export function BroadcastTierKey({
  hidden,
  backgroundIsSimulated,
  counts,
  politicalStyle = false,
}: {
  hidden: boolean;
  /** Background Nations are the macro-simulated ones, drawn in their own colour. */
  backgroundIsSimulated: boolean;
  /** Countries per tier. When given, only these tiers are listed, each with its count. */
  counts?: Partial<Record<CountryTier, number>>;
  /** When true, show the Paradox-style political map border legend. */
  politicalStyle?: boolean;
}) {
  if (politicalStyle) {
    const items = [
      {
        label: "Player country",
        bg: "transparent",
        border: GLOBE_BORDER_PALETTE.playerPeace,
        dashed: false,
      },
      {
        label: "Player at war",
        bg: "transparent",
        border: GLOBE_BORDER_PALETTE.playerWar,
        dashed: true,
      },
      {
        label: "Non-player at war",
        bg: "transparent",
        border: GLOBE_BORDER_PALETTE.aiWar,
        dashed: true,
      },
      {
        label: "All nations colored",
        bg: "#6698db",
        border: GLOBE_BORDER_PALETTE.normal,
        dashed: false,
      },
    ];
    return (
      <ul
        aria-hidden="true"
        className={`mb-2.5 hidden flex-wrap justify-end gap-x-5 gap-y-1.5 transition-opacity duration-500 sm:flex ${
          hidden ? "opacity-0" : "opacity-90"
        }`}
      >
        {items.map((item) => (
          <li key={item.label} className="inline-flex items-center gap-2">
            <span
              className={`h-2.5 w-3.5 shrink-0 rounded-[2px] border-2 ${item.dashed ? "border-dashed" : ""}`}
              style={{ background: item.bg, borderColor: item.border }}
            />
            <span className="font-mono text-body-sm uppercase tracking-[0.12em] text-white/75">
              {item.label}
            </span>
          </li>
        ))}
      </ul>
    );
  }
  const tiers = counts ? TIER_ORDER.filter((tier) => counts[tier]) : TIER_ORDER;
  return (
    <ul
      aria-hidden="true"
      className={`mb-2.5 hidden flex-wrap justify-end gap-x-5 gap-y-1.5 transition-opacity duration-500 sm:flex ${
        hidden ? "opacity-0" : "opacity-90"
      }`}
    >
      {tiers.map((tier) => (
        <li key={tier} className="inline-flex items-center gap-2">
          <span
            className="h-2 w-2 shrink-0 rounded-[2px]"
            style={{
              background:
                tier === "background" && backgroundIsSimulated
                  ? BACKGROUND_MACRO_COLOR
                  : TIER_COLORS[tier],
            }}
          />
          <span className="font-mono text-body-sm uppercase tracking-[0.12em] text-white/70">
            {TIER_LABELS[tier]}
          </span>
          {counts?.[tier] !== undefined && (
            <span className="font-mono text-body-sm tabular-nums text-white">{counts[tier]}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Ground glow under the globe, in place of the CRT phosphor field: blue, or cyan for the nightside look. */
export function BroadcastBackdrop({ nightside = false }: { nightside?: boolean }) {
  const rgb = nightside ? "34, 170, 220" : "37, 99, 235";
  return (
    <div
      className="pointer-events-none absolute inset-0"
      style={{
        background: `radial-gradient(circle at 60% 48%, rgba(${rgb}, ${nightside ? 0.14 : 0.18}), rgba(${rgb}, 0.05) 34%, transparent 56%)`,
      }}
    />
  );
}
