"use client";

import { useState } from "react";
import Link from "next/link";
import type { PolicyRecordResponse } from "@/lib/policy/types";
import { isLawRecord, type NationalAxes } from "@/lib/policy/nationalAxes";
import { PositionBadges } from "@/components/PositionBadges";
import { InfoTooltip } from "@/components/InfoTooltip";
import { usePartyCountryMoney } from "@/hooks/usePartyCountryMoney";
import {
  positionBucketHex,
  getEconomicPositionName,
  getSocialPositionName,
} from "@/lib/utils/politics";
import { TURNS_PER_YEAR } from "@/lib/constants/calendar";
import { getMetricDisplayLabel } from "@/lib/metrics/metricDisplayNames";
import { SUBSIDY_MARGIN_BONUS } from "@/lib/subsidies/rules/subsidyCost";
import {
  dominantAxis,
  formatEnactedStamp,
  getDomainLabel,
  romanNumeral,
  type RecordPayload,
} from "./policyView";

const EUROPEAN_COLOUR_COUNTRIES = new Set(["UK", "DE"]);

function leanWording(axis: "economic" | "social", value: number): string {
  const name = axis === "economic" ? getEconomicPositionName(value) : getSocialPositionName(value);
  return `leans ${name.toLowerCase()} ${value > 0 ? "+" : ""}${value.toFixed(1)}`;
}

/**
 * The statute book (Bold composite): one Title card per domain, serif law
 * names, mono provenance sublines from the enacted-law join, axis + fiscal
 * chips (the fiscal chip collapses where cost data isn't seeded), and the
 * pre-existing metric pills / tariff / subsidy treatments carried over.
 */
