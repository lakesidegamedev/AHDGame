"use client";

/**
 * Operating strategies for one sector type.
 *
 * The strategy a site runs is the biggest lever a CEO has on its consumption
 * and production. This panel shows every strategy the type offers on a tab
 * strip, marks the ones nothing is running, and for the selected one shows the
 * commodity chain, the sites on it, and steering controls.
 *
 * Strategy list, descriptions and commodity rates come from
 * `SECTOR_STRATEGIES`, the same constant the row dropdown and turn processor
 * read. Counts and site chips come from the sectors themselves.
 */

import { useWorldFlags } from "@/hooks/useWorldFlags";
import { useMemo, useState } from "react";
import Link from "next/link";

import {
  OPERATING_SECTOR_TYPE_LABELS,
  type OperatingSectorType,
} from "@/lib/constants/corporationsClient";
import { COMMODITY_LABELS, type CommodityType } from "@/lib/constants/commoditiesCore";
import {
  getSectorStrategies,
  getStrategy,
  type SectorStrategy,
} from "@/lib/constants/sectorStrategies";
import { formatUnitsPer100, strategyUnitMix } from "@/lib/corporations/rules/strategyUnitMix";
import { facilityPlural, facilitySingular } from "@/lib/constants/facilityVocabulary";
import type { SectorDetail } from "./CorporationPageTypes";
import { StateFlag } from "./SectorRowComponents";
import { resolveSectorStrategy, typeFacilityCount } from "./sectorTypeMetrics";
import { pillClass } from "@/components/ui/selectedState";

interface SectorStrategyPanelProps {
  sectorType: OperatingSectorType;
  /** Every sector of this type the corporation owns. */
  sectors: SectorDetail[];
  isCeo: boolean;
  corpId: string;
  mediaOperatingModelsEnabled: boolean;
}

