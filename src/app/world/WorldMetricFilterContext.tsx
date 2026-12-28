"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { MetricCategoryId } from "@/lib/db/types/stateMetrics";
import { fetchJson } from "@/lib/observability/fetchJson";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { MetricFilter } from "@/lib/world/metricFilter";
import type { DiplomacyMapOverlay } from "@/lib/diplomacy/queries/loadMapOverlay";
import {
  DEFAULT_COMPARE_CATEGORY,
  compareCategoryParam,
  metricFilterParam,
  parseCompareCategoryParam,
  parseMetricFilterParam,
} from "@/lib/world/metricFilterUrl";
import { hasBlocData } from "./worldBlocs";
import { useActivePreset } from "@/contexts/RegisteredCountriesContext";
import { rankNations, type RankingSelection } from "@/lib/world/rankings";
import {
  compareShareParam,
  parseCompareShareParam,
  toggleComparePair,
} from "@/lib/world/countryCompare";
import { ALL_COUNTRY_IDS } from "@/lib/constants/countryClientConfig";

/** Countries a shared comparison link may name. */
const SHAREABLE_COUNTRY_IDS = new Set<string>(ALL_COUNTRY_IDS);

/** ISO numeric codes used by the world map TopoJSON */
const COUNTRY_ID_TO_ISO: Record<CountryId, string> = {
  US: "840",
  UK: "826",
  DE: "276",
  JP: "392",
  IE: "372",
  CA: "124",
  QC: "124", // shares the Canadian code; not rendered until independence
  AB: "124", // shares the Canadian code; not rendered until independence
  RTX: "840", // shares the US code; not rendered until independence
  NEN: "840", // shares the US code; not rendered until independence
  RCA: "840", // shares the US code; not rendered until independence
  BR: "076",
  CN: "156",
  NG: "566",
  HU: "348",
  PL: "616",
  RO: "642",
  YU: "890",
  BG: "100",
  UKR: "804",
  BLR: "112",
  CS: "200",
  BAL: "",
  RU: "810",
  FR: "250",
  IT: "380",
  ES: "724",
  SE: "752",
  TR: "792",
  GR: "300",
  AT: "040",
  FI: "246",
  DD: "278",
  SCO: "826", // shares GB code; not rendered until secession (absent from COUNTRY_ORDER)
  WAL: "826", // shares GB code; not rendered until secession (absent from COUNTRY_ORDER)
  IN: "356",
  AU: "036",
  KR: "410",
  TW: "158",
  SA: "682",
  IR: "364",
  MX: "484",
  ZA: "710",
  AR: "032",
};

/** One nation as the world metrics API returns it. */
export interface WorldMetricsCountry {
  countryId: string;
  name: string;
  hasData: boolean;
  categories: Record<string, Record<string, { value: number; score: number | null }>>;
  categoryScores: Record<string, number | null>;
  overallScore: number | null;
}

/** World metrics API response shape (subset used by map + nation cards) */
export interface WorldMetricsData {
  /** Keyed by ISO-numeric, which is what the map's features are keyed by. */
  countries: Record<string, WorldMetricsCountry>;
  /** Full set of national metrics keyed by game country id. */
  countriesById?: Record<string, WorldMetricsCountry>;
  availableCategories: MetricCategoryId[];
  availableMetrics: Record<string, string[]>;
}

type WorldMetricFilterContextValue = {
  metricFilter: MetricFilter;
  setMetricFilter: (f: MetricFilter) => void;
  worldMetrics: WorldMetricsData | null;
  partyData: Record<string, { partyName: string; partyColor: string; count: number }>;
  corpsData: { countries: Record<string, { count: number }>; maxCount: number } | null;
  diplomacyOverlay: DiplomacyMapOverlay | null;
  countryIdToIso: (id: CountryId) => string | undefined;
  /** World rank for the active metric filter, or null when the filter has no rank. */
  rankFor: (id: CountryId) => number | null;
  /** Whether a click on the map selects a nation for comparison instead of opening it. */
  compareMode: boolean;
  setCompareMode: (on: boolean) => void;
  /** The two nations picked on the map, left to right. */
  compareCountryIds: CountryId[];
  /** Category the comparison panel reads, carried in a shared link. */
  compareCategory: MetricCategoryId;
  setCompareCategory: (category: MetricCategoryId) => void;
  toggleCompareCountry: (id: CountryId) => void;
  clearCompare: () => void;
};

const WorldMetricFilterContext = createContext<WorldMetricFilterContextValue | null>(null);

