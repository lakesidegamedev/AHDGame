"use client";

import { useState } from "react";
import Link from "next/link";
import { CorporationLogo } from "@/components/corporation/CorporationLogo";
import { CountryFlag } from "@/components/CountryFlag";
import type { CountryId } from "@/lib/constants/countriesCore";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";
import { formatUnits } from "../lib/helpers";
import { PER_TURN } from "@/lib/commodities/perTurnUnits";
import { buildRankedConsumers, buildRankedProducers } from "../lib/marketRows";
import type { FundedCountryMarket } from "@/lib/market/producerMarket/fundedCountryViewRules";
import { formatCurrencyFull } from "@/lib/utils/formatters";
import type { MarketingBudget, CorpVolume, SyntheticDemandSource } from "../types";
import { EXTRACTABLE_RESOURCES } from "@/lib/constants/commoditiesCore";

const PAGE_SIZE = 10;

type ConsumerFilter = "all" | "households" | "company";

interface TopProducersConsumersProps {
  topProducers: CorpVolume[];
  topConsumers: CorpVolume[];
  marketingBudgets?: MarketingBudget[];
  syntheticDemandSources: SyntheticDemandSource[];
  unit: string;
  commodity: string;
  consumerNote?: string;
  /** Recorded demand for this market, so estimated buyers can reconcile to it. */
  marketDemand?: number;
  marketLabel?: string;
  /** The funded market in scope; with its split the lists add up to its totals. */
  market?: FundedCountryMarket | null;
  /** Per-country funded books so global views list households and governments by country. */
  fundedCountryBooks?: Record<string, FundedCountryMarket>;
  activeCountry?: CountryId | null;
  /** True when company rows are what each company offered and ordered on the market. */
  settled?: boolean;
}

function shareText(units: number, total: number): string | null {
  if (!(total > 0)) return null;
  const pct = Math.round((Math.max(0, units) / total) * 100);
  return pct > 0 ? `${pct}%` : "<1%";
}

function Pagination({
  page,
  total,
  onPrev,
  onNext,
}: {
  page: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
}) {
  const totalPages = Math.ceil(total / PAGE_SIZE);
  if (totalPages <= 1) return null;
  const start = (page - 1) * PAGE_SIZE + 1;
  const end = Math.min(page * PAGE_SIZE, total);
  return (
    <div className="mt-3 flex items-center justify-between border-t border-card-border pt-3">
      <span className="text-body-sm tabular-nums text-muted">
        {start}-{end} of {total}
      </span>
      <div className="flex gap-1">
        <button
          type="button"
          onClick={onPrev}
          disabled={page === 1}
          className="rounded-md border border-card-border px-2 py-1 text-body-sm text-muted transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
        >
          Prev
        </button>
        <button
          type="button"
          onClick={onNext}
          disabled={page === totalPages}
          className="rounded-md border border-card-border px-2 py-1 text-body-sm text-muted transition-colors hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
        >
          Next
        </button>
      </div>
    </div>
  );
}

