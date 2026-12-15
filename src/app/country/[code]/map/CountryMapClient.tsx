"use client";

import dynamic from "next/dynamic";
import { useState, useEffect } from "react";
import { preload } from "react-dom";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type CountryId } from "@/lib/constants/countriesCore";
import type { MapOverviewResponse } from "@/lib/map/overviewTypes";
import { regionUrl } from "@/lib/urls";
import { mapVariantFor } from "@/lib/world/mapVariant";
import type { CountryMapViewConfig } from "./mapViewConfig";
import { MapFallback } from "./components/MapFallback";
import styles from "./components/atlas.module.css";

interface CountryMapClientProps {
  countryId: CountryId;
  /** Server-resolved display fields, so the client does not ship the registry. */
  config: CountryMapViewConfig;
  usaGeometryUrl?: string;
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
        <div className={`${styles.mapStage} grid place-items-center rounded-xl p-4 text-center`}>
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
      </div>
    </div>
  );
}

export default function CountryMapClient(props: CountryMapClientProps) {
  return <CountryMapContent key={props.countryId} {...props} />;
}

function CountryMapContent({ countryId, config, usaGeometryUrl }: CountryMapClientProps) {
  const router = useRouter();
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const [mapData, setMapData] = useState<MapOverviewResponse | null>(null);

  useEffect(() => {
    warmMapRenderer(countryId, usaGeometryUrl);
  }, [countryId, usaGeometryUrl]);

  useEffect(() => {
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
  }, [countryId, attempt]);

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

  const variant = mapVariantFor(countryId);
  if (variant === "us") {
    return <USMapWithModes mapData={mapData} config={config} onRegionClick={onRegionClick} />;
  }
  if (variant === "parliamentary") {
    return <UnifiedMapWithModes mapData={mapData} config={config} onRegionClick={onRegionClick} />;
  }
  return (
    <EconOnlyMapPlaceholder
      countryId={countryId}
      config={config}
      mapData={mapData}
      onRegionClick={onRegionClick}
    />
  );
}