export function WorldMetricFilterProvider({ children }: { children: ReactNode }) {
  // East / West / Non-Aligned is the default world view: players should first
  // read who is on whose side. But only where blocs exist; worlds without bloc
  // data have an empty lookup, so fall back to the tier view there.
  const preset = useActivePreset();
  const [metricFilter, setMetricFilter] = useState<MetricFilter>(() =>
    hasBlocData(preset) ? { type: "blocs" } : { type: "none" }
  );
  const [worldMetrics, setWorldMetrics] = useState<WorldMetricsData | null>(null);
  const [partyData, setPartyData] = useState<
    Record<string, { partyName: string; partyColor: string; count: number }>
  >({});
  const [corpsData, setCorpsData] = useState<{
    countries: Record<string, { count: number }>;
    maxCount: number;
  } | null>(null);
  const [diplomacyOverlay, setDiplomacyOverlay] = useState<DiplomacyMapOverlay | null>(null);
  const [compareMode, setCompareMode] = useState(false);
  const [compareCountryIds, setCompareCountryIds] = useState<CountryId[]>([]);
  const [compareCategory, setCompareCategory] =
    useState<MetricCategoryId>(DEFAULT_COMPARE_CATEGORY);

  useEffect(() => {
    fetchJson<WorldMetricsData>("/api/world/metrics", { feature: "world-metrics" })
      .then((data) => {
        if (data) setWorldMetrics(data);
      })
      .catch(() => {});

    fetchJson<Record<string, { partyName: string; partyColor: string; count: number }>>(
      "/api/world/parties",
      { feature: "world-parties" }
    )
      .then((data) => setPartyData(data))
      .catch(() => {});

    fetchJson<{ countries: Record<string, { count: number }>; maxCount: number }>(
      "/api/world/corps",
      { feature: "world-corps" }
    )
      .then((data) => {
        if (data) setCorpsData(data);
      })
      .catch(() => {});

    fetchJson<DiplomacyMapOverlay>("/api/world/diplomacy/map-overlay", {
      feature: "world-diplomacy-overlay",
    })
      .then((data) => {
        if (data) setDiplomacyOverlay(data);
      })
      .catch(() => {});
  }, []);

  const countryIdToIso = useCallback((id: CountryId) => COUNTRY_ID_TO_ISO[id], []);

  // World rank per nation for whatever the globe is filtered on, so the nation
  // table can show position and not only a raw figure. Overall, category and
  // metric views rank; blocs, parties and corporation counts do not.
  const ranks = useMemo(() => {
    if (!worldMetrics) return null;
    if (
      metricFilter.type !== "overall" &&
      metricFilter.type !== "category" &&
      metricFilter.type !== "metric"
    ) {
      return null;
    }
    const selection: RankingSelection =
      metricFilter.type === "overall"
        ? { kind: "overall" }
        : metricFilter.type === "category"
          ? { kind: "category", category: metricFilter.categoryId }
          : { kind: "metric", category: metricFilter.categoryId, metric: metricFilter.metricId };
    const ranking = rankNations(
      Object.values(worldMetrics.countriesById ?? worldMetrics.countries),
      selection
    );
    return new Map(
      ranking.filter((row) => row.rank !== null).map((row) => [row.countryId, row.rank!])
    );
  }, [metricFilter, worldMetrics]);
  const rankFor = useCallback((id: CountryId) => ranks?.get(id) ?? null, [ranks]);

  const toggleCompareCountry = useCallback((id: CountryId) => {
    setCompareCountryIds((current) => toggleComparePair(current, id) as CountryId[]);
  }, []);
  const clearCompare = useCallback(() => setCompareCountryIds([]), []);

  // A shared link opens straight into the comparison. Reading in an effect keeps
  // the server render and the hydrated tree identical, and the write below then
  // keeps the address bar truthful as picks change.
  const [linkRead, setLinkRead] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const shared = parseCompareShareParam(params.get("compare"), SHAREABLE_COUNTRY_IDS);
    if (shared.length > 0) {
      setCompareCountryIds(shared as CountryId[]);
      setCompareMode(true);
      // The view only rides along with a comparison; on its own it would
      // override this world's own default. Older links carry no view at all.
      const sharedFilter = parseMetricFilterParam(params.get("filter"));
      if (sharedFilter) setMetricFilter(sharedFilter);
      const sharedCategory = parseCompareCategoryParam(params.get("cat"));
      if (sharedCategory) setCompareCategory(sharedCategory);
    }
    setLinkRead(true);
  }, []);

  useEffect(() => {
    if (!linkRead) return;
    const url = new URL(window.location.href);
    if (compareMode && compareCountryIds.length > 0) {
      url.searchParams.set("compare", compareShareParam(compareCountryIds));
      url.searchParams.set("filter", metricFilterParam(metricFilter));
      const category = compareCategoryParam(compareCategory);
      if (category) url.searchParams.set("cat", category);
      else url.searchParams.delete("cat");
    } else {
      for (const key of ["compare", "filter", "cat"]) url.searchParams.delete(key);
    }
    if (url.toString() !== window.location.href) {
      window.history.replaceState(null, "", url.toString());
    }
  }, [linkRead, compareMode, compareCountryIds, metricFilter, compareCategory]);

  // Leaving comparison mode drops the picks. Coming back should start a fresh
  // pair, not silently reopen the last one the player has stopped thinking about.
  useEffect(() => {
    if (!compareMode) setCompareCountryIds([]);
  }, [compareMode]);

  const value = useMemo(
    () => ({
      metricFilter,
      setMetricFilter,
      worldMetrics,
      partyData,
      corpsData,
      diplomacyOverlay,
      countryIdToIso,
      rankFor,
      compareMode,
      setCompareMode,
      compareCountryIds,
      compareCategory,
      setCompareCategory,
      toggleCompareCountry,
      clearCompare,
    }),
    [
      metricFilter,
      worldMetrics,
      partyData,
      corpsData,
      diplomacyOverlay,
      countryIdToIso,
      rankFor,
      compareMode,
      compareCountryIds,
      compareCategory,
      toggleCompareCountry,
      clearCompare,
    ]
  );

  return (
    <WorldMetricFilterContext.Provider value={value}>{children}</WorldMetricFilterContext.Provider>
  );
}

export function useWorldMetricFilter(): WorldMetricFilterContextValue {
  const ctx = useContext(WorldMetricFilterContext);
  if (!ctx) {
    throw new Error("useWorldMetricFilter must be used within WorldMetricFilterProvider");
  }
  return ctx;
}

/** For components that may render outside the world page (e.g. shared cards). */
export function useWorldMetricFilterOptional(): WorldMetricFilterContextValue | null {
  return useContext(WorldMetricFilterContext);
}