function MarketingBudgets({
  rows,
  marketLabel,
}: {
  rows: MarketingBudget[];
  marketLabel?: string;
}) {
  const [page, setPage] = useState(1);
  const currentPage = Math.min(page, Math.max(1, Math.ceil(rows.length / PAGE_SIZE)));
  return (
    <div className="rounded-xl border border-card-border bg-card p-6 sm:col-span-2">
      <h2 className="mb-1 text-heading font-bold text-foreground">Marketing budgets by company</h2>
      <p className="mb-3 text-body-sm text-muted">
        Configured daily budgets in ₳ (not settled spend)
        {marketLabel ? ` · ${marketLabel}` : ""}.
      </p>
      {rows.length === 0 && (
        <p className="text-body text-muted">
          No companies with positive marketing budgets in this market.
        </p>
      )}
      <div className="space-y-2">
        {rows.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE).map((c, i) => (
          <Link
            key={c.corpId}
            href={`/corporation/${c.sequentialId ?? c.corpId}`}
            className="-mx-2 flex items-center justify-between rounded-lg px-2 py-1 text-body transition-colors hover:bg-card-elevated/50"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span className="w-4 shrink-0 text-right font-mono text-body-sm tabular-nums text-muted">
                {(currentPage - 1) * PAGE_SIZE + i + 1}
              </span>
              <CorporationLogo
                logoUrl={c.logoUrl}
                name={c.name}
                size="h-5 w-5"
                className="rounded border border-card-border bg-card-elevated"
              />
              <span className="truncate font-medium text-foreground">{c.name}</span>
              {c.typeLabel && (
                <span className="shrink-0 text-body-sm text-muted">{c.typeLabel}</span>
              )}
            </div>
            <span className="ml-2 shrink-0 font-medium tabular-nums text-foreground">
              {formatCurrencyFull(c.dailyBudgetAnchor, "₳")} per day (24 turns)
            </span>
          </Link>
        ))}
      </div>
      <Pagination
        page={currentPage}
        total={rows.length}
        onPrev={() => setPage(Math.max(1, currentPage - 1))}
        onNext={() => setPage(currentPage + 1)}
      />
    </div>
  );
}

