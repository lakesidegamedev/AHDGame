"use client";

import dynamic from "next/dynamic";
import { useState, useEffect } from "react";
import { preload } from "react-dom";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import Link from "next/link";
import BackButton from "@/components/BackButton";
import { SectionLabel } from "@/components/ui/SectionLabel";
import { type CountryId } from "@/lib/constants/countriesCore";
import type { MapOverviewResponse } from "@/lib/map/overviewTypes";
import { regionUrl } from "@/lib/urls";
import { formatCount, formatPercent } from "@/lib/ui/numbers";
import { mapVariantFor } from "@/lib/world/mapVariant";
import type { CountryMapViewConfig } from "./mapViewConfig";
import { MapFallback } from "./components/MapFallback";
import styles from "./components/atlas.module.css";

interface CountryMapClientProps {
  countryId: CountryId;
  /** Server-resolved display fields, so the client does not ship the registry. */
  config: CountryMapViewConfig;
  usaGeometryUrl?: string;
  initialMapData?: MapOverviewResponse | null;
  regionMode?: "full" | "rp";
}

// A country uses exactly one renderer; load the chosen one instead of shipping
// the US electoral map, the parliamentary map and the economy placeholder (and
// their region configs) on every country map view.
const MapLoading = () => <CountryMapPlaceholder />;
const loadUSMap = () =>
  import("./components/USMapWithModes").then((m) => ({ default: m.USMapWithModes }));
const loadUnifiedMap = () =>
  import("./components/UnifiedMapWithModes").then((m) => ({ default: m.UnifiedMapWithModes }));
const loadEconOnlyMap = () =>
  import("./components/EconOnlyMapPlaceholder").then((m) => ({
    default: m.EconOnlyMapPlaceholder,
  }));
const USMapWithModes = dynamic(loadUSMap, { ssr: false, loading: MapLoading });
const UnifiedMapWithModes = dynamic(loadUnifiedMap, { ssr: false, loading: MapLoading });
const EconOnlyMapPlaceholder = dynamic(loadEconOnlyMap, { ssr: false, loading: MapLoading });

/**
 * Starts the renderer chunk (and the US geometry) while the overview request is
 * still in flight, so the map does not wait for data and then for its own code.
 */
function warmMapRenderer(countryId: CountryId, usaGeometryUrl?: string) {
  const variant = mapVariantFor(countryId);
  const loadRenderer =
    variant === "us" ? loadUSMap : variant === "parliamentary" ? loadUnifiedMap : loadEconOnlyMap;
  void loadRenderer().catch(() => {
    // The dynamic renderer handles its own import when the overview is ready.
  });
  if (variant === "us" && usaGeometryUrl) {
    preload(usaGeometryUrl, { as: "fetch", crossOrigin: "anonymous" });
  }
}

function CountryMapPlaceholder({ onRetry }: { onRetry?: () => void }) {
  const t = useTranslations("elections.atlas");
  return (
    <div className={styles.atlas}>
      <div className={styles.main}>
        {/* Reserve header, toolbar, map card, footer, and inspector dimensions to prevent CLS. */}
        <div className="mb-3 h-7 w-48 animate-pulse rounded bg-muted" aria-hidden="true" />
        <div className={styles.toolbar} aria-hidden="true">
          <div className="h-9 w-44 animate-pulse rounded-lg bg-muted" />
          <div className="h-9 w-36 animate-pulse rounded-lg bg-muted" />
          <div className="h-9 w-40 animate-pulse rounded-lg bg-muted" />
          <div className="ml-auto h-9 w-24 animate-pulse rounded-lg bg-muted" />
        </div>
        <div className={styles.workspace}>
          <div className="overflow-hidden rounded-xl border border-card-border bg-card">
            <div className={`${styles.mapStage} grid place-items-center p-4 text-center`}>
              {!onRetry && <MapFallback />}
              <div className="relative">
                <p role={onRetry ? "alert" : "status"} className="text-muted">
                  {t(onRetry ? "loadError" : "loading")}
                </p>
                {onRetry && (
                  <button
                    type="button"
                    className="mt-4 rounded-lg border border-card-border px-4 py-2"
                    onClick={onRetry}
                  >
                    {t("retry")}
                  </button>
                )}
              </div>
            </div>
            <div className={styles.mapFooter} aria-hidden="true">
              <div className="h-5 w-44 animate-pulse rounded bg-muted" />
              <div className="h-8 w-28 animate-pulse rounded bg-muted" />
            </div>
            <div className="h-14 border-t border-card-border bg-card" aria-hidden="true" />
          </div>
          <aside className={styles.sidebar} aria-hidden="true">
            <div className="h-64 animate-pulse rounded-xl border border-card-border bg-card" />
            <div className="h-44 animate-pulse rounded-xl border border-card-border bg-card" />
          </aside>
        </div>
      </div>
    </div>
  );
}

