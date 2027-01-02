import type { EuropeanTreatyOption } from "@/lib/internationalOrganizations/europeanIntegration/rules/treatyDecisions";
import type { EuroMonetaryUnion } from "@/lib/currency/euro/rules";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { useGameEvents } from "@/hooks/useGameEvents";
import { useWorldFlagsSeed } from "@/contexts/WorldFlagsSeedContext";
import type { CountryId } from "@/lib/constants/countries";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { ResetSystem, ResetSystemVersion } from "@/lib/resetVersions/rules";
import type { WorldFlagsPayload } from "@/lib/world/loadWorldFlags";

export interface WorldFlags {
  europeanTreatyOptions?: Record<string, EuropeanTreatyOption[]>;
  preset: string;
  /** World mode: "rp" is A World Divided (limited test world). */
  regionMode?: "full" | "rp";
  /** Settings for showing strategy recipes; absent until the flags load. */
  strategyRecipe?: WorldFlagsPayload["strategyRecipe"];
  campaignPriceLevel: number;
  /** Live national GDP per capita by country: the baseline campaign cost scalars measure regions against. */
  nationalGdpPerCapita: Record<string, number>;
  eurozoneEnabled: boolean;
  euroMonetaryUnion?: EuroMonetaryUnion;
  euroMemberCurrencies?: CurrencyCode[];
  euroAdoptionEligibleCountries?: CountryId[];
  /** Live in-game year (null until the fetch resolves or on legacy rows). */
  currentYear: number | null;
  /** Decade era id ("2000s") stamped by the era-crossing phase; null before the first crossing. */
  currentEraId: string | null;
  /** World starting year (frozen) - anchors the medianIncome era band. */
  startingYear: number | null;
  /** Per-country realized-growth index for the medianIncome era band. */
  incomeBandIndexByCountry: Partial<Record<string, number>> | null;
  /** Income vintage provenance for the medianIncome anchor; null on legacy data. */
  incomeStartVintages: Partial<Record<string, string>> | null;
  /** Reset choice: "none" means the playable countries opened with no parties. */
  startingPartiesMode: "default" | "none" | "no-npps";
  /** Set while the founding round runs: the turns its races close on. */
  foundingRound: { primaryEndTurn: number; generalEndTurn: number } | null;
  /** Effective, seed-verified versions; admin selections for a future reset are excluded. */
  resetSystemVersions: Record<ResetSystem, ResetSystemVersion>;
  /** Only these countries may use a v2 selection; all others remain on v1. */
  resetV2Countries: readonly string[];
  /** Version-dependent screens must not interpret a failed flag read as v1. */
  failed: boolean;
  /**
   * False until the fetch settles. Callers that pick era-specific assets should
   * wait on this - otherwise they render the 2019 default for a frame and then
   * swap. Set to true on failure too, so a dead endpoint degrades to defaults
   * instead of pinning consumers in a permanent loading state.
   */
  loaded: boolean;
}

const DEFAULT_FLAGS: WorldFlags = {
  preset: "2019-default",
  campaignPriceLevel: 1,
  nationalGdpPerCapita: {},
  eurozoneEnabled: true,
  currentYear: null,
  currentEraId: null,
  startingYear: null,
  incomeBandIndexByCountry: null,
  incomeStartVintages: null,
  startingPartiesMode: "default",
  foundingRound: null,
  resetSystemVersions: {
    metrics: "v1",
    legislation: "v1",
    cabinet: "v1",
    demographics: "v1",
  },
  resetV2Countries: [],
  failed: false,
  loaded: false,
};

function buildSeededFlags(seed: WorldFlagsPayload): WorldFlags {
  return { ...DEFAULT_FLAGS, ...seed, loaded: true, failed: false };
}

// Module-level store: the flags are world-global, so one fetch serves every
// consumer (currency provider, every metric card, ...) instead of one request
// per mounted hook. Never mutated during SSR to prevent cross-request leaks.
const FOCUS_REFRESH_COOLDOWN_MS = 60_000;
let currentFlags: WorldFlags = DEFAULT_FLAGS;
let inFlight: Promise<void> | null = null;
let lastFetchStartedMs = 0;
const listeners = new Set<() => void>();

/** Clears the module-level client store so tests start from an unloaded state. */
export function resetWorldFlagsStoreForTests(): void {
  currentFlags = DEFAULT_FLAGS;
  inFlight = null;
  lastFetchStartedMs = 0;
  listeners.clear();
}

function notifyListeners(): void {
  listeners.forEach((listener) => listener());
}

function refreshFlags(): Promise<void> {
  if (inFlight) return inFlight;
  lastFetchStartedMs = Date.now();
  inFlight = fetch("/api/world/flags", { cache: "no-store" })
    .then((response) => {
      if (!response.ok) throw new Error("World flags unavailable");
      return response.json();
    })
    .then((data: WorldFlags) => {
      if (
        !Array.isArray(data.resetV2Countries) ||
        !data.resetSystemVersions ||
        (["metrics", "legislation", "cabinet", "demographics"] as const).some(
          (system) =>
            data.resetSystemVersions[system] !== "v1" && data.resetSystemVersions[system] !== "v2"
        )
      ) {
        throw new Error("world version metadata is incomplete");
      }
      currentFlags = { ...DEFAULT_FLAGS, ...data, loaded: true, failed: false };
    })
    .catch((err) => {
      console.debug("world flags fetch failed", err);
      currentFlags = { ...currentFlags, loaded: true, failed: true };
    })
    .finally(() => {
      inFlight = null;
      notifyListeners();
    });
  return inFlight;
}

function onGameEvent() {
  void refreshFlags();
}

function onFocus() {
  // Throttle focus refreshes so rapid tab switching does not refetch flags.
  if (Date.now() - lastFetchStartedMs < FOCUS_REFRESH_COOLDOWN_MS) return;
  void refreshFlags();
}

/** Shared world flags refresh after turns, enacted bills and window focus. */
export function useWorldFlags(): WorldFlags {
  const { initialFlags, enabled } = useWorldFlagsSeed();
  const seededSnapshot = useMemo(
    () => (initialFlags ? buildSeededFlags(initialFlags) : DEFAULT_FLAGS),
    [initialFlags]
  );

  // Hydrate the client-only store once after mount so live updates keep working
  // without mutating module state during SSR.
  useEffect(() => {
    if (!initialFlags || currentFlags.loaded) return;
    currentFlags = buildSeededFlags(initialFlags);
    lastFetchStartedMs = Date.now();
    notifyListeners();
  }, [initialFlags]);

  const subscribe = useCallback(
    (listener: () => void): (() => void) => {
      const first = listeners.size === 0;
      listeners.add(listener);
      if (first) {
        if (!currentFlags.loaded && !initialFlags && enabled) {
          void refreshFlags();
        }
        if (enabled) {
          window.addEventListener("focus", onFocus);
        }
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          window.removeEventListener("focus", onFocus);
        }
      };
    },
    [initialFlags, enabled]
  );

  const getSnapshot = useCallback((): WorldFlags => {
    if (!currentFlags.loaded && initialFlags) return seededSnapshot;
    return currentFlags;
  }, [initialFlags, seededSnapshot]);

  const getServerSnapshot = useCallback((): WorldFlags => seededSnapshot, [seededSnapshot]);

  useGameEvents(onGameEvent, ["turn_complete", "bill_enacted"], enabled);
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
