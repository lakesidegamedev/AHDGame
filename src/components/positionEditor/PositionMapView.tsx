"use client";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";

import { useCallback, useMemo, useState } from "react";
import { useAbortableEffectFetch } from "@/hooks/useAbortableEffectFetch";
import dynamic from "next/dynamic";
import Link from "next/link";
import type { StateMapData } from "@/components/USAMapPaths";
import { CDN_GEO } from "@/lib/images/cdnUrls";

const MapFallback = () => (
  <div className="h-[440px] w-full animate-pulse rounded-lg border border-card-border bg-card-elevated/40" />
);

const USAMapPaths = dynamic(
  () => import("@/components/USAMapPaths").then((m) => ({ default: m.USAMapPaths })),
  { loading: MapFallback }
);
const UKMapPaths = dynamic(
  () => import("@/components/UKMapPaths").then((m) => ({ default: m.UKMapPaths })),
  { loading: MapFallback }
);
const GermanyMapPaths = dynamic(
  () => import("@/components/GermanyMapPaths").then((m) => ({ default: m.GermanyMapPaths })),
  { loading: MapFallback }
);
const JapanMapPaths = dynamic(
  () => import("@/components/JapanMapPaths").then((m) => ({ default: m.JapanMapPaths })),
  { loading: MapFallback }
);
const RegionMapPaths = dynamic(
  () => import("@/components/RegionMapPaths").then((m) => ({ default: m.RegionMapPaths })),
  { loading: MapFallback }
);
import { Button } from "@/components/ui/Button";
import { positionBucketHex } from "@/lib/utils/politics";
import {
  getDisplayLean,
  getLeanLabel,
  getSocialLeanLabel,
  formatLeanValue,
} from "@/lib/utils/demographics";
import { LeanSpectrum } from "./LeanSpectrum";
import { listOverrides } from "@/lib/positionEditor/storage";
import { fetchDerivedPreviews } from "@/lib/positionEditor/previewClient";
import { allStatesFullToCsv, downloadCsv } from "@/lib/positionEditor/csv";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { EraId, EditorStateConfig } from "@/lib/positionEditor/types";

const ERAS: EraId[] = ["1979", "1991", "1999", "2007", "2019", "2023", "2027"];

type RenderMap = (
  data: Record<string, StateMapData>,
  onClick: (id: string) => void
) => React.ReactNode;

function renderRegionMap(geoUrl: string, width: number): RenderMap {
  return function renderMap(data, onClick) {
    return (
      <RegionMapPaths
        geoUrl={geoUrl}
        width={width}
        height={440}
        regionData={data}
        onRegionClick={onClick}
      />
    );
  };
}

const COUNTRY_MAPS = {
  US: {
    label: "United States",
    render: (data, onClick) => <USAMapPaths stateData={data} onStateClick={onClick} />,
  },
  UK: {
    label: "United Kingdom",
    render: (data, onClick) => <UKMapPaths regionData={data} onRegionClick={onClick} />,
  },
  DE: {
    label: "Germany",
    render: (data, onClick) => <GermanyMapPaths regionData={data} onRegionClick={onClick} />,
  },
  JP: {
    label: "Japan",
    render: (data, onClick) => <JapanMapPaths regionData={data} onRegionClick={onClick} />,
  },
  IE: { label: "Ireland", render: renderRegionMap(CDN_GEO.ieRegions, 300) },
  BR: { label: "Brazil", render: renderRegionMap(CDN_GEO.brRegions, 300) },
  CN: { label: "China", render: renderRegionMap(CDN_GEO.cnRegions, 500) },
} satisfies Partial<Record<CountryId, { label: string; render: RenderMap }>>;

type MapCountryId = keyof typeof COUNTRY_MAPS;
const COUNTRY_OPTIONS = Object.entries(COUNTRY_MAPS).map(([value, { label }]) => ({
  value,
  label,
}));

interface PresetState {
  stateId: string;
  config: EditorStateConfig;
  lean: { economic: number; social: number; display: number };
}

