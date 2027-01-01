"use client";
import { createPortal } from "react-dom";
import { renderExpandMarketModalView } from "./ExpandMarketModal.view";

import { useBodyScrollLock } from "@/components/ui/useBodyScrollLock";

import { useTranslations } from "next-intl";

import { apiErrorText } from "@/lib/errors/catalog";
import { useState, useEffect, useRef, useCallback } from "react";

import { useRouter } from "next/navigation";
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporationsClient";
import { useCurrency } from "@/contexts/CurrencyContext";
import { useToast } from "@/contexts/ToastContext";
import { useLocalCurrency } from "@/hooks/useLocalCurrency";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import { getSeedCurrencyCode } from "@/lib/currency/rules/seedCurrencyCode";
import { useWorldFlags } from "@/hooks/useWorldFlags";
import { type CurrencyCode } from "@/lib/constants/currencyCodes";
import { type CountryId } from "@/lib/constants/countriesCore";

import { plantsOfRoom } from "./plantsPresentation";

/** Big-number form of room to build: whole plants, "<1" for a sliver, "0" for none. */
function roomPlantsFigure(
  units: number | null | undefined,
  sectorType: string,
  unknown: string
): string {
  if (units == null || !Number.isFinite(units)) return unknown;
  if (units <= 0) return "0";
  const plants = plantsOfRoom(units, { sectorType });
  return plants >= 1 ? plants.toLocaleString("en-US") : "<1";
}
import { facilityVocabulary } from "@/lib/constants/facilityVocabulary";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";
import { useDialogA11y } from "@/components/ui/useDialogA11y";

interface Competitor {
  corpId: string;
  name: string;
  sequentialId: number | null;
  logoUrl: string | null;
  brandColor: string | null;
  revenue: number;
}

interface Suggestion {
  stateId: string;
  stateName: string;
  countryId: string;
  canAfford: boolean;
  ownedSectorId: string | null;
  competitors: Competitor[];
  totalCompetitorRevenue: number;
  /** Plants tier: what the starter plant costs to build HERE (₳). */
  starterBuildCostAnchor?: number | null;
  /** Plants tier: entry fee + starter build, the all-in price (₳). */
  foundingTotalAnchor?: number | null;
  /**
   * Plants tier: the founding command's verdict for this market right now,
   * computed server-side from the same rules the command enforces.
   */
  entry?: { canEnter: boolean; reason: EntryBlockReason | null; message: string | null } | null;
  /** Plants tier: room to build here, capacity units per day. */
  roomToBuildUnits?: number | null;
  /** Plants tier: "country" when that room is one figure shared by the country. */
  roomScope?: "state" | "country" | null;
  buildDemand?: import("@/lib/corporations/rules/fundedBuildDemand").BuildDemandRow[];
  buildDemandTurn?: number;
  /**
   * Plants tier: the state's hiring pool. `jobseekers` counts residents
   * without a corporate or background job, the pool a new plant hires from,
   * not the whole labour force.
   */
  labour?: {
    jobseekers: number | null;
    labourForce: number | null;
    labourDemand: number | null;
    tightness: number | null;
  } | null;
}

type EntryBlockReason =
  | "actions_paused"
  | "player_control_required"
  | "command_economy"
  | "already_operating"
  | "retail_paused"
  | "insufficient_capital";

/** Short row label for why a market cannot be entered now. */
const ENTRY_BLOCK_LABEL: Record<EntryBlockReason, string> = {
  actions_paused: "Actions paused",
  player_control_required: "Resume control first",
  command_economy: "State-run market",
  already_operating: "You operate here",
  retail_paused: "Retail paused",
  insufficient_capital: "Not enough cash",
};

/** Whether a plants row can be founded now. Older payloads fall back to cash only. */
function canEnterNow(s: Suggestion): boolean {
  return s.entry ? s.entry.canEnter : s.canAfford;
}

