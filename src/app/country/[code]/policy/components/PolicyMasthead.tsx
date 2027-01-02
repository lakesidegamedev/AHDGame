"use client";

import Link from "next/link";
import { InstitutionMasthead, MastheadChip } from "@/components/national/InstitutionMasthead";
import { getPolicyIdentity } from "@/lib/constants/institutionIdentity";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { NationalAxes } from "@/lib/policy/nationalAxes";
import { PositionLabel } from "@/components/PositionLabel";
import { formatLeanValue } from "@/lib/utils/demographics";
import { hexToRgba } from "@/components/national/identityColor";
import { countryUrl } from "@/lib/urls";
import { PILL_SELECTED, PILL_SHAPE } from "@/components/ui/selectedState";

export type PolicyView = "code" | "record";

/**
 * §/法 identity masthead (Bold composite): statute/title counts, last-enacted
 * stamp, the P0 axes in the right slot, and the Code | Record segmented
 * toggle (URL-persisted by the page).
 */
export function PolicyMasthead({
  countryId,
  statuteCount,
  tariffSubsidyCount = 0,
  titleCount,
  lastEnactedStamp,
  axes,
  socialAxisPosition,
  view,
  onViewChange,
  scopeLabel,
  preset,
}: {
  countryId: CountryId;
  preset?: string;
  statuteCount: number;
  /** Tariff and subsidy records sit in the titles but are not statutes. */
  tariffSubsidyCount?: number;
  titleCount: number;
  lastEnactedStamp: string | null;
  axes: NationalAxes | null;
  // P6b drift-based country social position (−5 lib … +5 auth). Takes the Social
  // slot when present; falls back to the enacted-law average otherwise.
  socialAxisPosition?: number | null;
  view: PolicyView;
  onViewChange: (view: PolicyView) => void;
  /**
   * Region name at state scope. The national identity carries the country's
   * own registry line and title, which would read as a lie above a state law
   * book, so both are re-pointed at the region while the brand colours stay.
   */
  scopeLabel?: string;
}) {
  const nationalIdentity = getPolicyIdentity(countryId, preset);
  const identity = scopeLabel
    ? {
        ...nationalIdentity,
        registry: `Code of State Law · ${scopeLabel}`,
        title: `${scopeLabel} Policy`,
        titleEn: undefined,
      }
    : nationalIdentity;
  const socialValue = socialAxisPosition ?? axes?.social ?? null;
  const socialIsCountryPosition = socialAxisPosition != null;
  return (
    <InstitutionMasthead
      countryId={countryId}
      identity={identity}
      chips={
        <>
          <MastheadChip>
            {statuteCount} {statuteCount === 1 ? "statute" : "statutes"}
            {tariffSubsidyCount > 0
              ? ` + ${tariffSubsidyCount} ${tariffSubsidyCount === 1 ? "tariff or subsidy" : "tariffs and subsidies"}`
              : ""}{" "}
            · {titleCount} {titleCount === 1 ? "title" : "titles"}
          </MastheadChip>
          {lastEnactedStamp && (
            <MastheadChip tone="mono">last enacted {lastEnactedStamp}</MastheadChip>
          )}
          <MastheadChip>
            average shown on{" "}
            <Link
              href={countryUrl(countryId)}
              aria-label="View average policy positions on the country page"
              className="underline-offset-2 hover:underline"
            >
              country page ↗
            </Link>
          </MastheadChip>
        </>
      }
      rightSlot={
        <div className="flex flex-col items-end gap-2.5">
          <div className="flex gap-5 text-right">
            <div>
              <div
                className="text-body-sm font-semibold"
                style={{ color: hexToRgba(identity.accentSoft, 0.6) }}
              >
                Economic
                <span className="ml-1 font-normal opacity-80">(average of enacted laws)</span>
              </div>
              <div className="text-body font-bold">
                {axes?.economic != null ? (
                  <>
                    <PositionLabel value={axes.economic} axis="economic" countryId={countryId} />{" "}
                    <span className="font-mono text-body-sm font-medium text-white/50">
                      {formatLeanValue(axes.economic)}
                    </span>
                  </>
                ) : (
                  <span className="text-white/40">n/a</span>
                )}
              </div>
            </div>
            <div>
              <div
                className="text-body-sm font-semibold"
                style={{ color: hexToRgba(identity.accentSoft, 0.6) }}
              >
                Social
                <span className="ml-1 font-normal opacity-80">
                  {socialIsCountryPosition ? "(country baseline)" : "(average of enacted laws)"}
                </span>
              </div>
              <div className="text-body font-bold">
                {socialValue != null ? (
                  <>
                    <PositionLabel value={socialValue} axis="social" countryId={countryId} />{" "}
                    <span className="font-mono text-body-sm font-medium text-white/50">
                      {formatLeanValue(socialValue)}
                    </span>
                  </>
                ) : (
                  <span className="text-white/40">n/a</span>
                )}
              </div>
            </div>
          </div>
          <span className="inline-flex gap-1 rounded-full border border-white/20 p-0.5">
            {(["code", "record"] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => onViewChange(option)}
                aria-pressed={view === option}
                className={`px-3 py-1 text-body-sm capitalize ${PILL_SHAPE} ${
                  view === option ? PILL_SELECTED : "text-white/55 hover:text-white"
                }`}
              >
                {option}
              </button>
            ))}
          </span>
        </div>
      }
    />
  );
}