export function PositionMapView() {
  const [era, setEra] = useState<EraId>("2019");
  const [country, setCountry] = useState<MapCountryId>("US");
  const [states, setStates] = useState<PresetState[]>([]);
  const [selected, setSelected] = useState<PresetState | null>(null);
  const [axis, setAxis] = useState<"display" | "economic" | "social">("display");

  // Era and country are pickers, so this refetches in place. Without an abort a
  // slow response for the previous pair can land after the new one and paint
  // one era's leans onto another era's map.
  const run = useCallback(
    async (signal: AbortSignal) => {
      const response = await fetch(
        `/api/admin/position-editor/preset?era=${encodeURIComponent(era)}&country=${encodeURIComponent(country)}`,
        { signal }
      );
      const d = await response.json();
      {
        const overrides = new Map(listOverrides(era, country).map((o) => [o.stateId, o]));
        const presetStates: PresetState[] = d.states ?? [];
        const edited = presetStates.filter((s) => overrides.has(s.stateId));
        const previews = await fetchDerivedPreviews(
          edited.map((s) => overrides.get(s.stateId)!),
          signal
        );
        const previewById = new Map(edited.map((s, i) => [s.stateId, previews[i]]));
        const merged: PresetState[] = presetStates.map((s) => {
          const derived = previewById.get(s.stateId);
          if (!derived) return s;
          return {
            stateId: s.stateId,
            config: overrides.get(s.stateId)!,
            lean: {
              economic: derived.stateEconomicLean,
              social: derived.stateSocialLean,
              display: derived.stateDisplayLean,
            },
          };
        });
        setSelected(null);
        setStates(merged);
      }
    },
    [era, country]
  );
  useAbortableEffectFetch(run);

  const stateData = useMemo(() => {
    const out: Record<string, StateMapData> = {};
    for (const s of states) {
      const v =
        axis === "display" ? s.lean.display : axis === "economic" ? s.lean.economic : s.lean.social;
      out[s.stateId] = {
        color: positionBucketHex(v, axis === "social" ? "social" : "economic"),
        label: s.stateId,
        tooltip: [
          `${s.stateId}`,
          `Econ ${formatLeanValue(s.lean.economic)}`,
          `Social ${formatLeanValue(s.lean.social)}`,
        ],
      };
    }
    return out;
  }, [states, axis]);

  return (
    <div className="mx-auto max-w-7xl px-4 pb-16 sm:px-6">
      <div className="flex flex-col gap-3 border-b border-card-border py-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-heading text-foreground">Position editor</h1>
          <p className="mt-0.5 text-body text-muted">
            Author Layer-1 demographic positions and turnout by state.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={async () => {
            const previews = await fetchDerivedPreviews(states.map((s) => s.config));
            const fullStates = states.map((s, i) => ({
              stateId: s.stateId,
              config: s.config,
              derived: previews[i],
            }));
            downloadCsv(
              `positions-full-${era}-${country}.csv`,
              allStatesFullToCsv(era, country, fullStates)
            );
          }}
        >
          ↓ Export all states CSV
        </Button>
      </div>

      <div className="mt-4 flex flex-wrap items-end gap-x-4 gap-y-3">
        <ToolbarSelect
          label="Era"
          value={era}
          onChange={(v) => setEra(v as EraId)}
          options={ERAS.map((x) => ({ value: x, label: x }))}
        />
        <ToolbarSelect
          label="Country"
          value={country}
          onChange={(v) => setCountry(v as MapCountryId)}
          options={COUNTRY_OPTIONS}
        />
        <ToolbarSelect
          label="Color by"
          value={axis}
          onChange={(v) => setAxis(v as typeof axis)}
          options={[
            { value: "display", label: "Display lean" },
            { value: "economic", label: "Economic" },
            { value: "social", label: "Social" },
          ]}
        />
      </div>

      {states.length === 0 ? (
        <div className="mt-6 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-body text-warning">
          No Layer-1 model for {country} {era}. (Only 2019 is populated until a preset reseed runs.)
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[1fr_320px]">
          <div className="rounded-xl border border-card-border bg-card p-2 shadow-card">
            {COUNTRY_MAPS[country].render(stateData, (id) =>
              setSelected(states.find((s) => s.stateId === id) ?? null)
            )}
          </div>
          <div>
            {selected ? (
              <div className="sticky top-4 rounded-xl border border-card-border bg-card p-4 shadow-card">
                <h2 className="text-heading text-foreground">
                  {displayCanadianRegionCode(selected.stateId)}
                </h2>
                <div className="mt-3 space-y-2 text-body">
                  <div className="flex justify-between">
                    <span className="text-muted">Economic</span>
                    <span className="tabular-nums text-foreground">
                      {formatLeanValue(selected.lean.economic)} ·{" "}
                      {getLeanLabel(selected.lean.economic)}
                    </span>
                  </div>
                  <LeanSpectrum value={selected.lean.economic} axis="economic" />
                  <div className="flex justify-between">
                    <span className="text-muted">Social</span>
                    <span className="tabular-nums text-foreground">
                      {formatLeanValue(selected.lean.social)} ·{" "}
                      {getSocialLeanLabel(selected.lean.social)}
                    </span>
                  </div>
                  <LeanSpectrum value={selected.lean.social} axis="social" />
                  <div className="flex justify-between border-t border-card-border pt-2">
                    <span className="text-muted">Display</span>
                    <span className="tabular-nums text-foreground">
                      {formatLeanValue(
                        getDisplayLean(selected.lean.economic, selected.lean.social)
                      )}
                    </span>
                  </div>
                </div>
                <Link
                  // Era and country come from picker values (DOM text), so every
                  // part of the URL is encoded rather than trusted.
                  href={`/control/world/position-editor/${encodeURIComponent(country)}/${encodeURIComponent(selected.stateId)}?era=${encodeURIComponent(era)}`}
                  className="mt-4 block rounded-lg bg-primary px-3 py-2 text-center text-body font-semibold text-primary-foreground transition-colors hover:bg-primary-dark"
                >
                  Edit state demographics →
                </Link>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-card-border bg-card/40 px-4 py-8 text-center text-body text-muted">
                Click a state on the map to inspect its lean.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ToolbarSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-body-sm font-medium text-muted">{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="rounded-lg border border-card-border bg-card px-3 py-1.5 text-body text-foreground transition-colors hover:border-primary/50 focus:border-primary focus:outline-none"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}
