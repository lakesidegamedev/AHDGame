"use client";

import {
  createContext,
  useContext,
  useReducer,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import {
  FOREX_ACTIVE_CURRENCIES,
  getEraAwareCurrencySymbol,
  type CurrencyCode,
} from "@/lib/constants/currencyCodes";
import { getSeedCurrencyCode } from "@/lib/currency/rules/seedCurrencyCode";
import { useWorldFlags } from "@/hooks/useWorldFlags";
import { WorldFlagsSeedProvider } from "@/contexts/WorldFlagsSeedContext";
import type { WorldFlagsPayload } from "@/lib/world/loadWorldFlags";
import type { CountryId } from "@/lib/constants/countriesCore";
import { useAuthMe } from "@/contexts/AuthDataContext";
import { useGameEvents } from "@/hooks/useGameEvents";
import {
  formatFundsCompact,
  formatCurrencyCompactChip,
  formatSharePrice,
  formatSharePriceOrder,
  formatSharePriceFine,
  formatCurrencyFull,
  type DisplayCurrencyPreference,
} from "@/lib/utils/formattersCore";
import { displayQuote, validDisplayRate } from "@/lib/currency/rules/display";
import { resolveForcedDisplay } from "@/lib/currency/resolveForcedDisplay";
import { formatListingQuote } from "@/lib/currency/listingQuote";

/**
 * Rate map: currencyCode → "local per 1 internal unit"
 * e.g. { USD: 1.0, GBP: 0.75, JPY: 106.0 }
 */
type RateMap = Partial<Record<CurrencyCode, number>>;

type RatesState = {
  data: RateMap | null;
  baseRates: RateMap | null;
  spreadStrengths: RateMap | null;
  loading: boolean;
};
type RatesAction =
  | { type: "FETCH_START" }
  | { type: "FETCH_SUCCESS"; rates: RateMap; baseRates: RateMap; spreadStrengths: RateMap }
  | { type: "FETCH_DONE" }
  | { type: "FETCH_ERROR" }; // preserves cached data on refetch failure

/** Shallow-compare two rate maps (same currency keys, same numeric values). */
function rateMapsEqual(a: RateMap | null, b: RateMap | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a) as CurrencyCode[];
  const bKeys = Object.keys(b) as CurrencyCode[];
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((k) => a[k] === b[k]);
}

function ratesReducer(state: RatesState, action: RatesAction): RatesState {
  switch (action.type) {
    case "FETCH_START":
      // Silent background refresh: when rates are already cached (turn_complete /
      // tab-focus refetch), keep the state object identical so the ~111 useCurrency
      // consumers don't get a wasted first re-render wave before FETCH_SUCCESS.
      // The initial load (no cached data) still flips `loading` for skeletons.
      if (state.data) return state;
      return { ...state, loading: true };
    case "FETCH_SUCCESS":
      // Bail out when the fetched rates are identical to the cached ones (common
      // on tab-focus refreshes between turns) — returning the same state object
      // lets React skip re-rendering the provider subtree entirely.
      if (
        !state.loading &&
        rateMapsEqual(state.data, action.rates) &&
        rateMapsEqual(state.baseRates, action.baseRates) &&
        rateMapsEqual(state.spreadStrengths, action.spreadStrengths)
      ) {
        return state;
      }
      return {
        data: action.rates,
        baseRates: action.baseRates,
        spreadStrengths: action.spreadStrengths,
        loading: false,
      };
    case "FETCH_DONE":
      return { data: null, baseRates: null, spreadStrengths: null, loading: false };
    case "FETCH_ERROR":
      return { ...state, loading: false }; // keep whatever was cached
    default:
      return state;
  }
}

