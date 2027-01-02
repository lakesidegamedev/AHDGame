import Link from "next/link";
import type { ReactNode } from "react";
import { DenseSection } from "@/components/ui";
import { type CountryId } from "@/lib/constants/countriesCore";
import { COUNTRY_CLIENT_CONFIGS } from "@/lib/constants/countryClientConfig";
import { budgetUrl, metricsUrl, policyUrl } from "@/lib/urls";
import { POLITICAL_METRIC_COUNTRY_IDS } from "@/lib/politicalMetrics/types";

interface RealEconomyData {
  wageGrowth: number | null;
  tradeGrowth: number | null;
  tradeCurrencyPushPct?: number | null;
  householdPriceIndex: number;
  unemployment: { value: number | null; trend: number | null };
  medianIncome: { value: number | null; trend: number | null };
  realMedianIncome: number | null;
  /** Total national population (sum of region populations). */
  population: number | null;
}

interface RealEconomyPanelProps {
  countryId: CountryId | string;
  realEconomy: RealEconomyData;
  /** GDP per capita, base local-currency units (pulse figure). */
  gdpPerCapita: number | null;
  /** Formats a local-currency income value. */
  formatIncome: (value: number) => string;
}

function signed(value: number, digits = 1): string {
  const fixed = value.toFixed(digits);
  return value > 0 ? `+${fixed}` : fixed;
}

/**
 * Delta chip: glyph follows direction, color follows good/bad per the
 * metric's polarity so direction is never color-only.
 */
function DeltaChip({
  delta,
  unit,
  higherIsBetter,
}: {
  delta: number;
  unit: string;
  higherIsBetter: boolean;
}) {
  const good = higherIsBetter ? delta >= 0 : delta <= 0;
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-body-sm font-semibold tabular-nums ${
        good
          ? "border-success/30 bg-success/10 text-success"
          : "border-error/30 bg-error/10 text-error"
      }`}
    >
      {signed(delta)}
      {unit} {delta >= 0 ? "▲" : "▼"}
    </span>
  );
}

function Row({
  label,
  note,
  link,
  value,
  chip,
}: {
  label: string;
  note: string;
  link?: ReactNode;
  value: string;
  chip?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 border-t border-card-border/60 py-2.5 first:border-t-0">
      <div className="min-w-0 flex-1">
        <div className="text-body-sm font-semibold text-foreground">{label}</div>
        <div className="mt-0.5 text-body-sm text-muted">
          {note}
          {link ? <> · {link}</> : null}
        </div>
      </div>
      <span className="font-mono text-body font-semibold tabular-nums text-foreground">
        {value}
      </span>
      {chip}
    </div>
  );
}

/**
 * Real-economy detail rows: wage growth, trade growth, and population-weighted
 * unemployment and median income, each one hop from its source screen.
 */
export function RealEconomyPanel({
  countryId,
  realEconomy,
  gdpPerCapita,
  formatIncome,
}: RealEconomyPanelProps) {
  const upper = (countryId as string).toUpperCase();
  const config = COUNTRY_CLIENT_CONFIGS[upper as CountryId];
  const regionWord = (config?.regionLabel ?? "State").toLowerCase();
  const regionRankings = `${config?.regionLabel ?? "State"} rankings`;

  const linkClass = "font-semibold text-primary hover:underline";
  // Playable countries redirect /metrics to the registry, so drop the legacy ranking link.
  const hasLegacyMetricsPage = !(POLITICAL_METRIC_COUNTRY_IDS as readonly string[]).includes(upper);
  const rankingsLink = hasLegacyMetricsPage ? (
    <Link
      href={metricsUrl(countryId)}
      className={linkClass}
      title={`Compare ${regionWord} rankings on the National Metrics page`}
    >
      {regionRankings} →
    </Link>
  ) : undefined;

  return (
    <div className="rounded-xl border border-card-border bg-card px-5 py-4 shadow-sm">
      <DenseSection title="Real economy" meta={`National and ${regionWord} indicators`}>
        <div className="mt-1">
          <Row
            label="Wage growth"
            note="Annual national rate"
            link={
              <Link
                href={budgetUrl(countryId)}
                className={linkClass}
                title="Wage growth feeds income-tax revenue. See the full fiscal breakdown on the Budget page."
              >
                National Budget →
              </Link>
            }
            value={realEconomy.wageGrowth != null ? `${signed(realEconomy.wageGrowth)}%` : "-"}
            chip={
              realEconomy.wageGrowth != null && (
                <DeltaChip delta={realEconomy.wageGrowth} unit="%" higherIsBetter />
              )
            }
          />
          <Row
            label="Trade growth"
            note="Annual imports and exports"
            link={
              <Link
                href={policyUrl(countryId)}
                className={linkClass}
                title="Trade growth reflects tariff and trade-agreement policy. See National Policy."
              >
                Tariffs &amp; trade →
              </Link>
            }
            value={realEconomy.tradeGrowth != null ? `${signed(realEconomy.tradeGrowth)}%` : "-"}
            chip={
              realEconomy.tradeGrowth != null && (
                <DeltaChip delta={realEconomy.tradeGrowth} unit="%" higherIsBetter />
              )
            }
          />
          {realEconomy.tradeCurrencyPushPct != null && (
            <Row
              label="Trade effect on currency"
              note="Selling more abroad than you buy strengthens the currency, buying more weakens it"
              link={
                <Link href={policyUrl(countryId)} className={linkClass}>
                  Tariffs &amp; trade →
                </Link>
              }
              value={`${signed(realEconomy.tradeCurrencyPushPct)}%`}
            />
          )}
          <Row
            label="Unemployment"
            note="National unemployment rate"
            link={rankingsLink}
            value={
              realEconomy.unemployment.value != null
                ? `${realEconomy.unemployment.value.toFixed(1)}%`
                : "-"
            }
            chip={
              realEconomy.unemployment.trend != null && (
                <DeltaChip
                  delta={realEconomy.unemployment.trend}
                  unit="pp"
                  higherIsBetter={false}
                />
              )
            }
          />
          <Row
            label="Median income"
            note="Typical annual household income"
            link={rankingsLink}
            value={
              realEconomy.medianIncome.value != null
                ? formatIncome(realEconomy.medianIncome.value)
                : "-"
            }
            chip={
              realEconomy.medianIncome.trend != null && (
                <DeltaChip delta={realEconomy.medianIncome.trend} unit="%" higherIsBetter />
              )
            }
          />
          <Row
            label="Real median income"
            note="Inflation-adjusted purchasing power"
            value={
              realEconomy.realMedianIncome != null
                ? formatIncome(realEconomy.realMedianIncome)
                : "-"
            }
          />
          <Row
            label="Household prices"
            note="Consumer price level, 100 at start"
            value={`${(realEconomy.householdPriceIndex * 100).toFixed(1)}`}
          />
          <Row
            label="GDP per capita"
            note="Economic output per person"
            value={gdpPerCapita != null ? formatIncome(gdpPerCapita) : "-"}
          />
          <Row
            label="Population"
            note={`Total residents across all ${regionWord}s`}
            value={
              realEconomy.population != null ? `${(realEconomy.population / 1e6).toFixed(1)}M` : "-"
            }
          />
        </div>
      </DenseSection>
    </div>
  );
}

export default RealEconomyPanel;
