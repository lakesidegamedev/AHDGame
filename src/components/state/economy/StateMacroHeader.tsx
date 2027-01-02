import Link from "next/link";
import { Tooltip } from "@/components/ui/Tooltip";
import { type CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";
import { economyUrl } from "@/lib/urls";

interface StateMacroHeaderProps {
  countryId: CountryId | string;
  stateName: string;
  /** Pre-formatted gross state product (local currency, e.g. "$1.82T"). */
  gdpDisplay: string;
  /** This state's GDP-growth metric (%/yr), null when metrics are missing. */
  stateGdpGrowth: number | null;
  /** Population-weighted national GDP growth (%/yr), null when unavailable. */
  nationalGdpGrowth: number | null;
  /** Label of the largest sector by market size, null while loading. */
  topSectorLabel: string | null;
}

function signed(value: number, digits = 1): string {
  const fixed = value.toFixed(digits);
  return value > 0 ? `+${fixed}` : fixed;
}

/**
 * Compact macro context row above the sector board: gross state/province
 * product, growth chip, vs-national chip, top sector, and link to the
 * national Economic Outlook. Direction is never color-only: chips pair
 * polarity-aware success/error with up/down glyphs.
 */
export function StateMacroHeader({
  countryId,
  stateName,
  gdpDisplay,
  stateGdpGrowth,
  nationalGdpGrowth,
  topSectorLabel,
}: StateMacroHeaderProps) {
  const config = COUNTRY_CLIENT_CONFIGS[(countryId as string).toUpperCase() as CountryId];
  const regionLabel = config?.regionLabel ?? "State";
  const vsNational =
    stateGdpGrowth != null && nationalGdpGrowth != null
      ? Math.round((stateGdpGrowth - nationalGdpGrowth) * 100) / 100
      : null;

  return (
    <div className="flex flex-wrap items-center gap-x-7 gap-y-4 rounded-xl border border-card-border bg-card px-5 py-4 shadow-sm">
      <div className="min-w-[160px]">
        <div className="text-body-sm font-medium text-muted">
          {regionLabel} Economy · {stateName}
        </div>
        <div className="mt-0.5 font-mono text-heading font-semibold leading-tight tabular-nums text-foreground">
          {gdpDisplay}
        </div>
        <div className="text-body-sm text-muted">
          Gross {regionLabel.toLowerCase()} product · local currency
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {stateGdpGrowth != null && (
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-body-sm font-semibold tabular-nums ${
              stateGdpGrowth >= 0
                ? "border-success/30 bg-success/10 text-success"
                : "border-error/30 bg-error/10 text-error"
            }`}
          >
            {signed(stateGdpGrowth)}% {stateGdpGrowth >= 0 ? "▲" : "▼"}
            <span className="font-sans text-body-sm font-medium opacity-75">growth /yr</span>
          </span>
        )}
        {vsNational != null && (
          <span className="inline-flex items-center gap-1">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-body-sm font-semibold tabular-nums ${
                vsNational >= 0
                  ? "border-success/30 bg-success/10 text-success"
                  : "border-error/30 bg-error/10 text-error"
              }`}
            >
              {signed(vsNational)}pp {vsNational >= 0 ? "▲" : "▼"}
              <span className="font-sans text-body-sm font-medium opacity-75">vs national</span>
            </span>
            <Tooltip
              content={`Percentage points (pp): the direct difference between this ${regionLabel.toLowerCase()}'s annual GDP growth and the national average.`}
              label="About percentage-point comparison"
            />
          </span>
        )}
        {topSectorLabel && (
          <span className="inline-flex items-center gap-1.5 rounded-full border border-card-border bg-card-muted px-2.5 py-1 text-body-sm text-muted">
            Top sector <strong className="font-semibold text-foreground">{topSectorLabel}</strong>
          </span>
        )}
      </div>
      <Link
        href={economyUrl(countryId)}
        className="ml-auto whitespace-nowrap text-body-sm font-semibold text-primary hover:underline"
      >
        National economic outlook →
      </Link>
    </div>
  );
}