interface CurrencyContextValue {
  /**
   * The viewing player's home country (imperial character's country first, then
   * regular character, then nav fallback). Null when unauthenticated / not yet
   * loaded. Exposed so callers derive country-keyed values (e.g. founding FX
   * rate) from the SAME source as `currencyCode`/`currencySymbol`, instead of a
   * separate fetch that can drift out of sync.
   */
  countryId: CountryId | null;
  /** ISO 4217 code for the viewing player's home currency. "USD" when unauthenticated. */
  currencyCode: CurrencyCode;
  /** Stored home-unit symbol, paired with convert(); inputSymbol follows display preference. */
  currencySymbol: string;
  /**
   * Convert an amount stored in internal units to the player's home currency.
   * e.g. convert(1000) for a GBP player with rate 0.75 → 750.
   */
  convert: (internalAmount: number) => number;
  /**
   * Convert an amount stored in a specific currency to the player's home currency.
   * e.g. convertFrom(1000, "GBP") for a JPY player → 1000 / 0.75 * 106 ≈ 141,333.
   */
  convertFrom: (amount: number, fromCurrency: CurrencyCode) => number;
  /**
   * Convert an amount stored in a specific currency back to ₳ (internal units).
   * Use when a value is denominated in a known currency (e.g. corp liquidCapital
   * in `liquidCurrencyCode`) and you need a ₳-scale input for formatAmount()
   * so the player's display preference is respected.
   */
  /**
   * Convert a display-currency amount back to internal units.
   * Uses the same denomination and historical conversion as formatAmount().
   * Use this when a player types a value in their display currency and
   * the API expects internal units.
   */
  toInternal: (displayAmount: number) => number;
  /** Convert shared accounting to the active input/display denomination. */
  toDisplay: (internalAmount: number) => number;
  /**
   * Convert an amount from any named currency to internal units.
   * e.g. toInternalFrom(750, "GBP") with rate 0.75 → 1000 ₳.
   * Use for values stored in a specific currency (e.g. corp liquidCapital).
   */
  toInternalFrom: (amount: number, fromCurrency: CurrencyCode) => number;
  /**
   * Convert an amount the player typed in their current display currency into
   * a specific target currency (e.g. a share-order limit-price entered in the
   * viewer's display currency but stored server-side in the target corp's
   * liquidCurrencyCode). Round-trips through ₳: displayAmount / displayRate
   * × targetRate. Returns displayAmount unchanged if rates are missing.
   */
  toLocalOf: (displayAmount: number, targetCurrency: CurrencyCode) => number;
  /**
   * Format an internal-unit amount according to the player's display preference.
   * - "internal": shows $X (raw game dollar, no conversion)
   * - "home": converts to player's home currency and formats
   * - "local": converts to nativeCurrencyCode (falls back to home when omitted)
   */
  formatAmount: (internalAmount: number, nativeCurrencyCode?: CurrencyCode) => string;
  /**
   * Like {@link formatAmount} but uses a snapshot FX rate map taken at the time
   * the value was recorded, instead of today's live rates. Use for historical
   * chart points (portfolio snapshots) so each point converts back through the
   * rate that was in effect then — without this, a floating ₳/local rate paints
   * phantom volatility on past turns whose underlying local-currency value was
   * actually unchanged. Falls back to live rates when `snapshotRates` is
   * undefined or empty (pre-fix snapshots).
   */
  formatAmountAtRates: (
    internalAmount: number,
    snapshotRates: Partial<Record<CurrencyCode, number>> | undefined,
    nativeCurrencyCode?: CurrencyCode
  ) => string;
  /**
   * Like {@link formatAmountAtRates} but returns the raw display value plus
   * symbol — for chart code that needs both the numeric value (Y-axis scale)
   * and a label without re-formatting. Falls back to live rates when
   * `snapshotRates` is missing.
   */
  resolveDisplayAt: (
    internalAmount: number,
    snapshotRates: Partial<Record<CurrencyCode, number>> | undefined,
    nativeCurrencyCode?: CurrencyCode
  ) => { value: number; symbol: string };
  /**
   * Like formatAmount but uses {@link formatCurrencyCompactChip} after conversion — matches
   * status bar / profile fund strip precision (two decimals in the millions tier).
   */
  formatAmountChip: (internalAmount: number, nativeCurrencyCode?: CurrencyCode) => string;
  /**
   * Force-format an internal-unit amount in a specific currency, ignoring the
   * viewer's `displayCurrencyPreference`. Use this for economy-anchored
   * quantities like total sector market size, where the number represents the
   * underlying state economy (not the viewer's wallet) and should not drift
   * turn-over-turn with forex rate changes on the viewer's preferred currency.
   */
  formatAmountIn: (internalAmount: number, currencyCode: CurrencyCode) => string;
  /** Chip-precision variant of {@link formatAmountIn}. */
  formatAmountChipIn: (internalAmount: number, currencyCode: CurrencyCode) => string;
  /** The symbol for the player's current display mode ("₳" in internal, "£"/"$"/"¥" otherwise). */
  inputSymbol: string;
  /** Current display preference. */
  displayCurrencyPreference: DisplayCurrencyPreference;
  /** Save a new preference (optimistic update + persists to server). */
  setDisplayCurrencyPreference: (pref: DisplayCurrencyPreference) => void;
  /**
   * Format a share price (2-decimal precision) in the player's preferred currency.
   * Accepts an internal-unit amount and optional native currency code for "local" mode.
   */
  formatPrice: (internalAmount: number, nativeCurrencyCode?: CurrencyCode) => string;
  /**
   * Format a full currency amount (no abbreviation, no decimals) in the player's preferred currency.
   * Accepts an internal-unit amount and optional native currency code for "local" mode.
   */
  formatFull: (internalAmount: number, nativeCurrencyCode?: CurrencyCode) => string;
  /**
   * Format an order-book price (4-decimal precision) in the player's preferred currency.
   * Accepts an internal-unit amount and optional native currency code for "local" mode.
   */
  formatPriceOrder: (internalAmount: number, nativeCurrencyCode?: CurrencyCode) => string;
  /** Per-share rate with at least four significant digits (payout and buyout rates). */
  formatPriceFine: (internalAmount: number, nativeCurrencyCode?: CurrencyCode) => string;
  /**
   * Format a share price ALWAYS in the given currency, ignoring the viewer's
   * `displayCurrencyPreference`. Use for shares that trade on a specific
   * exchange (e.g. an NGX-listed corp priced in the naira): a native price of
   * 1,339 must read as its own currency, not collapse to "$0.00" when the
   * viewer's preference converts a weak-currency price into USD or the anchor.
   */
  formatPriceIn: (internalAmount: number, currencyCode: CurrencyCode) => string;
  /**
   * Format a share price that is already in its listing currency, with no
   * forex conversion. The one quote every equity surface prints, so the
   * corporation header, tape, stocks table and status bar agree. Falls back to
   * {@link formatPrice} (anchor input) when the listing currency is unknown.
   */
  formatListingPrice: (localPrice: number, listingCurrencyCode?: CurrencyCode | null) => string;
  /** True while exchange rates are still loading. */
  ratesLoading: boolean;
  /**
   * Calibration rates (local per internal unit) from DB `baseRate`, parallel to live `rates`.
   * Null when forex is off or rates have not loaded.
   */
  baseRates: RateMap | null;
  /** Live rates map (same keys as `/api/forex/rates`). Null when forex is off or not yet loaded. */
  forexRates: RateMap | null;
  /** Source-authority spread settings used for purchase estimates. */
  forexSpreadStrengths?: RateMap | null;
  /** True when the multi-currency system is enabled for the viewing player. */
  forexEnabled: boolean;
}