/** Plants-tier founding terms that do not vary by state. */
interface FoundingQuote {
  /** Capacity the starter plant delivers, output units per day. */
  starterUnits: number;
  /** Entry fee: land, permits, licences (₳). */
  foundingFeeAnchor: number;
  /** Turns until the starter plant comes online. */
  foundingBuildTurns: number;
  /** Crew the starter plant wants at full staffing, the jobs it creates. */
  starterWorkers: number | null;
}

interface StrategyOption {
  id: string;
  name: string;
  description: string;
  locked: boolean;
  reason: string | null;
}
interface StrategyQuote {
  starterUnits: number;
  starterBuildLocal: number;
  entryFeeLocal: number;
  fxSpreadLocal: number;
  totalCostLocal: number;
  buildTurns: number;
  affordable: boolean;
  strategies: StrategyOption[];
  /** Crew the starter plant wants under the quoted strategy, when known. */
  starterWorkers?: number | null;
}

interface ExpandMarketModalProps {
  corpId: string;
  primaryType: OperatingSectorType;
  secondaryType?: OperatingSectorType | null;
  liquidCapital: number;
  onClose: () => void;
  /**
   * Plants tier: entering a market means BUILDING your first plant there, so
   * the picker ranks on untapped demand and the detail card quotes the real
   * founding charge instead of a split cost.
   */
  plantsMode?: boolean;
  /** Deep-link: skip type pick and open suggestions for this sector type. */
  initialSectorType?: OperatingSectorType;
  /** Deep-link: focus this state once suggestions load. */
  initialStateId?: string;
}

type Step = "selectType" | "suggestions";
function buildSuggestionsUrl(
  corpId: string,
  type: OperatingSectorType,
  mode: SuggestionMode,
  countries: Set<string>,
  ownership: OwnershipFilter,
  pinStateId?: string,
  onlyStateId?: string
): string {
  const sortedCountries = [...countries].sort();
  const countryParam =
    sortedCountries.length > 0 ? `&country=${encodeURIComponent(sortedCountries.join(","))}` : "";
  const ownershipParam = ownership !== "all" ? `&ownership=${ownership}` : "";
  const stateParam = onlyStateId
    ? `&onlyState=${encodeURIComponent(onlyStateId)}`
    : pinStateId
      ? `&state=${encodeURIComponent(pinStateId)}`
      : "";
  return `/api/corporations/${corpId}/expand-suggestions?sectorType=${encodeURIComponent(type)}&mode=${mode}${countryParam}${ownershipParam}${stateParam}`;
}

export type SuggestionMode = "unowned" | "playerCorp";
export type OwnershipFilter = "all" | "owned" | "unowned";

const OWNERSHIP_OPTIONS: { value: OwnershipFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "unowned", label: "New markets" },
  { value: "owned", label: "Already in" },
];

