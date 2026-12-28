import type { ReactNode } from "react";
import type { CountryId } from "@/lib/constants/countries";
import { getNationalIdentity } from "@/lib/constants/nationalIdentity";
import { NationalSeal } from "./NationalSeal";
import { hexToRgba } from "./identityColor";

interface NationalMastheadProps {
  country: CountryId;
  /**
   * Optional stat strip rendered under the banner — pass `HeroStatsStrip`
   * children (public-instrument metrics), or omit for a bare masthead.
   */
  statStrip?: ReactNode;
  /** Extra badges/pills rendered in the banner badge row. */
  children?: ReactNode;
  /**
   * Distinct corporation name for a split-off division. Surfaced under the
   * national-identity title so a split-off (e.g. "… — Energy Division") is not
   * visually identical to the primary National Corporation. Omit for the primary.
   */
  divisionName?: string;
  /** World era preset so era-overridden national identities render correctly. */
  preset?: string;
  className?: string;
}

/**
 * The State Masthead: the National Corporation hero banner. Deliberately NOT a
 * market header: no share price, no market cap. Foregrounds the corp as an
 * instrument of the state (seal chop, registry line, ownership pills).
 *
 * The banner gradient and accent are the country's fixed brand identity; the
 * card frame and any stat strip inherit `ahd-design-system` tokens so the
 * masthead stays theme-native. Pass `statStrip` to attach a `HeroStatsStrip`.
 */
export function NationalMasthead({
  country,
  statStrip,
  children,
  divisionName,
  preset,
  className = "",
}: NationalMastheadProps) {
  const id = getNationalIdentity(country, preset);
  const bannerBg = `linear-gradient(135deg, ${id.palette[0]} 0%, ${id.palette[1]} 46%, ${id.palette[2]} 100%)`;

  return (
    <header
      className={`overflow-hidden rounded-2xl border border-card-border bg-card shadow-lg ${className}`}
    >
      {/* Banner */}
      <div
        className="relative overflow-hidden px-5 pt-5 pb-4 sm:px-7 sm:pt-6"
        style={{ background: bannerBg }}
      >
        <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center">
          <NationalSeal country={country} size={76} preset={preset} />

          <div className="min-w-0 flex-1">
            <div
              className="text-body-sm font-medium"
              style={{ color: hexToRgba(id.accentSoft, 0.8) }}
            >
              {id.registry}
            </div>
            <h1 className="mt-1 text-heading font-bold tracking-tight text-white sm:text-display">
              {id.name}
            </h1>
            <div
              className="mt-0.5 flex flex-wrap items-center gap-2 text-body-lg"
              style={{ color: hexToRgba(id.accentSoft, 0.92) }}
            >
              {id.native}
            </div>
            {divisionName && (
              <div className="mt-1.5 text-heading font-semibold text-white/95">{divisionName}</div>
            )}

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-body-sm font-semibold text-white"
                style={{
                  borderColor: hexToRgba(id.accent, 0.45),
                  background: hexToRgba(id.accent, 0.16),
                }}
              >
                National corporation
              </span>
              <span
                className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-body-sm font-medium"
                style={{
                  borderColor: hexToRgba(id.accent, 0.5),
                  background: hexToRgba(id.accent, 0.1),
                  color: id.accentSoft,
                }}
              >
                Wholly state-owned
              </span>
              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-white/15 bg-black px-2.5 py-0.5 text-body-sm font-medium text-white/80">
                HQ {id.hqCity}
              </span>
              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-white/10 bg-black px-2.5 py-0.5 text-body-sm font-medium text-white/60">
                Not listed · No tradable equity
              </span>
              {children}
            </div>
          </div>
        </div>
      </div>

      {statStrip && <div aria-hidden className="h-px bg-card-border" />}
      {statStrip}
    </header>
  );
}