export default function TopProducersConsumers({
  topProducers,
  topConsumers,
  marketingBudgets,
  syntheticDemandSources,
  unit,
  commodity,
  consumerNote,
  marketDemand,
  marketLabel,
  market,
  fundedCountryBooks,
  activeCountry,
  settled = false,
}: TopProducersConsumersProps) {
  const resolveCountryName = useCountryDisplayName();
  const [producerPage, setProducerPage] = useState(1);
  const [consumerPage, setConsumerPage] = useState(1);
  const [consumerFilter, setConsumerFilter] = useState<ConsumerFilter>("all");

  const showMarketingBudgets = commodity === "advertising" && marketingBudgets !== undefined;
  const extractionBasis = (EXTRACTABLE_RESOURCES as readonly string[]).includes(commodity);

  const rankedProducers = buildRankedProducers({
    producers: topProducers,
    market,
    settled,
  });
  const rankedConsumers = buildRankedConsumers({
    consumers: topConsumers,
    market,
    countryBooks: fundedCountryBooks,
    activeCountry,
    countryName: (code) => resolveCountryName(code as CountryId),
    syntheticDemandSources,
    marketDemand,
    settled,
  });

  if (
    !showMarketingBudgets &&
    rankedProducers.rows.length === 0 &&
    rankedConsumers.rows.length === 0
  ) {
    return null;
  }

  const hasHouseholds = rankedConsumers.rows.some((r) => r.kind === "households");
  const activeFilter: ConsumerFilter = hasHouseholds ? consumerFilter : "all";
  const visibleConsumerPool = rankedConsumers.rows.filter((r) => {
    if (activeFilter === "all") return true;
    return r.kind === activeFilter;
  });

  const producerTotalPages = Math.max(1, Math.ceil(rankedProducers.rows.length / PAGE_SIZE));
  const safeProducerPage = Math.min(producerPage, producerTotalPages);
  const pagedProducers = rankedProducers.rows.slice(
    (safeProducerPage - 1) * PAGE_SIZE,
    safeProducerPage * PAGE_SIZE
  );

  const consumerTotalPages = Math.max(1, Math.ceil(visibleConsumerPool.length / PAGE_SIZE));
  const safeConsumerPage = Math.min(consumerPage, consumerTotalPages);
  const pagedConsumers = visibleConsumerPool.slice(
    (safeConsumerPage - 1) * PAGE_SIZE,
    safeConsumerPage * PAGE_SIZE
  );

  const producerSubtitle = settled
    ? `Settled offers, ${PER_TURN}`
    : extractionBasis
      ? "Production capacity · share of listed companies"
      : "Estimated output · share of listed companies";
  const consumerSubtitle = settled
    ? `Ranked by volume, ${PER_TURN}`
    : commodity === "advertising"
      ? "Plant inputs only (excludes marketing)"
      : "Estimated demand · share of listed";

  return (
    <div className="mb-6 grid gap-6 sm:grid-cols-2">
      {rankedProducers.rows.length > 0 && (
        <div className="flex flex-col rounded-xl border border-card-border bg-card p-6">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="text-heading font-bold text-foreground">Top producers</h2>
              <p className="text-body-sm text-muted">{producerSubtitle}</p>
            </div>
            {settled && rankedProducers.total > 0 && (
              <span className="rounded-full bg-card-elevated px-2.5 py-0.5 text-body-sm font-medium tabular-nums text-muted">
                {formatUnits(rankedProducers.total, unit)}
              </span>
            )}
          </div>
          <div className="space-y-1.5">
            {pagedProducers.map((row, i) => {
              const rank = (safeProducerPage - 1) * PAGE_SIZE + i + 1;
              const share = shareText(row.units, rankedProducers.total);
              if (row.kind === "company") {
                return (
                  <Link
                    key={row.key}
                    href={`/corporation/${row.sequentialId ?? row.corpId}`}
                    className="-mx-2 flex items-center justify-between rounded-lg px-2 py-1 text-body transition-colors hover:bg-card-elevated/50"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="w-4 shrink-0 text-right font-mono text-body-sm tabular-nums text-muted">
                        {rank}
                      </span>
                      <CorporationLogo
                        logoUrl={row.logoUrl}
                        name={row.name}
                        size="h-5 w-5"
                        className="rounded border border-card-border bg-card-elevated"
                      />
                      <span className="truncate font-medium text-foreground">{row.name}</span>
                      {row.typeLabel && (
                        <span className="shrink-0 text-body-sm text-muted">{row.typeLabel}</span>
                      )}
                    </div>
                    <span className="ml-2 shrink-0 font-medium tabular-nums text-success">
                      {formatUnits(row.units, unit)}
                      {share && <span className="ml-1.5 text-body-sm text-muted">{share}</span>}
                    </span>
                  </Link>
                );
              }
              return (
                <div
                  key={row.key}
                  className="-mx-2 flex items-center justify-between rounded-lg px-2 py-1 text-body"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="w-4 shrink-0 text-right font-mono text-body-sm tabular-nums text-muted">
                      {rank}
                    </span>
                    <span className="truncate font-medium text-muted">{row.label}</span>
                    <span className="shrink-0 rounded bg-card-elevated px-1.5 py-0.5 text-body-sm text-muted">
                      {row.badge}
                    </span>
                  </div>
                  <span className="ml-2 shrink-0 font-medium tabular-nums text-success">
                    {formatUnits(row.units, unit)}
                    {share && <span className="ml-1.5 text-body-sm text-muted">{share}</span>}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="mt-auto">
            <Pagination
              page={safeProducerPage}
              total={rankedProducers.rows.length}
              onPrev={() => setProducerPage((p) => Math.max(1, p - 1))}
              onNext={() => setProducerPage((p) => Math.min(producerTotalPages, p + 1))}
            />
          </div>
        </div>
      )}

      {rankedConsumers.rows.length > 0 && (
        <div className="flex flex-col rounded-xl border border-card-border bg-card p-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-heading font-bold text-foreground">Top consumers</h2>
              <p className="text-body-sm text-muted" title={consumerNote}>
                {consumerSubtitle}
              </p>
            </div>
            {hasHouseholds ? (
              <div
                className="inline-flex rounded-lg border border-card-border bg-card-elevated p-0.5"
                role="group"
                aria-label="Filter consumers"
              >
                {(
                  [
                    ["all", "All"],
                    ["households", "Households"],
                    ["company", "Companies"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => {
                      setConsumerFilter(value);
                      setConsumerPage(1);
                    }}
                    className={`rounded-md px-2 py-0.5 text-body-sm font-medium transition-colors ${
                      activeFilter === value
                        ? "bg-primary text-primary-foreground"
                        : "text-muted hover:text-foreground"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            ) : (
              settled &&
              rankedConsumers.total > 0 && (
                <span className="rounded-full bg-card-elevated px-2.5 py-0.5 text-body-sm font-medium tabular-nums text-muted">
                  {formatUnits(rankedConsumers.total, unit)}
                </span>
              )
            )}
          </div>
          <div className="space-y-1.5">
            {pagedConsumers.map((row, i) => {
              const rank = (safeConsumerPage - 1) * PAGE_SIZE + i + 1;
              const share = shareText(row.units, rankedConsumers.total);
              if (row.kind === "company") {
                return (
                  <Link
                    key={row.key}
                    href={`/corporation/${row.sequentialId ?? row.corpId}`}
                    className="-mx-2 flex items-center justify-between rounded-lg px-2 py-1 text-body transition-colors hover:bg-card-elevated/50"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="w-4 shrink-0 text-right font-mono text-body-sm tabular-nums text-muted">
                        {rank}
                      </span>
                      <CorporationLogo
                        logoUrl={row.logoUrl}
                        name={row.name}
                        size="h-5 w-5"
                        className="rounded border border-card-border bg-card-elevated"
                      />
                      <span className="truncate font-medium text-foreground">{row.name}</span>
                      {row.typeLabel && (
                        <span className="shrink-0 text-body-sm text-muted">{row.typeLabel}</span>
                      )}
                    </div>
                    <span className="ml-2 shrink-0 font-medium tabular-nums text-error">
                      {formatUnits(row.units, unit)}
                      {share && <span className="ml-1.5 text-body-sm text-muted">{share}</span>}
                    </span>
                  </Link>
                );
              }
              if (row.kind === "households") {
                return (
                  <div
                    key={row.key}
                    className="-mx-2 flex items-center justify-between rounded-lg px-2 py-1 text-body"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="w-4 shrink-0 text-right font-mono text-body-sm tabular-nums text-muted">
                        {rank}
                      </span>
                      {row.countryId && (
                        <CountryFlag country={row.countryId as CountryId} size="sm" />
                      )}
                      <span className="truncate font-medium text-foreground">{row.label}</span>
                      <span className="shrink-0 rounded bg-info/15 px-1.5 py-0.5 text-body-sm text-info">
                        Households
                      </span>
                    </div>
                    <span className="ml-2 shrink-0 font-medium tabular-nums text-info">
                      {formatUnits(row.units, unit)}
                      {share && <span className="ml-1.5 text-body-sm text-muted">{share}</span>}
                    </span>
                  </div>
                );
              }
              return (
                <div
                  key={row.key}
                  className="-mx-2 flex items-center justify-between rounded-lg px-2 py-1 text-body"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="w-4 shrink-0 text-right font-mono text-body-sm tabular-nums text-muted">
                      {rank}
                    </span>
                    {row.countryId && (
                      <CountryFlag country={row.countryId as CountryId} size="sm" />
                    )}
                    <span className="truncate font-medium text-muted">{row.label}</span>
                    <span className="shrink-0 rounded bg-card-elevated px-1.5 py-0.5 text-body-sm text-muted">
                      {row.badge}
                    </span>
                  </div>
                  <span className="ml-2 shrink-0 font-medium tabular-nums text-error">
                    {formatUnits(row.units, unit)}
                    {share && <span className="ml-1.5 text-body-sm text-muted">{share}</span>}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="mt-auto">
            <Pagination
              page={safeConsumerPage}
              total={visibleConsumerPool.length}
              onPrev={() => setConsumerPage((p) => Math.max(1, p - 1))}
              onNext={() => setConsumerPage((p) => Math.min(consumerTotalPages, p + 1))}
            />
          </div>
        </div>
      )}

      {showMarketingBudgets && (
        <MarketingBudgets key={marketLabel} rows={marketingBudgets} marketLabel={marketLabel} />
      )}
    </div>
  );
}