const CurrencyContext = createContext<CurrencyContextValue | null>(null);

const USD_FALLBACK: CurrencyContextValue = {
  countryId: null,
  currencyCode: "USD",
  currencySymbol: "$",
  convert: (x) => x,
  convertFrom: (x) => x,
  toInternal: (x) => x,
  toDisplay: (x) => x,
  toInternalFrom: (x) => x,
  toLocalOf: (x) => x,
  formatAmount: (x) => formatFundsCompact(x, "₳"),
  formatAmountAtRates: (x) => formatFundsCompact(x, "₳"),
  resolveDisplayAt: (x) => ({ value: x, symbol: "₳" }),
  formatAmountChip: (x) => formatCurrencyCompactChip(x, "₳"),
  formatAmountIn: (x) => formatFundsCompact(x, "₳"),
  formatAmountChipIn: (x) => formatCurrencyCompactChip(x, "₳"),
  inputSymbol: "₳",
  displayCurrencyPreference: "internal",
  setDisplayCurrencyPreference: () => {},
  formatPrice: (x) => formatSharePrice(x, "₳"),
  formatFull: (x) => formatCurrencyFull(x, "₳"),
  formatPriceOrder: (x) => formatSharePriceOrder(x, "₳"),
  formatPriceFine: (x) => formatSharePriceFine(x, "₳"),
  formatPriceIn: (x) => formatSharePrice(x, "₳"),
  formatListingPrice: (x) => formatSharePrice(x, "₳"),
  ratesLoading: false,
  baseRates: null,
  forexRates: null,
  forexEnabled: false,
};

