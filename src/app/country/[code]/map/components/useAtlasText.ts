"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { useRegionMode } from "@/contexts/RegisteredCountriesContext";

/**
 * The map's wording. A world that groups the states into macro-regions reads
 * "Find a region" from `elections.atlas.regions`; everything without a regional
 * wording of its own falls through to the shared text.
 */
function preferRegional<T extends { has: (key: never) => boolean }>(shared: T, regional: T): T {
  return new Proxy(shared, {
    apply: (target, self, args) =>
      Reflect.apply((regional.has(args[0] as never) ? regional : target) as never, self, args),
  });
}

export function useAtlasText() {
  const shared = useTranslations("elections.atlas");
  const regional = useTranslations("elections.atlas.regions") as unknown as typeof shared;
  const regions = useRegionMode() === "rp";
  return useMemo(
    () => (regions ? preferRegional(shared, regional) : shared),
    [regions, shared, regional]
  );
}

export function useAtlasMetricsText() {
  const shared = useTranslations("elections.atlas.metricsView");
  const regional = useTranslations(
    "elections.atlas.regions.metricsView"
  ) as unknown as typeof shared;
  const regions = useRegionMode() === "rp";
  return useMemo(
    () => (regions ? preferRegional(shared, regional) : shared),
    [regions, shared, regional]
  );
}