function useExpandMarketModalContext({
  corpId,
  primaryType,
  secondaryType,
  liquidCapital,
  onClose,
  plantsMode = false,
  initialSectorType,
  initialStateId,
}: ExpandMarketModalProps) {
  const t = useTranslations("corporations.sectorInvestment");
  const { dialogProps, titleId } = useDialogA11y(onClose);
  useBodyScrollLock();
  const resolveCountryName = useCountryDisplayName();
  const { formatAmount } = useCurrency();
  const [liquidCurrencyCode, setLiquidCurrencyCode] = useState<CurrencyCode | null>(null);
  const treasuryMoney = useLocalCurrency(liquidCurrencyCode ?? undefined);
  const router = useRouter();
  const { showToast } = useToast();
  // Any sector type is buildable, so honor an incoming type in either mode and
  // fall back to the corp's primary type when none is supplied.
  const startType = initialSectorType ?? primaryType;
  const [step, setStep] = useState<Step>(
    plantsMode || initialSectorType ? "suggestions" : "selectType"
  );
  const [selectedType, setSelectedType] = useState<OperatingSectorType>(startType);
  const [suggestionMode, setSuggestionMode] = useState<SuggestionMode>("unowned");
  const [ownershipFilter, setOwnershipFilter] = useState<OwnershipFilter>(
    plantsMode && !initialStateId ? "unowned" : "all"
  );
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [fetchedLiquidCapital, setFetchedLiquidCapital] = useState<number>(liquidCapital);
  const [loadingSuggestions, setLoadingSuggestions] = useState(
    plantsMode || Boolean(initialSectorType)
  );
  const [suggestionError, setSuggestionError] = useState("");
  const [selectedIndex, setActiveIndex] = useState<number | null>(null);
  // Multi-select country filter. Empty = all countries (global top markets).
  // Selecting one or more re-queries the server for the top markets WITHIN those
  // countries, so options outside the global top-N are revealed.
  const [countryFilters, setCountryFilters] = useState<Set<string>>(new Set());
  // Every country with a market in this sector — comes from the API (NOT just
  // the countries in the current top-N), so all of them are selectable.
  const [availableCountries, setAvailableCountries] = useState<{ id: string; name: string }[]>([]);
  const [foundingQuote, setFoundingQuote] = useState<FoundingQuote | null>(null);
  const [countrySharedDemand, setCountrySharedDemand] = useState(false);
  const [countryDemandEstimates, setCountryDemandEstimates] = useState<Record<string, number>>({});
  // Two-step under plants: pick the market, then read the terms and confirm.
  // Founding now spends real money on a plant that takes turns to arrive, so
  // it should not be one click away from a list.
  const [confirming, setConfirming] = useState(false);
  const [selectedStrategy, setSelectedStrategy] = useState("");
  const [strategyOptions, setStrategyOptions] = useState<StrategyOption[]>([]);
  const [strategyQuote, setStrategyQuote] = useState<StrategyQuote | null>(null);
  const [strategyLoading, setStrategyLoading] = useState(false);
  const [foundingBusy, setFoundingBusy] = useState(false);
  const [foundingError, setFoundingError] = useState("");
  const [directState, setDirectState] = useState(plantsMode ? initialStateId : undefined);
  const suggestionRequest = useRef<AbortController | null>(null);
  const suggestionsCache = useRef(new Map<string, Record<string, unknown>>());
  useEffect(() => () => suggestionRequest.current?.abort(), []);

  const applySuggestionsPayload = useCallback(
    function (data: Record<string, unknown>, pinStateId?: string, onlyStateId?: string) {
      const nextSuggestions: Suggestion[] = (data.suggestions as Suggestion[]) ?? [];
      const requestedState = onlyStateId || pinStateId;
      const index = nextSuggestions.findIndex((s) => s.stateId === requestedState);
      setActiveIndex(index < 0 ? null : index);
      setSuggestions(nextSuggestions);
      setCountrySharedDemand(data.countrySharedDemand === true);
      setCountryDemandEstimates(
        Object.fromEntries(
          (
            (data.countryDemandEstimates as {
              countryId: string;
              roomToBuildUnits: number;
            }[]) ?? []
          ).map(({ countryId, roomToBuildUnits }) => [countryId, roomToBuildUnits])
        )
      );
      setAvailableCountries(
        ((data.availableCountries as string[]) ?? [])
          .map((id) => ({ id, name: resolveCountryName(id as CountryId) }))
          .sort((a, b) => a.name.localeCompare(b.name))
      );
      if (typeof data.liquidCapitalLocal === "number") {
        setFetchedLiquidCapital(data.liquidCapitalLocal);
      }
      setLiquidCurrencyCode((data.liquidCurrencyCode as CurrencyCode | null) ?? null);
      setFoundingQuote(
        typeof data.starterUnits === "number"
          ? {
              starterUnits: data.starterUnits as number,
              foundingFeeAnchor: (data.foundingFeeAnchor as number) ?? 0,
              foundingBuildTurns: (data.foundingBuildTurns as number) ?? 0,
              starterWorkers: (data.starterWorkers as number | null) ?? null,
            }
          : null
      );
      const target = nextSuggestions[index];
      const canReview =
        target &&
        !target.ownedSectorId &&
        (!target.entry || target.entry.canEnter || target.entry.reason === "insufficient_capital");
      setConfirming(Boolean(onlyStateId && canReview));
      setSelectedStrategy("");
      setStep("suggestions");
    },
    [resolveCountryName]
  );

  const fetchSuggestions = useCallback(
    async function (
      type: OperatingSectorType,
      mode: SuggestionMode,
      countries: Set<string>,
      ownership: OwnershipFilter,
      pinStateId?: string,
      onlyStateId?: string
    ) {
      suggestionRequest.current?.abort();
      const requestUrl = buildSuggestionsUrl(
        corpId,
        type,
        mode,
        countries,
        ownership,
        pinStateId,
        onlyStateId
      );
      const cached = suggestionsCache.current.get(requestUrl);
      if (cached) {
        applySuggestionsPayload(cached, pinStateId, onlyStateId);
        setSuggestionError("");
        setLoadingSuggestions(false);
        return;
      }

      const request = new AbortController();
      suggestionRequest.current = request;

      return fetch(requestUrl, { signal: request.signal })
        .then(async (res) => {
          const data = (await res.json()) as Record<string, unknown>;
          if (request.signal.aborted) return;
          if (!res.ok) {
            setSuggestionError(apiErrorText(data, "Failed to load suggestions"));
            return;
          }
          suggestionsCache.current.set(requestUrl, data);
          applySuggestionsPayload(data, pinStateId, onlyStateId);
        })
        .catch(() => {
          if (!request.signal.aborted) setSuggestionError("Network error");
        })
        .finally(() => {
          if (!request.signal.aborted) setLoadingSuggestions(false);
        });
    },
    [corpId, applySuggestionsPayload]
  );

  function handleFetchSuggestions(...args: Parameters<typeof fetchSuggestions>) {
    const requestUrl = buildSuggestionsUrl(corpId, ...args);
    const hasCacheHit = suggestionsCache.current.has(requestUrl);
    if (!hasCacheHit) {
      setLoadingSuggestions(true);
      setSuggestions([]);
      setConfirming(false);
    }
    setSuggestionError("");
    return fetchSuggestions(...args);
  }

  // Plants mode opens on the ranked market list because the buildable type is
  // already known. A state-board deep link also pins its originating state into
  // the top-N (Maryland is not necessarily a global top market).
  useEffect(() => {
    if (!plantsMode && !initialSectorType) return;
    const type = startType;
    const ownership = plantsMode && !initialStateId ? "unowned" : "all";
    void fetchSuggestions(
      type,
      "unowned",
      new Set(),
      ownership,
      plantsMode ? undefined : initialStateId,
      plantsMode ? initialStateId : undefined
    );
  }, [plantsMode, initialSectorType, startType, initialStateId, fetchSuggestions]);

  function selectDirectState(stateId: string) {
    setDirectState(stateId);
    setSuggestions([]);
    setConfirming(false);
    void handleFetchSuggestions(selectedType, "unowned", new Set(), "all", undefined, stateId);
  }

  function backToMarketList() {
    setConfirming(false);
    if (!directState) return;
    setDirectState(undefined);
    setSuggestions([]);
    void handleFetchSuggestions(selectedType, suggestionMode, countryFilters, ownershipFilter);
  }

  // Toggling a country re-queries the server (top markets within the new
  // selection) rather than filtering the already-fetched top-N client-side.
  const toggleCountry = (id: string) => {
    const next = new Set(countryFilters);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setCountryFilters(next);
    void handleFetchSuggestions(selectedType, suggestionMode, next, ownershipFilter);
  };

  const clearCountryFilter = () => {
    if (countryFilters.size === 0) return;
    setCountryFilters(new Set());
    void handleFetchSuggestions(selectedType, suggestionMode, new Set(), ownershipFilter);
  };

  const selectCountry = (id: string) => {
    const next = id ? new Set([id]) : new Set<string>();
    setCountryFilters(next);
    void handleFetchSuggestions(selectedType, suggestionMode, next, ownershipFilter);
  };

  const selectPlantSectorType = (type: OperatingSectorType) => {
    if (type === selectedType) return;
    setSelectedType(type);
    setDirectState(undefined);
    setSuggestionMode("unowned");
    setOwnershipFilter("unowned");
    setCountryFilters(new Set());
    void handleFetchSuggestions(type, "unowned", new Set(), "unowned");
  };

  async function handleModeSwitch(newMode: SuggestionMode) {
    setDirectState(undefined);
    setSuggestionMode(newMode);
    setCountryFilters(new Set());
    await handleFetchSuggestions(selectedType, newMode, new Set(), ownershipFilter);
  }

  // Ownership re-queries the server so the filter applies before the top-N
  // slice (owned/new markets outside the global top-N still surface). Country
  // selection is preserved across the switch.
  async function handleOwnershipSwitch(next: OwnershipFilter) {
    if (next === ownershipFilter) return;
    setDirectState(undefined);
    setOwnershipFilter(next);
    await handleFetchSuggestions(selectedType, suggestionMode, countryFilters, next);
  }

  // Room to build: the same figure the state board shows for this market.
  const roomFor = (s: Suggestion): number | null =>
    s.buildDemand
      ? (s.roomToBuildUnits ?? null)
      : (s.roomToBuildUnits ??
        (countrySharedDemand ? countryDemandEstimates[s.countryId] : undefined) ??
        null);
  const bestFitIndex =
    plantsMode && suggestionMode === "unowned"
      ? suggestions.findIndex((s) => {
          const room = roomFor(s);
          return (
            canEnterNow(s) &&
            !s.ownedSectorId &&
            room != null &&
            Number.isFinite(room) &&
            room > 0 &&
            room >= (foundingQuote?.starterUnits ?? 0)
          );
        })
      : -1;
  const activeIndex = selectedIndex ?? (plantsMode ? bestFitIndex : 0);
  const activeSuggestion = suggestions[activeIndex] ?? null;
  const activeDemandUnits = activeSuggestion ? roomFor(activeSuggestion) : null;
  const activeStateId = activeSuggestion?.stateId;
  const canPreview = Boolean(
    plantsMode &&
    confirming &&
    activeStateId &&
    !activeSuggestion?.ownedSectorId &&
    !(
      activeSuggestion?.entry &&
      !activeSuggestion.entry.canEnter &&
      activeSuggestion.entry.reason !== "insufficient_capital"
    )
  );
  useEffect(() => {
    if (!canPreview || !activeStateId) return;
    let cancelled = false;
    setStrategyQuote(null);
    setStrategyLoading(true);
    setFoundingError("");
    void fetch(`/api/corporations/${corpId}/sectors`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        stateId: activeStateId,
        sectorType: selectedType,
        preview: true,
        ...(selectedStrategy ? { strategyId: selectedStrategy } : {}),
      }),
    })
      .then(async (response) => {
        const body = await response.json();
        if (cancelled) return;
        if (!response.ok) {
          setFoundingError(apiErrorText(body, "Could not quote this strategy."));
          return;
        }
        setStrategyOptions(body.strategies ?? []);
        setStrategyQuote(body);
      })
      .catch(() => {
        if (!cancelled) setFoundingError("Network error loading the quote.");
      })
      .finally(() => {
        if (!cancelled) setStrategyLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [canPreview, activeStateId, selectedType, selectedStrategy, corpId]);
  const activeCanEnter = activeSuggestion ? canEnterNow(activeSuggestion) : false;
  const activeBlockMessage =
    activeSuggestion && !activeCanEnter
      ? (activeSuggestion.entry?.message ??
        "You do not have enough cash for the entry fee and first plant. Add capital or pick a cheaper sector.")
      : null;
  const selectedFacility = facilityVocabulary(selectedType);
  const selectedFacilityAction =
    selectedFacility.buildVerb.charAt(0).toUpperCase() + selectedFacility.buildVerb.slice(1);
  const worldFlags = useWorldFlags();
  const activeMarketCurrency = activeSuggestion
    ? getSeedCurrencyCode(activeSuggestion.countryId as CountryId, worldFlags.preset)
    : "USD";
  const formatMarketAmount = (amount: number, currencyCode: CurrencyCode = activeMarketCurrency) =>
    formatAmount(amount, currencyCode);
  // Cash is held and shown in the company's own currency, the same figure as the Overview.
  const formatTreasuryAmount = (amountLocal: number) => treasuryMoney.fmtAmount(amountLocal);
  const marketCurrencyTitle = `Forex-normalized market revenue. Local display mode shows ${activeMarketCurrency}, the target state's home currency; other display modes convert from the same underlying value.`;

  async function handleFoundFirstPlant() {
    if (!activeSuggestion || !strategyQuote?.affordable || strategyLoading) return;
    setFoundingBusy(true);
    setFoundingError("");
    try {
      const res = await fetch(`/api/corporations/${corpId}/sectors`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stateId: activeSuggestion.stateId,
          sectorType: selectedType,
          ...(selectedStrategy ? { strategyId: selectedStrategy } : {}),
          maximumCostLocal: strategyQuote.totalCostLocal,
        }),
      });
      const data = (await res.json()) as { error?: string; sectorId?: string };
      if (!res.ok) {
        setFoundingError(apiErrorText(data, "Could not start this plant"));
        return;
      }
      suggestionsCache.current.clear();
      showToast("Construction started.", "success");
      onClose();
      if (data.sectorId) {
        router.push(`/corporation/${corpId}/sector/${data.sectorId}`);
      } else {
        router.push(`/corporation/${corpId}?tab=sectors`);
      }
    } catch {
      setFoundingError("Network error");
    } finally {
      setFoundingBusy(false);
    }
  }

  // Any sector type is buildable. Primary and secondary are listed first and
  // badged; the rest carry the off-type margin penalty but are not gated out.
  const orderedTypes: OperatingSectorType[] = [
    primaryType,
    ...(secondaryType ? [secondaryType] : []),
    ...OPERATING_SECTOR_TYPES.filter((t) => t !== primaryType && t !== secondaryType),
  ];
  return {
    kind: "context" as const,
    context: {
      ENTRY_BLOCK_LABEL,
      OWNERSHIP_OPTIONS,
      activeBlockMessage,
      activeCanEnter,
      activeDemandUnits,
      activeIndex,
      bestFitIndex,
      activeSuggestion,
      availableCountries,
      canEnterNow,
      clearCountryFilter,
      confirming,
      corpId,
      countryFilters,
      countrySharedDemand,
      dialogProps,
      directState,
      backToMarketList,
      selectDirectState,
      fetchedLiquidCapital,
      formatMarketAmount,
      formatTreasuryAmount,
      foundingBusy,
      foundingError,
      foundingQuote,
      strategyOptions,
      strategyQuote,
      strategyLoading,
      selectedStrategy,
      changeStrategy: (value: string) => {
        setStrategyQuote(null);
        setSelectedStrategy(value);
      },
      handleFetchSuggestions,
      handleFoundFirstPlant,
      handleModeSwitch,
      handleOwnershipSwitch,
      loadingSuggestions,
      marketCurrencyTitle,
      onClose,
      orderedTypes,
      ownershipFilter,
      plantsMode,
      primaryType,
      resolveCountryName,
      roomFor,
      roomPlantsFigure,
      secondaryType,
      selectCountry,
      selectPlantSectorType,
      selectedFacilityAction,
      selectedType,
      setActiveIndex,
      setConfirming,
      setCountryFilters,
      setSelectedType,
      setStep,
      step,
      suggestionError,
      suggestionMode,
      suggestions,
      t,
      titleId,
      toggleCountry,
    },
  };
}
export type ExpandMarketModalViewContext = Extract<
  ReturnType<typeof useExpandMarketModalContext>,
  { kind: "context" }
>["context"];

export default function ExpandMarketModal(...args: Parameters<typeof useExpandMarketModalContext>) {
  const result = useExpandMarketModalContext(...args);
  if (typeof document === "undefined") return null;
  return createPortal(renderExpandMarketModalView(result.context), document.body);
}