/** One side of the chain, in units per 100 units of output. */
function CommodityChain({
  title,
  rates,
  columnLabel,
}: {
  title: string;
  rates: Partial<Record<CommodityType, number>> | null;
  columnLabel: string;
}) {
  const rows = Object.entries(rates ?? {})
    .filter(([, rate]) => !!rate)
    .sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse">
        <thead>
          <tr>
            <th
              scope="col"
              className="border-b border-card-border py-1 text-left text-body-sm font-medium text-muted"
            >
              {title}
            </th>
            <th
              scope="col"
              className="border-b border-card-border py-1 text-right text-body-sm font-medium text-muted"
              title="Standard recipe, before site upgrades and shortages"
            >
              {columnLabel}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={2} className="py-1 text-body-sm text-muted">
                {rates ? "Nothing" : "Loading"}
              </td>
            </tr>
          )}
          {rows.map(([commodity, rate]) => (
            <tr key={commodity}>
              <td className="truncate border-b border-card-border/60 py-1 text-body-sm text-foreground">
                {COMMODITY_LABELS[commodity as CommodityType] ?? commodity}
              </td>
              <td className="border-b border-card-border/60 py-1 text-right font-mono text-body-sm tabular-nums text-foreground">
                {formatUnitsPer100(rate ?? 0)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SectorStrategyPanel({
  sectorType,
  sectors,
  corpId,
  mediaOperatingModelsEnabled,
}: SectorStrategyPanelProps) {
  const { preset, strategyRecipe } = useWorldFlags();
  // sectorType is already the operating type resolved by SectorsTab.
  const strategyType = sectorType;
  const label = OPERATING_SECTOR_TYPE_LABELS[sectorType] ?? sectorType;
  const strategies: SectorStrategy[] = getSectorStrategies(
    strategyType,
    mediaOperatingModelsEnabled,
    preset
  );

  const [open, setOpen] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const byStrategy = useMemo(() => {
    const map = new Map<string, SectorDetail[]>();
    for (const sector of sectors) {
      // Bucket by the RESOLVED strategy, not the raw stored id. A row carrying
      // a strategy this type no longer has would otherwise land in a bucket no
      // tab ever reads: the site would vanish from the panel entirely and the
      // tab counts would not sum to the division's site count.
      const id = resolveSectorStrategy(sector)?.id;
      if (!id) continue;
      const bucket = map.get(id);
      if (bucket) bucket.push(sector);
      else map.set(id, [sector]);
    }
    return map;
  }, [sectors]);

  // Keep active persisted models visible as read-only status when the selector
  // flag is off. They never enter the row's selectable strategy options.
  const activePersistedModels = [...byStrategy.keys()].flatMap((id) => {
    if (strategies.some((strategy) => strategy.id === id)) return [];
    const strategy = getStrategy(sectorType, id);
    return strategy.mediaOperatingModelId ? [strategy] : [];
  });
  const visibleStrategies = [...strategies, ...activePersistedModels];

  // The selection is remembered per session but never allowed to point at a
  // strategy this type does not have — switching type would otherwise land on
  // an empty pane.
  const active =
    visibleStrategies.find((s) => s.id === selectedId) ??
    visibleStrategies.find((s) => (byStrategy.get(s.id)?.length ?? 0) > 0) ??
    visibleStrategies[0];

  if (!strategies.length || !active) return null;

  const mix = strategyRecipe
    ? strategyUnitMix(strategyType, active.id, preset, strategyRecipe)
    : null;
  const columnLabel = sectorType === "retail" ? "Per 100 handled" : "Per 100 output";
  const sites = byStrategy.get(active.id) ?? [];
  const plural = facilityPlural(sectorType);
  const singular = facilitySingular(sectorType);

  // The tab counts SITES, not facilities: the badge selects the group of
  // locations listed as chips below it, and in an early-era world a site holds
  // hundreds of facilities, so a facility count there reads as noise rather
  // than as "how many of my places run this". The facility total earns its own
  // segment of the count line, where it is unambiguous.
  const facilities = typeFacilityCount(sites);
  const siteWord = facilities === 1 ? singular : plural;
  const stateSummary = sites
    .slice(0, 4)
    .map((s) => s.stateName)
    .join(", ");
  const facilitySegment =
    facilities !== sites.length ? `${facilities.toLocaleString("en-US")} ${siteWord} · ` : "";
  const countLine = sites.length
    ? `${sites.length} ${sites.length === 1 ? "site" : "sites"} · ${facilitySegment}${stateSummary}${
        sites.length > 4 ? ` +${sites.length - 4}` : ""
      }`
    : `No active ${plural}`;

  return (
    <section className="min-w-0">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-card-border pb-1.5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <h2 className="text-body font-semibold text-foreground">Operating strategies</h2>
          <span className="text-body-sm text-muted">
            pick a strategy to see what {label} sites make and use with it. The number is how many
            of your sites run it
          </span>
        </div>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="text-body-sm text-muted hover:text-foreground"
        >
          {open ? "Hide" : "Show"}
        </button>
      </div>

      {open && (
        <>
          <div
            className="flex flex-wrap items-center gap-1 py-2"
            role="tablist"
            aria-label="Operating strategy"
          >
            {visibleStrategies.map((strategy) => {
              const running = byStrategy.get(strategy.id) ?? [];
              const count = running.length;
              const isActive = count > 0;
              const on = strategy.id === active.id;
              return (
                <button
                  key={strategy.id}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  onClick={() => setSelectedId(strategy.id)}
                  title={
                    isActive
                      ? `${count} ${count === 1 ? "site" : "sites"} running ${strategy.name}, holding ${typeFacilityCount(running).toLocaleString("en-US")} ${plural}`
                      : `No active ${plural} are using the ${strategy.name} strategy. Switch one to it, or build one with this strategy.`
                  }
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap px-2.5 py-1 text-body-sm ${pillClass(on)}`}
                >
                  {strategy.name}
                  <span className="font-mono text-body-sm tabular-nums opacity-70">{count}</span>
                </button>
              );
            })}
          </div>

          <div className="grid gap-x-8 gap-y-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
            <div className="flex min-w-0 flex-col gap-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <span
                    className={`block text-body-sm font-medium ${sites.length ? "text-foreground" : "text-muted"}`}
                  >
                    {active.name}
                  </span>
                  <span className="block text-body-sm text-muted">{countLine}</span>
                </div>
              </div>

              <p className="m-0 text-body-sm text-muted">{active.description}</p>

              {sites.length === 0 && (
                <p className="m-0 text-body-sm text-muted">
                  None of your {plural} currently run {active.name}. Pick a {singular} in the table
                  below and change its strategy there, or build a new one and switch it over.
                </p>
              )}

              {sites.length > 0 && (
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  {sites.map((site) => (
                    <Link
                      key={site._id}
                      href={`/corporation/${corpId}/sector/${site._id}`}
                      className="inline-flex items-center gap-1.5 text-body-sm text-foreground hover:underline"
                    >
                      <StateFlag stateId={site.stateId} stateName={site.stateName} />
                      {site.displayName || site.stateName}
                    </Link>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 items-start gap-x-6">
              <CommodityChain
                title="Consumes"
                rates={mix?.inputs ?? null}
                columnLabel={columnLabel}
              />
              {Object.keys(active.supply).length > 0 ? (
                <CommodityChain
                  title="Produces"
                  rates={mix?.outputs ?? null}
                  columnLabel={columnLabel}
                />
              ) : (
                <div>
                  <p className="m-0 border-b border-card-border py-1 text-body-sm font-medium text-muted">
                    Resells
                  </p>
                  <p className="m-0 py-1 text-body-sm text-muted">
                    Makes nothing. Buys groceries, consumer goods and electronics from producers at
                    the market price and sells them to households in its state at cost plus a
                    markup.
                  </p>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