export function CurrencyProvider({
  children,
  baselineRates,
  initialWorldFlags,
  enableLiveWorldFlags = true,
}: {
  children: ReactNode;
  /**
   * Era baseline local-units-per-anchor by currency, built server-side from the
   * country client configs. Used only when live forex rates are unavailable.
   */
  baselineRates?: RateMap;
  initialWorldFlags?: WorldFlagsPayload;
  enableLiveWorldFlags?: boolean;
}) {
  const seed = useMemo(
    () => ({ initialFlags: initialWorldFlags, enabled: enableLiveWorldFlags }),
    [initialWorldFlags, enableLiveWorldFlags]
  );
  return (
    <WorldFlagsSeedProvider value={seed}>
      <CurrencyProviderInner baselineRates={baselineRates}>{children}</CurrencyProviderInner>
    </WorldFlagsSeedProvider>
  );
}

function CurrencyProviderInner({
  children,
  baselineRates,
}: {
  children: ReactNode;
  baselineRates?: RateMap;
}) {
  const { user, navData } = useAuthMe();
  const worldFlags = useWorldFlags();
  const [ratesState, dispatchRates] = useReducer(ratesReducer, {
    data: null,
    baseRates: null,
    spreadStrengths: null,
    loading: false,
  });
  // Local override set when the player manually changes preference mid-session.
  // Falls back to server-persisted value from auth/me so no sync effect is needed.
  const [prefOverride, setPrefOverride] = useState<DisplayCurrencyPreference | null>(null);

  const forexEnabled = user?.forexEnabled === true;
  const countryId =
    user?.imperialCharacter?.countryId ??
    user?.character?.countryId ??
    navData?.characterCountryId ??
    null;
  const currencyCode: CurrencyCode = countryId
    ? (getSeedCurrencyCode(countryId as CountryId, worldFlags.preset) ?? "USD")
    : "USD";
  const currencySymbol =
    getEraAwareCurrencySymbol(
      currencyCode,
      worldFlags.preset,
      worldFlags.eurozoneEnabled,
      countryId ?? undefined
    ) ?? "$";

  // Derive preference: local override wins; otherwise use server-persisted value.
  const rawServerPref =
    user?.imperialCharacter?.displayCurrencyPreference ??
    user?.character?.displayCurrencyPreference;
  const VALID_PREFS: readonly DisplayCurrencyPreference[] = [
    "local",
    "home",
    "internal",
    "CAD",
    ...FOREX_ACTIVE_CURRENCIES,
  ];
  const serverPref: DisplayCurrencyPreference =
    rawServerPref && VALID_PREFS.includes(rawServerPref as DisplayCurrencyPreference)
      ? (rawServerPref as DisplayCurrencyPreference)
      : forexEnabled
        ? "local"
        : "internal";
  const displayCurrencyPreference = prefOverride ?? serverPref;

  // Derive effective rates — treat as null when forex is disabled so callers
  // don't need to know about the flag.
  const effectiveRates = forexEnabled ? ratesState.data : null;
  const effectiveBaseRates = forexEnabled ? ratesState.baseRates : null;

  const refreshRates = useCallback(() => {
    if (!forexEnabled) return;
    dispatchRates({ type: "FETCH_START" });
    fetch("/api/forex/rates", { credentials: "same-origin", cache: "no-store" })
      .then((res) => {
        // Only a 403 means forex is off. Any other failure (rate limit, 5xx)
        // keeps the cached rates so prices do not flip to the anchor symbol.
        if (res.status === 403) return null;
        if (!res.ok) throw new Error(`forex rates ${res.status}`);
        return res.json() as Promise<{
          rates: Partial<Record<CurrencyCode, number>>;
          baseRates?: Partial<Record<CurrencyCode, number>>;
          spreadStrengths?: RateMap;
        }>;
      })
      .then((data) => {
        if (data?.rates) {
          dispatchRates({
            type: "FETCH_SUCCESS",
            rates: data.rates,
            baseRates: data.baseRates ?? {},
            spreadStrengths: data.spreadStrengths ?? {},
          });
        } else {
          dispatchRates({ type: "FETCH_DONE" });
        }
      })
      .catch(() => {
        // Preserve cached rates on error rather than reverting to ₳.
        dispatchRates({ type: "FETCH_ERROR" });
      });
  }, [forexEnabled]);

  // Initial load + reload whenever the user toggles forex availability.
  useEffect(() => {
    refreshRates();
  }, [refreshRates]);

  // Refresh conversions after the hourly turn and after market ticks, which
  // run after the half-hour FX step. All consumers share one status poller.
  useGameEvents(
    useCallback(() => {
      refreshRates();
    }, [refreshRates]),
    ["turn_complete", "market_tick"],
    forexEnabled
  );

  // Refresh when the user returns to the tab after a period away. Avoids
  // stale rates surfacing on the first interaction post-idle (the most
  // common path to a forex-related affordability error).
  // Both listeners stay (visibilitychange misses window-focus switches between
  // visible windows; focus misses tab switches in some browsers) but returning
  // to a tab fires BOTH back-to-back, so throttle to one fetch per second.
  const lastFocusRefreshRef = useRef(0);
  useEffect(() => {
    if (!forexEnabled) return;
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      if (now - lastFocusRefreshRef.current < 1_000) return;
      lastFocusRefreshRef.current = now;
      refreshRates();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onVisibility);
    };
  }, [forexEnabled, refreshRates]);

  const convert = useCallback(
    (internalAmount: number): number => {
      if (!forexEnabled) return internalAmount;
      const rate = effectiveRates?.[currencyCode];
      return validDisplayRate(rate) ? internalAmount * rate : Number.NaN;
    },
    [effectiveRates, currencyCode, forexEnabled]
  );

  const quoteDisplay = useCallback(
    (nativeCurrency?: CurrencyCode, snapshotRates?: RateMap) => {
      const rates = effectiveRates ? { ...effectiveRates } : null;
      if (rates && snapshotRates) {
        for (const code of Object.keys(snapshotRates) as CurrencyCode[]) {
          if (validDisplayRate(snapshotRates[code])) rates[code] = snapshotRates[code];
        }
      }
      return displayQuote({
        preference: displayCurrencyPreference,
        homeCurrency: currencyCode,
        nativeCurrency,
        rates,
        baseRates: effectiveBaseRates,
        context: worldFlags,
      });
    },
    [effectiveRates, effectiveBaseRates, displayCurrencyPreference, currencyCode, worldFlags]
  );

  const toDisplay = useCallback(
    (internalAmount: number): number => internalAmount * quoteDisplay().rate,
    [quoteDisplay]
  );

  const toInternal = useCallback(
    (displayAmount: number): number => displayAmount / quoteDisplay().rate,
    [quoteDisplay]
  );

  const toInternalFrom = useCallback(
    (amount: number, fromCurrency: CurrencyCode): number => {
      if (!forexEnabled) return amount;
      const rate = effectiveRates?.[fromCurrency];
      return validDisplayRate(rate) ? amount / rate : Number.NaN;
    },
    [effectiveRates, forexEnabled]
  );

  const toLocalOf = useCallback(
    (displayAmount: number, targetCurrency: CurrencyCode): number => {
      if (!forexEnabled) return displayAmount;
      const sourceRate = quoteDisplay().rate;
      const targetRate = effectiveRates?.[targetCurrency];
      if (!validDisplayRate(sourceRate) || !validDisplayRate(targetRate)) return Number.NaN;
      return (displayAmount / sourceRate) * targetRate;
    },
    [effectiveRates, quoteDisplay, forexEnabled]
  );

  const convertFrom = useCallback(
    (amount: number, fromCurrency: CurrencyCode): number => {
      if (!forexEnabled || fromCurrency === currencyCode) return amount;
      const fromRate = effectiveRates?.[fromCurrency];
      const toRate = effectiveRates?.[currencyCode];
      return validDisplayRate(fromRate) && validDisplayRate(toRate)
        ? (amount / fromRate) * toRate
        : Number.NaN;
    },
    [effectiveRates, currencyCode, forexEnabled]
  );

  const resolveDisplay = useCallback(
    (
      internalAmount: number,
      nativeCurrencyCode?: CurrencyCode
    ): { value: number; symbol: string } => {
      const quote = quoteDisplay(nativeCurrencyCode);
      return { value: internalAmount * quote.rate, symbol: quote.symbol };
    },
    [quoteDisplay]
  );

  const formatAmount = useCallback(
    (internalAmount: number, nativeCurrencyCode?: CurrencyCode): string => {
      const { value, symbol } = resolveDisplay(internalAmount, nativeCurrencyCode);
      return formatFundsCompact(Math.round(value), symbol);
    },
    [resolveDisplay]
  );

  const resolveDisplayAt = useCallback(
    (
      internalAmount: number,
      snapshotRates: RateMap | undefined,
      nativeCurrencyCode?: CurrencyCode
    ): { value: number; symbol: string } => {
      const quote = quoteDisplay(nativeCurrencyCode, snapshotRates);
      return { value: internalAmount * quote.rate, symbol: quote.symbol };
    },
    [quoteDisplay]
  );

  const formatAmountAtRates = useCallback(
    (
      internalAmount: number,
      snapshotRates: Partial<Record<CurrencyCode, number>> | undefined,
      nativeCurrencyCode?: CurrencyCode
    ): string => {
      const { value, symbol } = resolveDisplayAt(internalAmount, snapshotRates, nativeCurrencyCode);
      return formatFundsCompact(Math.round(value), symbol);
    },
    [resolveDisplayAt]
  );

  const formatAmountChip = useCallback(
    (internalAmount: number, nativeCurrencyCode?: CurrencyCode): string => {
      const { value, symbol } = resolveDisplay(internalAmount, nativeCurrencyCode);
      return formatCurrencyCompactChip(value, symbol);
    },
    [resolveDisplay]
  );

  const formatAmountInFn = useCallback(
    (internalAmount: number, currencyCode: CurrencyCode): string => {
      const { value, symbol } = resolveForcedDisplay(
        internalAmount,
        currencyCode,
        effectiveRates,
        worldFlags.preset,
        worldFlags.eurozoneEnabled,
        baselineRates
      );
      return formatFundsCompact(Math.round(value), symbol);
    },
    [effectiveRates, worldFlags.preset, worldFlags.eurozoneEnabled, baselineRates]
  );

  const formatAmountChipInFn = useCallback(
    (internalAmount: number, currencyCode: CurrencyCode): string => {
      const { value, symbol } = resolveForcedDisplay(
        internalAmount,
        currencyCode,
        effectiveRates,
        worldFlags.preset,
        worldFlags.eurozoneEnabled,
        baselineRates
      );
      return formatCurrencyCompactChip(value, symbol);
    },
    [effectiveRates, worldFlags.preset, worldFlags.eurozoneEnabled, baselineRates]
  );

  const formatPriceFn = useCallback(
    (internalAmount: number, nativeCurrencyCode?: CurrencyCode): string => {
      const { value, symbol } = resolveDisplay(internalAmount, nativeCurrencyCode);
      return formatSharePrice(value, symbol);
    },
    [resolveDisplay]
  );

  const formatPriceInFn = useCallback(
    (internalAmount: number, currencyCode: CurrencyCode): string => {
      const { value, symbol } = resolveForcedDisplay(
        internalAmount,
        currencyCode,
        effectiveRates,
        worldFlags.preset,
        worldFlags.eurozoneEnabled,
        baselineRates
      );
      return formatSharePrice(value, symbol);
    },
    [effectiveRates, worldFlags.preset, worldFlags.eurozoneEnabled, baselineRates]
  );

  const formatListingPriceFn = useCallback(
    (localPrice: number, listingCurrencyCode?: CurrencyCode | null): string =>
      listingCurrencyCode
        ? formatListingQuote(
            localPrice,
            listingCurrencyCode,
            worldFlags.preset,
            worldFlags.eurozoneEnabled
          )
        : formatPriceFn(localPrice),
    [formatPriceFn, worldFlags.preset, worldFlags.eurozoneEnabled]
  );

  const formatFullFn = useCallback(
    (internalAmount: number, nativeCurrencyCode?: CurrencyCode): string => {
      const { value, symbol } = resolveDisplay(internalAmount, nativeCurrencyCode);
      return formatCurrencyFull(Math.round(value), symbol);
    },
    [resolveDisplay]
  );

  const formatPriceOrderFn = useCallback(
    (internalAmount: number, nativeCurrencyCode?: CurrencyCode): string => {
      const { value, symbol } = resolveDisplay(internalAmount, nativeCurrencyCode);
      return formatSharePriceOrder(value, symbol);
    },
    [resolveDisplay]
  );

  const formatPriceFineFn = useCallback(
    (internalAmount: number, nativeCurrencyCode?: CurrencyCode): string => {
      const { value, symbol } = resolveDisplay(internalAmount, nativeCurrencyCode);
      return formatSharePriceFine(value, symbol);
    },
    [resolveDisplay]
  );

  const setDisplayCurrencyPreference = useCallback((pref: DisplayCurrencyPreference) => {
    setPrefOverride(pref);
    // Persist to server (fire-and-forget; optimistic update already applied above)
    fetch("/api/settings/display-currency", {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ displayCurrencyPreference: pref }),
    }).catch((err) => {
      // Non-critical — preference will re-sync on next page load
      console.debug("display-currency preference sync failed", err);
    });
  }, []);

  // Memoized: ~111 useCurrency consumers subscribe to this value. Without the
  // memo every provider re-render (auth updates, world-flag loads, parent
  // renders) minted a fresh object and re-rendered all of them.
  const value = useMemo<CurrencyContextValue>(
    () => ({
      countryId: (countryId as CountryId | null) ?? null,
      currencyCode,
      currencySymbol,
      convert,
      convertFrom,
      toInternal,
      toDisplay,
      toInternalFrom,
      toLocalOf,
      formatAmount,
      formatAmountAtRates,
      resolveDisplayAt,
      formatAmountChip,
      formatAmountIn: formatAmountInFn,
      formatAmountChipIn: formatAmountChipInFn,
      inputSymbol: quoteDisplay().symbol,
      displayCurrencyPreference,
      setDisplayCurrencyPreference,
      formatPrice: formatPriceFn,
      formatPriceIn: formatPriceInFn,
      formatListingPrice: formatListingPriceFn,
      formatFull: formatFullFn,
      formatPriceOrder: formatPriceOrderFn,
      formatPriceFine: formatPriceFineFn,
      ratesLoading: ratesState.loading,
      baseRates: effectiveBaseRates,
      forexRates: effectiveRates,
      forexSpreadStrengths: forexEnabled ? ratesState.spreadStrengths : null,
      forexEnabled,
    }),
    [
      countryId,
      currencyCode,
      currencySymbol,
      convert,
      convertFrom,
      toInternal,
      toDisplay,
      toInternalFrom,
      toLocalOf,
      formatAmount,
      formatAmountAtRates,
      resolveDisplayAt,
      formatAmountChip,
      formatAmountInFn,
      formatAmountChipInFn,
      displayCurrencyPreference,
      setDisplayCurrencyPreference,
      formatPriceFn,
      formatPriceInFn,
      formatListingPriceFn,
      formatFullFn,
      formatPriceOrderFn,
      formatPriceFineFn,
      ratesState.loading,
      ratesState.spreadStrengths,
      effectiveBaseRates,
      effectiveRates,
      forexEnabled,
      quoteDisplay,
    ]
  );

  return <CurrencyContext.Provider value={value}>{children}</CurrencyContext.Provider>;
}

/**
 * Access the viewing player's home currency, conversion helpers, and display preference.
 * Falls back gracefully to USD/internal when used outside CurrencyProvider (e.g. in tests).
 */
export function useCurrency(): CurrencyContextValue {
  const ctx = useContext(CurrencyContext);
  return ctx ?? USD_FALLBACK;
}