export function StatuteBook({
  countryId,
  domains,
  record,
  homeStateMetricBase,
  openDomain = null,
}: {
  countryId: string;
  domains: { domain: string; records: PolicyRecordResponse[]; axes: NationalAxes }[];
  /** undefined = provenance still loading; null = unavailable — rows fall back either way. */
  record: RecordPayload | null | undefined;
  /** Base URL for metric-pill deep links (viewer's home state), or null. */
  homeStateMetricBase: string | null;
  /** A title picked in the side rail: it opens when chosen. */
  openDomain?: string | null;
}) {
  // Open the first title by default; side-rail selections open their title
  // without render-phase state updates.
  const [toggles, setToggles] = useState<
    Record<string, { open: boolean; atOpenDomain: string | null }>
  >({});
  const formatPartyCountryMoney = usePartyCountryMoney();

  const isExpanded = (domain: string): boolean => {
    const entry = toggles[domain];
    if (openDomain === domain) {
      return entry && entry.atOpenDomain === openDomain ? entry.open : true;
    }
    if (entry) return entry.open;
    return domain === domains[0]?.domain;
  };

  const toggle = (domain: string) =>
    setToggles((previous) => {
      const entry = previous[domain];
      const currentlyOpen =
        openDomain === domain
          ? entry && entry.atOpenDomain === openDomain
            ? entry.open
            : true
          : entry
            ? entry.open
            : domain === domains[0]?.domain;
      return {
        ...previous,
        [domain]: { open: !currentlyOpen, atOpenDomain: openDomain },
      };
    });

  return (
    <div className="min-w-0 space-y-3.5">
      {domains.map(({ domain, records, axes }, index) => {
        const lean = dominantAxis(axes.economic, axes.social);
        const european = lean?.axis === "economic" && EUROPEAN_COLOUR_COUNTRIES.has(countryId);
        const isCollapsed = !isExpanded(domain);
        return (
          <section
            key={domain}
            id={`title-${domain}`}
            className="scroll-mt-24 overflow-hidden rounded-xl border border-card-border bg-card"
          >
            <button
              type="button"
              onClick={() => toggle(domain)}
              aria-expanded={!isCollapsed}
              className="flex w-full items-baseline justify-between gap-3 bg-card-muted px-5 py-3 text-left transition-colors hover:bg-card-elevated/40"
            >
              <span className="text-heading font-semibold">
                Title {romanNumeral(index)}: {getDomainLabel(domain)}
              </span>
              <span className="shrink-0 font-mono text-body-sm">
                <span className="text-muted">
                  {records.filter(isLawRecord).length}{" "}
                  {records.filter(isLawRecord).length === 1 ? "statute" : "statutes"}
                  {records.some((r) => !isLawRecord(r))
                    ? ` + ${records.filter((r) => !isLawRecord(r)).length} tariffs and subsidies`
                    : ""}
                </span>
                {lean ? (
                  <span
                    className="ml-2"
                    // Bucket ramp hex — the established chart-colour exception.
                    style={{ color: positionBucketHex(lean.value, lean.axis, european) }}
                  >
                    {leanWording(lean.axis, lean.value)}
                  </span>
                ) : (
                  <span className="ml-2 text-muted/50">no axis positions</span>
                )}
                <span className="ml-2 text-muted">{isCollapsed ? "▸" : "▾"}</span>
              </span>
            </button>
            {!isCollapsed &&
              records.map((row) => {
                // Optional on `provenance` too: a malformed or partial payload must degrade
                // to the "standing law" subline, not take the whole statute book down.
                const provenance = record?.provenance?.[row.legislationTypeId] ?? null;
                return (
                  <div
                    key={row.legislationTypeId}
                    className="grid grid-cols-1 gap-x-4 gap-y-2 border-t border-card-border/50 px-5 py-3.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-baseline"
                  >
                    <div className="min-w-0">
                      <div className="text-body-lg font-semibold text-foreground">
                        {row.name}
                        {row.policyOptionName && (
                          <span className="text-muted">: {row.policyOptionName}</span>
                        )}
                      </div>
                      <div className="mt-1 font-mono text-body-sm text-muted">
                        {provenance
                          ? `enacted ${formatEnactedStamp(provenance.enactedYear, provenance.enactedAt)} · by bill “${provenance.title}”`
                          : row.recordType === "tariff"
                            ? "active tariff"
                            : row.recordType === "subsidy"
                              ? "active subsidy"
                              : row.activeOrder
                                ? `by executive order · ${row.activeOrder.issuedByName}`
                                : "standing law"}
                        {row.detailText ? ` · ${row.detailText}` : ""}
                      </div>
                      {row.leverNote && (
                        <p className="mt-1 text-body-sm text-muted">{row.leverNote}</p>
                      )}
                      {row.metricEffects.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {row.metricEffects.map((effect) => {
                            const isPositive = effect.ratePerTurn > 0;
                            const perYear = effect.ratePerTurn * TURNS_PER_YEAR;
                            const pillClass = `inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-body-sm font-medium ${
                              isPositive
                                ? "border-success/20 bg-success/10 text-success"
                                : "border-error/20 bg-error/10 text-error"
                            }`;
                            const metricHref = homeStateMetricBase
                              ? `${homeStateMetricBase}/metrics/${effect.category}/${effect.metricId}`
                              : undefined;
                            const label = getMetricDisplayLabel(effect.metricId);
                            return (
                              <InfoTooltip
                                key={`${effect.category}-${effect.metricId}`}
                                trigger={
                                  metricHref ? (
                                    <Link
                                      href={metricHref}
                                      className={`${pillClass} hover:opacity-80`}
                                    >
                                      <span>{isPositive ? "↑" : "↓"}</span>
                                      <span>{label}</span>
                                    </Link>
                                  ) : (
                                    <span className={pillClass}>
                                      <span>{isPositive ? "↑" : "↓"}</span>
                                      <span>{label}</span>
                                    </span>
                                  )
                                }
                                width={200}
                              >
                                <p className="mb-1.5 font-semibold text-foreground">{label}</p>
                                <div className="space-y-1 text-muted">
                                  <div className="flex justify-between gap-4">
                                    <span>Per turn:</span>
                                    <span
                                      className={`font-medium tabular-nums ${isPositive ? "text-success" : "text-error"}`}
                                    >
                                      {isPositive ? "+" : ""}
                                      {effect.ratePerTurn.toFixed(3)}
                                    </span>
                                  </div>
                                  <div className="flex justify-between gap-4">
                                    <span>Per year:</span>
                                    <span
                                      className={`font-medium tabular-nums ${isPositive ? "text-success" : "text-error"}`}
                                    >
                                      {isPositive ? "+" : ""}
                                      {perYear.toFixed(2)}
                                    </span>
                                  </div>
                                  {metricHref && (
                                    <p className="pt-1 text-body-sm text-muted/60">
                                      Click to view in your home state
                                    </p>
                                  )}
                                </div>
                              </InfoTooltip>
                            );
                          })}
                        </div>
                      )}
                      {(row.weightedEffects?.length ?? 0) > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {row.weightedEffects!.map((effect) => {
                            const label = getMetricDisplayLabel(effect.metricId);
                            const pillClass = `inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-body-sm font-medium opacity-70 ${
                              effect.isPositive
                                ? "border-success/20 bg-success/10 text-success"
                                : "border-error/20 bg-error/10 text-error"
                            }`;
                            const metricHref = homeStateMetricBase
                              ? `${homeStateMetricBase}/metrics/${effect.metricCategoryId}/${effect.metricId}`
                              : undefined;
                            return metricHref ? (
                              <Link
                                key={`${effect.metricCategoryId}-${effect.metricId}`}
                                href={metricHref}
                                className={`${pillClass} hover:opacity-80`}
                                title="Indirect policy-decay effect"
                              >
                                <span>{effect.isPositive ? "↑" : "↓"}</span>
                                <span>~{label}</span>
                              </Link>
                            ) : (
                              <span
                                key={`${effect.metricCategoryId}-${effect.metricId}`}
                                className={pillClass}
                                title="Indirect policy-decay effect"
                              >
                                <span>{effect.isPositive ? "↑" : "↓"}</span>
                                <span>~{label}</span>
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:justify-end">
                      {row.recordType === "tariff" ? (
                        <span className="rounded-full border border-error/30 bg-error/10 px-2.5 py-0.5 text-body-sm font-semibold text-error">
                          {row.tariffRate}% active
                        </span>
                      ) : row.recordType === "subsidy" ? (
                        <span className="rounded-full border border-success/30 bg-success/10 px-2.5 py-0.5 text-body-sm font-semibold text-success">
                          +{SUBSIDY_MARGIN_BONUS}% margin active
                        </span>
                      ) : (
                        <>
                          <PositionBadges
                            economic={row.hasEconomic ? row.economic : undefined}
                            social={row.hasSocial ? row.social : undefined}
                          />
                          {provenance?.annualCost != null && provenance.annualCost > 0 && (
                            <span className="rounded border border-error/20 bg-error/10 px-1.5 py-0.5 font-mono text-body-sm font-semibold tabular-nums text-error">
                              -{formatPartyCountryMoney(provenance.annualCost, countryId)}/yr
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
          </section>
        );
      })}
    </div>
  );
}