export default function CountryMapClient(props: CountryMapClientProps) {
  return <CountryMapContent key={props.countryId} {...props} />;
}

function CountryMapContent({
  countryId,
  config,
  usaGeometryUrl,
  initialMapData = null,
  regionMode,
}: CountryMapClientProps) {
  const router = useRouter();
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    initialMapData ? "ready" : "loading"
  );
  const [attempt, setAttempt] = useState(0);
  const [mapData, setMapData] = useState<MapOverviewResponse | null>(initialMapData);

  useEffect(() => {
    warmMapRenderer(countryId, usaGeometryUrl);
  }, [countryId, usaGeometryUrl]);

  useEffect(() => {
    if (initialMapData && attempt === 0) return;
    const controller = new AbortController();
    fetch(`/api/map/overview?countryId=${countryId}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error("Map unavailable");
        return res.json();
      })
      .then((data) => {
        if (!controller.signal.aborted) {
          setMapData(data);
          setLoadState("ready");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadState("error");
      });
    return () => controller.abort();
  }, [countryId, attempt, initialMapData]);

  const onRegionClick = (id: string) => router.push(regionUrl(countryId, id));

  if (loadState === "loading") return <CountryMapPlaceholder />;
  if (loadState === "error") {
    return (
      <CountryMapPlaceholder
        onRetry={() => {
          setLoadState("loading");
          setAttempt((n) => n + 1);
        }}
      />
    );
  }

  // In RP mode, single-region countries render a clean national summary card
  // instead of crashing on legacy multi-region SVG geometry lookups.
  if (regionMode === "rp" && mapData?.regions?.length === 1) {
    const region = mapData.regions[0]!;
    const approval = mapData.approval?.[region.id];
    const lean = mapData.lean?.[region.id];
    return (
      <div className="min-h-screen bg-background">
        <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6 sm:py-10 lg:px-12">
          <div className="mb-6 flex items-center gap-3">
            <BackButton iconOnly />
            <div className="min-w-0">
              <h1 className="truncate text-heading font-bold tracking-tight">{config.name}</h1>
              <p className="mt-0.5 text-body-sm text-muted">Single national region</p>
            </div>
          </div>
          <div className="rounded-xl border border-card-border bg-card p-6 space-y-4">
            <SectionLabel>National summary</SectionLabel>
            <div className="flex flex-wrap items-baseline justify-between gap-4">
              <div>
                <h2 className="text-heading font-semibold text-foreground">{region.name}</h2>
                <p className="mt-1 text-body-sm text-muted font-mono">{region.id}</p>
              </div>
              <button
                type="button"
                onClick={() => onRegionClick(region.id)}
                className="rounded-lg border border-primary/40 bg-primary/10 px-4 py-2 text-body-sm font-medium text-primary hover:bg-primary/20 transition-colors"
              >
                Open region
              </button>
            </div>
            <div className="grid gap-3 sm:grid-cols-3 pt-2 border-t border-card-border/60">
              <div className="rounded-lg bg-card-muted/50 p-3">
                <p className="text-body-sm text-muted">Population</p>
                <p className="mt-1 font-mono text-body font-semibold">
                  {formatCount(region.population)}
                </p>
              </div>
              <div className="rounded-lg bg-card-muted/50 p-3">
                <p className="text-body-sm text-muted">Seats</p>
                <p className="mt-1 font-mono text-body font-semibold">
                  {formatCount(region.seats)}
                </p>
              </div>
              <div className="rounded-lg bg-card-muted/50 p-3">
                <p className="text-body-sm text-muted">{approval ? "Approval" : "Lean"}</p>
                <p className="mt-1 font-mono text-body font-semibold">
                  {approval
                    ? formatPercent(approval.approval, 1)
                    : (lean?.label ?? "Not available")}
                </p>
              </div>
            </div>
          </div>
          <div className="mt-6 border-t border-card-border/40 pt-4">
            <Link
              href={config.overviewPath}
              className="rounded-lg border border-card-border bg-card px-4 py-2 text-body font-medium text-muted hover:text-foreground transition-colors"
            >
              ← {config.name} Overview
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const variant = mapVariantFor(countryId);
  if (variant === "us") {
    return (
      <USMapWithModes
        mapData={mapData}
        config={config}
        onRegionClick={onRegionClick}
        regionMode={regionMode}
      />
    );
  }
  if (variant === "parliamentary") {
    return (
      <UnifiedMapWithModes
        mapData={mapData}
        config={config}
        onRegionClick={onRegionClick}
        regionMode={regionMode}
      />
    );
  }
  return (
    <EconOnlyMapPlaceholder
      countryId={countryId}
      config={config}
      mapData={mapData}
      onRegionClick={onRegionClick}
      regionMode={regionMode}
    />
  );
}
