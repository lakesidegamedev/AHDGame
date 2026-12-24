"use client";

import { SectorCrisisEffects } from "@/components/crises/SectorCrisisEffects";
import { plantSizeForSector } from "@/lib/constants/facilityQuantum";
import { abandonSectorRequest } from "@/lib/corporations/abandonSectorClient";
import { useEffect, useCallback, useState } from "react";
import dynamic from "next/dynamic";
import { trackAction } from "@/lib/observability/actionBreadcrumb";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { PARENT_DIRECTED_STRATEGY_PROTECTION_TURNS } from "@/lib/constants/sectorStrategyTypes";
import { Button, Skeleton } from "@/components/ui";
import BackButton from "@/components/BackButton";
import { getExchangeForCountry } from "@/lib/stockExchange/rules/exchangeRegistry";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { regionApiSubUrl, regionUrl } from "@/lib/urls";
import type {
  StateResources,
  ExtractionCapacityRow,
  ExtractionProspectingContext,
  ResourceOpportunity,
} from "./types";
import { MAX_GROWTH_RATE, MIN_GROWTH_RATE } from "@/lib/constants/corporationsClient";
import { useToast } from "@/contexts/ToastContext";
import { useCurrency } from "@/contexts/CurrencyContext";
import { TURNS_PER_DAY } from "@/lib/constants/corporationsClient";
import { useSectorPageState } from "./useSectorPageState";
import { submitSectorPurchase } from "./lib/sectorBuyQuote";
import HeroCard from "./components/HeroCard";
import SectorAttentionBanner from "./components/SectorAttentionBanner";
import FinancialVisibilityNotice from "./components/FinancialVisibilityNotice";
import AdminViewLabel from "@/components/corporation/AdminViewLabel";
import FinancialsPanel from "./sections/FinancialsPanel";
import MarketPositionPanel from "./sections/MarketPositionPanel";
import AttackPanel from "./sections/AttackPanel";
import { EditorialStancePanel } from "@/components/corporation/EditorialStancePanel";
import PlantPanel from "./sections/PlantPanel";
import MarketMoneyPanel from "./sections/MarketMoneyPanel";
import StoreLedgerPanel from "./sections/StoreLedgerPanel";
import RetailSiteControlPanel from "./sections/RetailSiteControlPanel";
import StateFreightCard from "./components/StateFreightCard";
import { useGameTurnStatus } from "@/hooks/useGameEvents";
import { ArrowLeft, Hammer } from "lucide-react";
import {
  capitalizeFacility,
  facilityPlural,
  facilityVocabulary,
} from "@/lib/constants/facilityVocabulary";
import { apiErrorText } from "@/lib/errors/catalog";
import { Badge } from "@/components/ui/Badge";
import { GovernanceRow } from "@/components/corporation/ceo/GovernanceRow";
import { PolicyRow } from "@/components/corporation/ceo/PolicyRow";
import { SmallButton } from "@/components/corporation/dense/DenseKit";
import { formatCount } from "@/lib/ui/numbers";
import SectorWorkspaceTabs, { type WorkspaceTab } from "./components/SectorWorkspaceTabs";

// Only the workspace's overview tab is open on arrival. Operations, market,
// people and management each carry their own heavy tree (the strategy
// projection, the wage and pricing rules, the capacity dialog), so they mount
// on demand. The fallback matches the tab body's column so nothing jumps.
const PanelFallback = () => (
  <div className="space-y-4">
    <Skeleton className="h-10 w-48 rounded-lg" />
    <Skeleton className="h-48 w-full rounded-xl" />
  </div>
);

const StrategyPanel = dynamic(() => import("./sections/StrategyPanel"), { loading: PanelFallback });
const MarginsPanel = dynamic(() => import("./sections/MarginsPanel"), { loading: PanelFallback });
const CommoditiesPanel = dynamic(() => import("./sections/CommoditiesPanel"), {
  loading: PanelFallback,
});
const ProductionPolicyPanel = dynamic(() => import("./sections/ProductionPolicyPanel"), {
  loading: PanelFallback,
});
const WageLevelPanel = dynamic(() => import("./sections/WageLevelPanel"), {
  loading: PanelFallback,
});
const PricingPanel = dynamic(() => import("./sections/PricingPanel"), { loading: PanelFallback });
const CapitalPanel = dynamic(() => import("./sections/CapitalPanel"), { loading: PanelFallback });
const SupplyPriorityPanel = dynamic(() => import("./sections/SupplyPriorityPanel"), {
  ssr: false,
});
const InventoryPanel = dynamic(() => import("./sections/InventoryPanel"), {
  loading: PanelFallback,
});
const UnionBustingPanel = dynamic(() => import("./sections/UnionBustingPanel"), {
  loading: PanelFallback,
});
const ManagementPanel = dynamic(() => import("./sections/ManagementPanel"), {
  loading: PanelFallback,
});
const AbandonPanel = dynamic(() => import("./sections/AbandonPanel"), { loading: PanelFallback });
const ResourceCapacityPanel = dynamic(() => import("./sections/ResourceCapacityPanel"), {
  loading: PanelFallback,
});
const InputsOutputsPanel = dynamic(() => import("./sections/InputsOutputsPanel"), {
  loading: PanelFallback,
});
type StrategySiteActions = import("./components/StrategySiteBuildDialog").StrategySiteActions;
type StrategySiteQuote = import("./components/StrategySiteBuildDialog").StrategySiteQuote;
const BuildCapacityDialog = dynamic(() => import("./components/BuildCapacityDialog"), {
  ssr: false,
});
const OrganizeSectorAction = dynamic(
  () =>
    import("@/components/unions/OrganizeSectorAction").then((m) => ({
      default: m.OrganizeSectorAction,
    })),
  { loading: PanelFallback }
);

// The for-sale card only exists on a sector that is actually listed, and the
// condition banners render only when their trigger fires (a stranded plant, a
// retool hint, a market reward). Each loads on its own instead of dragging the
// corporation catalog, the freight class and the commodity catalog into every
// sector view.
const ForSalePanel = dynamic(() => import("./sections/ForSalePanel"));
const NpcSectorOfferPanel = dynamic(() => import("./sections/NpcSectorOfferPanel"));
const StrandedPlantBanner = dynamic(() => import("./sections/StrandedPlantBanner"));
const RetoolHintBanner = dynamic(() => import("./sections/RetoolHintBanner"));
const MarketRewardBanner = dynamic(() => import("./sections/MarketRewardBanner"));

export default function SectorDetailPage() {
  const params = useParams();
  const router = useRouter();
  const corpId = params.id as string;
  const sectorId = params.sectorId as string;
  const gameTurn = useGameTurnStatus();
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("overview");
  const [focusPricing, setFocusPricing] = useState(false);
  // Plants tier: capacity commands (build / cancel / mothball / reactivate) all
  // hit one endpoint, so they share one in-flight flag and one error slot.
  // `?build=1` opens the dialog on arrival. Every "build plants" affordance
  // elsewhere in the app (sectors table row menu, CEO build summary, the
  // ministry CEO panel) links here rather than
  // reimplementing the pricing, so the dialog has to be reachable by URL.
  // Built by `sectorBuildUrl` in components/corporation/plantsPresentation.
  const searchParams = useSearchParams();
  const [buildOpen, setBuildOpen] = useState(searchParams.get("build") === "1");
  const [capacityBusy, setCapacityBusy] = useState(false);
  const [listQuote, setListQuote] = useState<{ priceAnchor: number; npvAnchor: number } | null>(
    null
  );
  const [listQuoteError, setListQuoteError] = useState<string | null>(null);
  const [reviewStrategyId, setReviewStrategyId] = useState<string | null>(null);
  const [capacityMessage, setCapacityMessage] = useState("");

  const [state, dispatch] = useSectorPageState();
  const { showToast } = useToast();
  const {
    sector,
    corporation,
    ceo,
    margins,
    financials,
    financialVisibility,
    market,
    commodities,
    pricing,
    capital,
    plants,
    plantsEnabled,
    isCeo,
    isOperationsOfficer,
    parentDirection,
    strategy,
    loading,
    error,
    growthUpdating,
    growthMessage,
    strategyUpdating,
    cancelTransitionLoading,
    abandonConfirm,
    abandoning,
    attackInfo,
    attacking,
    attackMsg,
    attackError,
    policyDraft,
    policySaving,
    policyMessage,
    labourEnabled,
    labourFullEnabled,
    prospectingEnabled,
    wageDraft,
    wageSaving,
    wageMessage,
    wageError,
    nameDraft,
    nameSaving,
    nameMessage,
    stateResources,
    extractionProspectingContext,
    extractionCapacity,
    extractionOpportunities,
    forexEnabled,
    exchangeRates,
    forSaleInfo,
    listingForSale,
    unlistingForSale,
    buyingSector,
    forSaleMessage,
  } = state;
  const managesOperations = isCeo || isOperationsOfficer;

  const fetchData = useCallback(async () => {
    try {
      dispatch({ type: "SET_LOADING", value: true });
      const res = await fetch(`/api/corporations/${corpId}/sectors/${sectorId}`);
      const data = await res.json();
      if (res.ok) {
        dispatch({ type: "SET_SECTOR", value: data.sector });
        dispatch({ type: "SET_NAME_DRAFT", value: data.sector.displayName ?? "" });
        dispatch({ type: "SET_POLICY_DRAFT", value: data.sector.productionPolicy ?? 0 });
        dispatch({ type: "SET_LABOUR_ENABLED", value: data.labourEnabled ?? false });
        dispatch({ type: "SET_LABOUR_FULL_ENABLED", value: data.labourFullEnabled ?? false });
        dispatch({ type: "SET_PROSPECTING_ENABLED", value: data.prospectingEnabled ?? false });
        dispatch({ type: "SET_WAGE_DRAFT", value: data.sector.wageLevel ?? 1 });
        dispatch({ type: "SET_CORPORATION", value: data.corporation });
        dispatch({ type: "SET_CEO", value: data.ceo });
        dispatch({ type: "SET_MARGINS", value: data.margins });
        dispatch({ type: "SET_FINANCIALS", value: data.financials });
        dispatch({
          type: "SET_FINANCIAL_VISIBILITY",
          value: data.financialVisibility ?? { hidden: false, reason: "visible" },
        });
        dispatch({ type: "SET_MARKET", value: data.market });
        dispatch({ type: "SET_COMMODITIES", value: data.commodities ?? null });
        dispatch({ type: "SET_PRICING", value: data.pricing ?? null });
        dispatch({ type: "SET_CAPITAL", value: data.capital ?? null });
        dispatch({ type: "SET_PLANTS", value: data.plants ?? null });
        dispatch({ type: "SET_PLANTS_ENABLED", value: data.plantsEnabled === true });
        dispatch({ type: "SET_STRATEGY", value: data.strategy ?? null });
        dispatch({ type: "SET_IS_CEO", value: data.isCeo ?? false });
        dispatch({ type: "SET_IS_OPERATIONS_OFFICER", value: data.isOperationsOfficer === true });
        dispatch({ type: "SET_PARENT_DIRECTION", value: data.parentDirection ?? null });
        dispatch({ type: "SET_ATTACK_INFO", value: data.attackInfo ?? null });
        dispatch({
          type: "SET_STATE_RESOURCES",
          value: (data.stateResources as StateResources) ?? null,
        });
        dispatch({
          type: "SET_EXTRACTION_PROSPECTING_CONTEXT",
          value: (data.extractionProspectingContext as ExtractionProspectingContext) ?? null,
        });
        dispatch({
          type: "SET_EXTRACTION_CAPACITY",
          value: (data.extractionCapacity as ExtractionCapacityRow[]) ?? null,
        });
        dispatch({
          type: "SET_EXTRACTION_OPPORTUNITIES",
          value: (data.extractionOpportunities as ResourceOpportunity[]) ?? null,
        });
        dispatch({ type: "SET_FOR_SALE_INFO", value: data.forSaleInfo ?? null });
      } else {
        dispatch({ type: "SET_ERROR", value: apiErrorText(data, "Sector not found") });
      }
    } catch {
      dispatch({ type: "SET_ERROR", value: "Network error" });
    } finally {
      dispatch({ type: "SET_LOADING", value: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [corpId, sectorId]);

  // Overview's unsold alert points at the Pricing panel; bring it into view
  // once the Operations tab has rendered it.
  useEffect(() => {
    if (activeTab !== "operations" || !focusPricing) return;
    let tries = 0;
    let raf = 0;
    const tick = () => {
      const el = document.getElementById("sector-pricing");
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
        setFocusPricing(false);
        return;
      }
      if (tries++ < 60) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [activeTab, focusPricing]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    let cancelled = false;

    async function loadForex() {
      try {
        const [statusRes, ratesRes] = await Promise.all([
          fetch("/api/game/turn/status"),
          fetch("/api/forex/rates"),
        ]);
        const [status, ratesJson] = await Promise.all([
          statusRes.json() as Promise<{ forexEnabled?: boolean }>,
          ratesRes.ok
            ? (ratesRes.json() as Promise<{
                rates?: Partial<Record<CurrencyCode, number>>;
              }>)
            : Promise.resolve(null),
        ]);
        if (cancelled) return;

        const enabled = statusRes.ok && status.forexEnabled === true;
        dispatch({ type: "SET_FOREX_ENABLED", value: enabled });
        if (!enabled) {
          dispatch({ type: "SET_EXCHANGE_RATES", value: {} });
          return;
        }

        if (!cancelled) {
          dispatch({ type: "SET_EXCHANGE_RATES", value: ratesJson?.rates ?? {} });
        }
      } catch {
        if (!cancelled) {
          dispatch({ type: "SET_FOREX_ENABLED", value: false });
          dispatch({ type: "SET_EXCHANGE_RATES", value: {} });
        }
      }
    }

    void loadForex();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Every capacity command posts the same shape to the same route, so one
   * handler covers build / cancel / mothball / reactivate. Refetches on success
   * because a build changes capital, CIP and the queue at once.
   */
  const runCapacityAction = useCallback(
    async (body: Record<string, unknown>) => {
      setCapacityBusy(true);
      setCapacityMessage("");
      try {
        const res = await fetch(`/api/corporations/${corpId}/sectors/${sectorId}/build`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            body.action === "build" ? { ...body, overrideOperatingReserve: true } : body
          ),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          setBuildOpen(false);
          if (typeof data.newSiteId === "string") {
            router.push(`/corporation/${corpId}/sector/${data.newSiteId}`);
          } else {
            await fetchData();
          }
          return true;
        }
        setCapacityMessage((data as { error?: string }).error ?? "That did not work. Try again.");
        return false;
      } catch {
        setCapacityMessage(
          body.newSite ? "Network error. Retry to check your build." : "Network error."
        );
        return false;
      } finally {
        setCapacityBusy(false);
      }
    },
    [corpId, sectorId, fetchData, router]
  );

  const strategySiteActions: StrategySiteActions = {
    quote: async (units, newSite) => {
      const res = await fetch(`/api/corporations/${corpId}/sectors/${sectorId}/build`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "build", units, newSite, preview: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || typeof data.totalCostAnchor !== "number") {
        throw new Error(apiErrorText(data, "Could not quote that build."));
      }
      return data as StrategySiteQuote;
    },
    build: (units, newSite) =>
      runCapacityAction({
        action: "build",
        units,
        newSite,
      }),
  };

  const handleSavePolicy = async () => {
    dispatch({ type: "SET_POLICY_SAVING", value: true });
    dispatch({ type: "SET_POLICY_MESSAGE", value: "" });
    try {
      const res = await fetch(`/api/corporations/${corpId}/sectors/${sectorId}/policy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ productionPolicy: policyDraft }),
      });
      const data = await res.json();
      if (res.ok) {
        dispatch({ type: "SET_POLICY_MESSAGE", value: `Target set to ${data.productionPolicy}%` });
        fetchData();
      } else {
        dispatch({
          type: "SET_POLICY_MESSAGE",
          value: (data as { error?: string }).error ?? "Failed to save",
        });
      }
    } catch {
      dispatch({ type: "SET_POLICY_MESSAGE", value: "Network error" });
    } finally {
      dispatch({ type: "SET_POLICY_SAVING", value: false });
    }
  };

  const { formatAmount, toInternalFrom } = useCurrency();
  const liquidCode = (corporation?.liquidCurrencyCode as CurrencyCode | undefined) ?? undefined;
  // Wage bill per turn: plants carry it in anchor money, the older panel in the
  // company's own currency. Both are stored per financial day.
  const wageBillPerTurn =
    plants?.pnl?.labourAnchor != null
      ? plants.pnl.labourAnchor / TURNS_PER_DAY
      : financials?.laborCost != null
        ? financials.laborCost / TURNS_PER_DAY
        : null;
  const peopleProfitPerTurn =
    plants?.pnl?.profitAnchor != null
      ? plants.pnl.profitAnchor / TURNS_PER_DAY
      : financials?.profit != null
        ? financials.profit / TURNS_PER_DAY
        : null;
  const peopleRevenuePerTurn =
    plants?.pnl?.revenueAnchor != null
      ? plants.pnl.revenueAnchor / TURNS_PER_DAY
      : financials != null
        ? (financials.realizedRevenue ?? financials.revenue) / TURNS_PER_DAY
        : null;
  const formatWageBill = (perTurn: number) =>
    plants?.pnl?.labourAnchor != null
      ? formatAmount(perTurn)
      : formatAmount(liquidCode ? toInternalFrom(perTurn, liquidCode) : perTurn, liquidCode);

  const handleSaveWage = async () => {
    dispatch({ type: "SET_WAGE_SAVING", value: true });
    dispatch({ type: "SET_WAGE_MESSAGE", value: "" });
    try {
      const res = await fetch(`/api/corporations/${corpId}/sectors/${sectorId}/wage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wageLevel: wageDraft }),
      });
      const data = await res.json();
      if (res.ok) {
        dispatch({
          type: "SET_WAGE_MESSAGE",
          value: `Wage set to ${Number(data.wageLevel).toFixed(2)}×`,
          error: false,
        });
        fetchData();
      } else {
        dispatch({
          type: "SET_WAGE_MESSAGE",
          value: (data as { error?: string }).error ?? "Failed to save",
          error: true,
        });
      }
    } catch {
      dispatch({ type: "SET_WAGE_MESSAGE", value: "Network error", error: true });
    } finally {
      dispatch({ type: "SET_WAGE_SAVING", value: false });
    }
  };

  const handleSaveName = async () => {
    dispatch({ type: "SET_NAME_SAVING", value: true });
    dispatch({ type: "SET_NAME_MESSAGE", value: "" });
    try {
      const res = await fetch(`/api/corporations/${corpId}/sectors/${sectorId}/name`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: nameDraft.trim() || null }),
      });
      const data = await res.json();
      if (res.ok) {
        dispatch({
          type: "SET_NAME_MESSAGE",
          value: data.displayName ? "Sector name saved." : "Sector name cleared.",
        });
        await fetchData();
      } else {
        dispatch({
          type: "SET_NAME_MESSAGE",
          value: apiErrorText(data, "Failed to save sector name."),
        });
      }
    } catch {
      dispatch({ type: "SET_NAME_MESSAGE", value: "Network error" });
    } finally {
      dispatch({ type: "SET_NAME_SAVING", value: false });
    }
  };

  const handleGrowthChange = async (delta: number) => {
    if (!sector || growthUpdating) return;
    // Defensive: treat undefined/null as 0 (default growth rate)
    const previousTarget = sector.targetGrowthRate ?? 0;
    const newRate = Math.round((previousTarget + delta) * 10) / 10;
    const clamped = Math.max(MIN_GROWTH_RATE, Math.min(MAX_GROWTH_RATE, newRate));
    if (clamped === previousTarget) return;

    dispatch({ type: "SET_GROWTH_UPDATING", value: true });
    dispatch({ type: "SET_GROWTH_MESSAGE", value: "" });
    // Optimistic update so the slider reads the new target immediately,
    // otherwise rapid clicks feel like nothing is happening while the request
    // is in flight.
    dispatch({ type: "UPDATE_SECTOR_PARTIAL", patch: { targetGrowthRate: clamped } });
    try {
      const res = await fetch(`/api/corporations/${corpId}/sectors/${sectorId}/growth`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetGrowthRate: clamped }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        dispatch({
          type: "UPDATE_SECTOR_PARTIAL",
          patch: {
            targetGrowthRate: data.targetGrowthRate ?? clamped,
            currentGrowthCost: data.currentGrowthCost ?? sector?.currentGrowthCost,
          },
        });
        await fetchData();
      } else {
        // Revert optimistic update and surface the server's reason.
        dispatch({ type: "UPDATE_SECTOR_PARTIAL", patch: { targetGrowthRate: previousTarget } });
        dispatch({
          type: "SET_GROWTH_MESSAGE",
          value: (data as { error?: string }).error ?? "Failed to update growth target.",
        });
      }
    } catch {
      dispatch({ type: "UPDATE_SECTOR_PARTIAL", patch: { targetGrowthRate: previousTarget } });
      dispatch({
        type: "SET_GROWTH_MESSAGE",
        value: "Network error, growth target was not updated.",
      });
    } finally {
      dispatch({ type: "SET_GROWTH_UPDATING", value: false });
    }
  };

  const handleStrategyChange = async (newStrategyId: string) => {
    if (!strategy || strategyUpdating) return;
    if (newStrategyId === strategy.currentStrategyId) return;

    dispatch({ type: "SET_STRATEGY_UPDATING", value: true });
    try {
      const res = await fetch(`/api/corporations/${corpId}/sectors/${sectorId}/strategy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ strategyId: newStrategyId }),
      });
      if (res.ok) {
        await fetchData();
      } else {
        const data = await res.json();
        dispatch({ type: "SET_ERROR", value: apiErrorText(data, "Failed to change strategy") });
      }
    } catch {
      /* silent */
    } finally {
      dispatch({ type: "SET_STRATEGY_UPDATING", value: false });
    }
  };

  const handleCancelTransition = async () => {
    if (cancelTransitionLoading) return;
    dispatch({ type: "SET_CANCEL_TRANSITION_LOADING", value: true });
    try {
      const res = await fetch(`/api/corporations/${corpId}/sectors/${sectorId}/strategy/cancel`, {
        method: "POST",
      });
      if (res.ok) {
        await fetchData();
      } else {
        const data = await res.json();
        dispatch({ type: "SET_ERROR", value: apiErrorText(data, "Failed to cancel transition") });
      }
    } catch {
      /* silent */
    } finally {
      dispatch({ type: "SET_CANCEL_TRANSITION_LOADING", value: false });
    }
  };

  const handleAbandon = async () => {
    dispatch({ type: "SET_ABANDONING", value: true });
    try {
      const { ok, cancelled, data } = await abandonSectorRequest(String(corpId), String(sectorId));
      if (ok) {
        router.push(`/corporation/${corpId}`);
      } else if (!cancelled) {
        dispatch({ type: "SET_ERROR", value: apiErrorText(data, "Failed to abandon sector") });
      }
    } catch {
      dispatch({ type: "SET_ERROR", value: "Network error" });
    } finally {
      dispatch({ type: "SET_ABANDONING", value: false });
      dispatch({ type: "SET_ABANDON_CONFIRM", value: false });
    }
  };

  const handleAttackSector = async () => {
    if (!attackInfo || !sector) return false;
    dispatch({ type: "SET_ATTACKING", value: true });
    dispatch({ type: "SET_ATTACK_ERROR", value: "" });
    dispatch({ type: "SET_ATTACK_MSG", value: "" });
    // attackInfo.countryId is already the correct CountryId value; fall back to "US" for legacy records
    const attackCountryId = attackInfo.countryId ?? "US";
    try {
      const res = await fetch(
        regionApiSubUrl(attackCountryId, attackInfo.stateId, "economy/attack-sector"),
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sectorId }),
        }
      );
      const result = await res.json();
      if (res.ok) {
        dispatch({ type: "SET_ATTACK_MSG", value: result.message });
        // Toast as well as the inline banner: a successful split can drop the
        // defender below the two-plant minimum, making the target unsplittable, so
        // AttackPanel unmounts on refresh and takes the banner with it. Also
        // distinguish a failed roll, which still costs the committed cash and MS.
        showToast(result.message, result.splitSucceeded === false ? "error" : "success");
        fetchData();
        return true;
      } else {
        dispatch({ type: "SET_ATTACK_ERROR", value: apiErrorText(result, "Attack failed") });
        return false;
      }
    } catch {
      dispatch({ type: "SET_ATTACK_ERROR", value: "Network error" });
      return false;
    } finally {
      dispatch({ type: "SET_ATTACKING", value: false });
    }
  };

  const handleRequestListQuote = async () => {
    setListQuote(null);
    setListQuoteError(null);
    try {
      const res = await fetch(`/api/corporations/${corpId}/sectors/${sectorId}/list`);
      const result = await res.json();
      if (res.ok) setListQuote({ priceAnchor: result.priceAnchor, npvAnchor: result.npvAnchor });
      else setListQuoteError(apiErrorText(result, "Could not work out the listing price"));
    } catch {
      setListQuoteError("Network error");
    }
  };

  const handleListForSale = async (priceAnchor?: number) => {
    dispatch({ type: "SET_LISTING_FOR_SALE", value: true });
    dispatch({ type: "SET_FOR_SALE_MESSAGE", value: null });
    try {
      const res = await fetch(`/api/corporations/${corpId}/sectors/${sectorId}/list`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ priceAnchor }),
      });
      const result = await res.json();
      if (res.ok) {
        dispatch({
          type: "SET_FOR_SALE_MESSAGE",
          value: { type: "success", text: "Listed for sale." },
        });
        await fetchData();
      } else {
        dispatch({
          type: "SET_FOR_SALE_MESSAGE",
          value: { type: "error", text: apiErrorText(result, "Failed to list sector") },
        });
      }
    } catch {
      dispatch({ type: "SET_FOR_SALE_MESSAGE", value: { type: "error", text: "Network error" } });
    } finally {
      dispatch({ type: "SET_LISTING_FOR_SALE", value: false });
    }
  };

  const handleUnlistForSale = async () => {
    dispatch({ type: "SET_UNLISTING_FOR_SALE", value: true });
    dispatch({ type: "SET_FOR_SALE_MESSAGE", value: null });
    try {
      const res = await fetch(`/api/corporations/${corpId}/sectors/${sectorId}/unlist`, {
        method: "POST",
      });
      const result = await res.json();
      if (res.ok) {
        dispatch({
          type: "SET_FOR_SALE_MESSAGE",
          value: { type: "success", text: "Listing removed." },
        });
        await fetchData();
      } else {
        dispatch({
          type: "SET_FOR_SALE_MESSAGE",
          value: { type: "error", text: apiErrorText(result, "Failed to unlist sector") },
        });
      }
    } catch {
      dispatch({ type: "SET_FOR_SALE_MESSAGE", value: { type: "error", text: "Network error" } });
    } finally {
      dispatch({ type: "SET_UNLISTING_FOR_SALE", value: false });
    }
  };

  const quoteNpcOffer = async (premiumPercent: number) => {
    dispatch({ type: "SET_FOR_SALE_MESSAGE", value: null });
    try {
      const res = await fetch(
        `/api/corporations/${corpId}/sectors/${sectorId}?npcPremiumPercent=${premiumPercent}`,
        {
          cache: "no-store",
        }
      );
      const data = await res.json();
      if (!res.ok || !data.forSaleInfo?.npcOffer) {
        dispatch({
          type: "SET_FOR_SALE_MESSAGE",
          value: {
            type: "error",
            text: apiErrorText(data, "This sector is no longer available for a direct offer."),
          },
        });
        return;
      }
      dispatch({ type: "SET_FOR_SALE_INFO", value: data.forSaleInfo });
    } catch {
      dispatch({
        type: "SET_FOR_SALE_MESSAGE",
        value: { type: "error", text: "Could not get an updated offer quote." },
      });
    }
  };

  const handleBuySector = async (expectedPriceAnchor: number) => {
    if (!forSaleInfo) return;
    dispatch({ type: "SET_BUYING_SECTOR", value: true });
    dispatch({ type: "SET_FOR_SALE_MESSAGE", value: null });
    try {
      trackAction("corporation.sector-buy", { corpId, sectorId });
      const outcome = await submitSectorPurchase({
        corpId,
        sectorId,
        forSaleInfo,
        expectedPriceAnchor,
      });
      if (outcome.ok) {
        // Sector ownership changed, redirect to the buyer's corp page so the
        // viewer lands on a page that still exists for them.
        router.push(`/corporation/${forSaleInfo.viewerCorporationId}?tab=sectors`);
      } else {
        if (outcome.refreshed) {
          dispatch({ type: "SET_SECTOR", value: outcome.refreshed.sector });
          dispatch({ type: "SET_FOR_SALE_INFO", value: outcome.refreshed.forSaleInfo });
        }
        dispatch({
          type: "SET_FOR_SALE_MESSAGE",
          value: { type: "error", text: outcome.errorText ?? "Purchase failed" },
        });
      }
    } catch {
      dispatch({ type: "SET_FOR_SALE_MESSAGE", value: { type: "error", text: "Network error" } });
    } finally {
      dispatch({ type: "SET_BUYING_SECTOR", value: false });
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <main className="mx-auto max-w-5xl px-4 sm:px-6 py-8 space-y-4">
          <Skeleton className="h-8 w-1/3" />
          <Skeleton className="h-4 w-1/4" />
          <Skeleton className="h-32 w-full rounded-2xl" />
          <Skeleton className="h-48 w-full rounded-xl" />
          <Skeleton className="h-48 w-full rounded-xl" />
        </main>
      </div>
    );
  }

  if (error || !sector || !corporation || !market) {
    return (
      <div className="min-h-screen bg-background pb-16">
        <main className="mx-auto max-w-5xl px-4 sm:px-6 py-8">
          <div className="rounded-xl border border-error/30 bg-error/10 p-6 text-center">
            <h2 className="text-heading font-semibold text-error">{error || "Sector not found"}</h2>
            <BackButton />
          </div>
        </main>
      </div>
    );
  }

  // sector.countryId is already the correct CountryId value; fall back to "US" for legacy records
  const sectorCountryId = (sector.countryId ?? "US") as CountryId;
  const stateHref = regionUrl(sectorCountryId, sector.stateId);
  // A country with no configured venue links to the global market rather than
  // claiming a NYSE listing it does not have.
  const exchangeName = sector.countryId ? getExchangeForCountry(sector.countryId) : undefined;
  const exchange = exchangeName ? sector.countryId! : "global";
  const exchangeLabel = exchangeName ?? "Global";
  const corpHref = `/corporation/${corporation.sequentialId ?? corporation._id}`;
  const marketBuildRoom = plants
    ? {
        demandGapUnits: plants.demandGapUnits,
        measuredDemandGapUnits: plants.measuredDemandGapUnits,
        roomHeldByOwnIdle: plants.roomHeldByOwnIdle,
        buildDemand: sector.sectorType === "logistics" ? undefined : plants.buildDemand,
        unitsPerFacility: plantSizeForSector({
          sectorType: sector.sectorType,
          strategyId: plants.strategyId,
        }),
      }
    : null;

  return (
    <div className="min-h-screen bg-background pb-16">
      <main className="mx-auto max-w-5xl px-3 py-5 sm:px-6 sm:py-8">
        <nav
          className="mb-4 flex flex-wrap items-center justify-between gap-3"
          aria-label="Sector navigation"
        >
          <Link
            href={`${corpHref}?tab=sectors`}
            className="inline-flex items-center gap-2 rounded-lg border border-card-border bg-card px-3 py-2 text-body font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-card-elevated"
          >
            <ArrowLeft className="h-4 w-4 text-primary" />
            All {corporation.name} sectors
          </Link>
          <div className="flex flex-wrap items-center gap-3">
            {corporation.isPrivate ? (
              <span className="text-body-sm font-medium text-muted">Private, not listed</span>
            ) : (
              <Link
                href={`/stockmarket/${exchange}?tab=stocks`}
                className="text-body-sm font-medium text-muted transition-colors hover:text-foreground"
              >
                Listed on {exchangeLabel}
              </Link>
            )}
            {/* The CEO's main action on this page, first in reading order. The
                plant panel keeps a secondary copy beside the capacity figures. */}
            {plantsEnabled && plants && managesOperations && (
              <Button
                variant="primary"
                onClick={() => {
                  setCapacityMessage("");
                  setBuildOpen(true);
                }}
                disabled={capacityBusy}
              >
                <Hammer className="mr-1.5 h-4 w-4" aria-hidden />{" "}
                {capitalizeFacility(facilityVocabulary(sector.sectorType).buildVerb)} more{" "}
                {facilityPlural(sector.sectorType)}
              </Button>
            )}
          </div>
        </nav>

        {/* Hero card */}
        <HeroCard
          sector={sector}
          corporation={corporation}
          ceo={ceo}
          financials={financials}
          margins={margins}
          financialVisibility={financialVisibility}
          market={market}
          corpHref={corpHref}
          stateHref={stateHref}
        />
        {corporation?.mediaEditorialEnabled === true && sector?.sectorType === "media" && (
          <EditorialStancePanel
            corporationId={corpId}
            stance={corporation.editorialStance}
            isCeo={false}
          />
        )}

        <div className="sticky top-0 z-20 -mx-3 mb-5 border-y border-card-border bg-background/95 px-3 py-2 shadow-sm backdrop-blur sm:mx-0 sm:mb-6 sm:rounded-xl sm:border sm:bg-card/95 sm:px-4">
          <SectorWorkspaceTabs
            activeTab={activeTab}
            onChange={setActiveTab}
            isCeo={isCeo}
            labourEnabled={labourEnabled}
          />
        </div>

        {activeTab === "overview" && (
          <div className="grid gap-4 sm:gap-6 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start">
            <div className="space-y-4 sm:space-y-6">
              {/* When the money figures are withheld, the plant/money panels and
                  the FinancialsPanel below all fall away (their data is null),
                  leaving an unexplained gap that reads as "this sector is
                  broken". This notice fills that gap with the reason. Never
                  shown to the owner or an admin (hidden === false for them). */}
              <AdminViewLabel show={financialVisibility.adminView} />
              {financialVisibility.hidden && (
                <FinancialVisibilityNotice reason={financialVisibility.reason} />
              )}
              {/* Plants tier: capacity is the sector, so the plant panel and the
                  market/money chain replace the capital + financials pair. Below
                  plants this branch never runs and the page is unchanged. */}
              {plantsEnabled && plants && (
                <>
                  {managesOperations && !plants.mothballed && (
                    <SectorAttentionBanner
                      unsoldUnits={plants.unsoldUnits ?? 0}
                      supplies={commodities?.supplies ?? []}
                      operatingProfitDaily={financials?.profit ?? null}
                      deliveryLimited={(plants.truth?.deliveryLimitedFraction ?? 0) >= 0.05}
                      market={market}
                      liquidCurrencyCode={corporation.liquidCurrencyCode}
                      onOpenPricing={
                        pricing
                          ? () => {
                              setFocusPricing(true);
                              setActiveTab("operations");
                            }
                          : undefined
                      }
                      onOpenMarket={() => setActiveTab("market")}
                    />
                  )}
                  {plants.retoolHint && (
                    <RetoolHintBanner
                      hint={plants.retoolHint}
                      isCeo={isCeo}
                      onOpenStrategy={(strategyId) => {
                        setReviewStrategyId(strategyId);
                        setActiveTab("operations");
                      }}
                    />
                  )}
                  <PlantPanel
                    plants={plants}
                    marketSupplies={commodities?.supplies ?? []}
                    productionPolicyLevel={sector.productionPolicyLevel ?? 0}
                    sectorType={sector.sectorType}
                    mediaAdvertisingCampaignFactor={sector.mediaAdvertisingCampaignFactor}
                    unionId={sector.unionId}
                    unionName={sector.unionName}
                    averageWageLevel={sector.wageLevel ?? 1}
                    stateLabourMarket={sector.stateLabourMarket}
                    stateName={sector.stateName}
                    isCeo={managesOperations}
                    busy={capacityBusy}
                    message={capacityMessage}
                    onOpenBuild={() => {
                      setCapacityMessage("");
                      setBuildOpen(true);
                    }}
                    onCancelOrder={(orderIndex) =>
                      runCapacityAction({ action: "cancel", orderIndex })
                    }
                    onTopUpOrder={(orderIndex, amountLocal) =>
                      runCapacityAction({ action: "topUp", orderIndex, amountLocal })
                    }
                    liquidCurrencyCode={corporation.liquidCurrencyCode}
                    onMothball={() => runCapacityAction({ action: "mothball" })}
                    onReactivate={() => runCapacityAction({ action: "reactivate" })}
                    onResize={(activePercent) =>
                      runCapacityAction({ action: "resize", activePercent })
                    }
                    onRetire={(count, snapshot) =>
                      runCapacityAction({ action: "retire", plants: count, snapshot })
                    }
                  />
                  {sector.sectorType === "retail" && plants.retailV2Enabled === true && (
                    <RetailSiteControlPanel
                      corpId={corpId}
                      sectorId={sectorId}
                      strategyId={plants.strategyId}
                      isCeo={isCeo}
                      onSaved={() => void fetchData()}
                    />
                  )}
                  {sector.sectorType === "retail" &&
                    (plants.storeLedger ||
                      (plants.retailV2Enabled === true && plants.stockStoreLedger)) && (
                      <StoreLedgerPanel
                        ledger={plants.storeLedger}
                        stockLedger={
                          plants.retailV2Enabled === true ? plants.stockStoreLedger : null
                        }
                        liquidCurrencyCode={corporation.liquidCurrencyCode}
                      />
                    )}
                  <MarketMoneyPanel
                    plants={plants}
                    sectorType={sector.sectorType}
                    financials={financials}
                    corporation={corporation}
                    margins={margins}
                    stateName={sector.stateName}
                    outputCount={commodities?.supplies.length}
                    outputs={commodities?.supplies}
                    onOpenPricing={
                      managesOperations
                        ? () => {
                            setFocusPricing(true);
                            setActiveTab("operations");
                          }
                        : undefined
                    }
                  />
                </>
              )}
              {!plantsEnabled && margins && financials && (
                <FinancialsPanel
                  sector={sector}
                  financials={financials}
                  margins={margins}
                  corporation={corporation}
                  isCeo={managesOperations}
                  capitalEnabled={!!capital}
                  growthUpdating={growthUpdating}
                  growthMessage={growthMessage}
                  onGrowthChange={handleGrowthChange}
                />
              )}
            </div>
            <div className="space-y-6 lg:sticky lg:top-20">
              <SectorCrisisEffects effects={margins?.crisisEffects} />
              <MarketPositionPanel
                market={market}
                sector={sector}
                corporation={corporation}
                financials={financials}
                supplies={commodities?.supplies ?? []}
                capitalEnabled={!!capital}
                clearingEnabled={!!pricing}
                room={marketBuildRoom}
                compact
              />
              {plantsEnabled && plants && (
                <StateFreightCard
                  freightState={commodities?.freightState}
                  stateName={sector.stateName}
                  plants={plants}
                  marketSupplies={commodities?.supplies ?? []}
                />
              )}
              {!isCeo && sector.forSale && forSaleInfo && (
                <ForSalePanel
                  sector={sector}
                  corporation={corporation}
                  isCeo={false}
                  forSaleInfo={forSaleInfo}
                  listing={listingForSale}
                  unlisting={unlistingForSale}
                  buying={buyingSector}
                  message={forSaleMessage}
                  onList={handleListForSale}
                  onUnlist={handleUnlistForSale}
                  onBuy={handleBuySector}
                />
              )}
              {!isCeo && forSaleInfo?.npcOffer && (
                <NpcSectorOfferPanel
                  info={forSaleInfo}
                  buying={buyingSector}
                  message={forSaleMessage?.text ?? null}
                  onQuote={quoteNpcOffer}
                  onBuy={handleBuySector}
                />
              )}
              {/* Attacking is the PVP; the panel only renders when it is available. */}
              {attackInfo && !isCeo && (
                <AttackPanel
                  attackInfo={attackInfo}
                  targetName={sector.displayName ?? corporation.name}
                  showAttack={!isCeo && !corporation.isStateOwned}
                  openPlannerOnMount={searchParams.get("split") === "1"}
                  attacking={attacking}
                  attackError={attackError}
                  attackMsg={attackMsg}
                  onAttack={handleAttackSector}
                />
              )}
            </div>
          </div>
        )}

        {activeTab === "operations" && (
          <div className="mx-auto max-w-3xl space-y-6" role="tabpanel">
            <div>
              <h2 className="text-heading font-bold text-foreground">Run the sector</h2>
              <p className="mt-1 text-body text-muted">
                Daily pricing and output first, site policies below, structural changes at the
                bottom.
              </p>
            </div>
            {parentDirection && (
              <p className="rounded border border-card-border bg-card px-4 py-3 text-body text-muted">
                Managed by{" "}
                <Link
                  href={`/corporation/${parentDirection.parentPathId}`}
                  className="font-medium text-foreground hover:underline"
                >
                  {parentDirection.parentName}
                </Link>
                . As its parent&apos;s CEO you can change this sector&apos;s strategy.
                {parentDirection.protectedUntilTurn != null &&
                (gameTurn?.currentTurn ?? 0) < parentDirection.protectedUntilTurn
                  ? ` The AI manager keeps your choice until turn ${parentDirection.protectedUntilTurn}.`
                  : ` The AI manager keeps a strategy you choose for ${PARENT_DIRECTED_STRATEGY_PROTECTION_TURNS} turns.`}
              </p>
            )}

            {(pricing || capital) && (
              <MarketRewardBanner hasPricing={!!pricing} hasCapital={!!capital} />
            )}

            {plants?.truth && (
              <StrandedPlantBanner
                warning={plants.truth.strandedWarning}
                deliveryLimitedFraction={plants.truth.deliveryLimitedFraction ?? 0}
                deliveryLimitedFreightClass={plants.truth.deliveryLimitedFreightClass ?? null}
                isCeo={isCeo}
                outputs={commodities?.supplies}
              />
            )}

            {pricing && (
              <PricingPanel
                corporationId={corpId}
                sectorId={sectorId}
                isCeo={managesOperations}
                pricing={pricing}
                operatingProfit={financials?.profit ?? null}
                isMothballed={plants?.mothballed === true}
                sellOutsideFirst={
                  plants?.truth ? plants.truth.sellOutsideFirst === true : undefined
                }
                inventory={plants?.truth?.inventory}
                sectorLabel={sector.displayName || sector.sectorLabel}
              />
            )}

            <ProductionPolicyPanel
              sector={sector}
              isCeo={managesOperations}
              policyDraft={policyDraft}
              policySaving={policySaving}
              policyMessage={policyMessage}
              onPolicyChange={(v) => dispatch({ type: "SET_POLICY_DRAFT", value: v })}
              onSave={handleSavePolicy}
            />

            {!pricing && plants?.truth && (plants.truth.inventory || isCeo) && (
              <div className="border-t border-card-border pt-4">
                <h3 className="mb-1 text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
                  Site policies
                </h3>
                {plants.truth.inventory && (
                  <PolicyRow
                    id="sector-inventory"
                    label="Inventory & stockpiling"
                    summary={
                      plants.truth.inventory.heldUnits > 0
                        ? `${formatCount(Math.round(plants.truth.inventory.heldUnits))} units held`
                        : "Unsold storable output policy"
                    }
                  >
                    <InventoryPanel
                      corporationId={corpId}
                      sectorId={sectorId}
                      isCeo={isCeo}
                      inventory={plants.truth.inventory}
                    />
                  </PolicyRow>
                )}
                {isCeo && (
                  <PolicyRow
                    id="sector-supply-priority"
                    label="Supply priority"
                    summary={
                      plants.truth.sellOutsideFirst === true
                        ? "Sell to outside buyers first"
                        : "Supply own plants first"
                    }
                  >
                    <SupplyPriorityPanel
                      corporationId={corpId}
                      sectorId={sectorId}
                      sellOutsideFirst={plants.truth.sellOutsideFirst === true}
                    />
                  </PolicyRow>
                )}
              </div>
            )}

            {(strategy ||
              (sector.sectorType === "extraction" && stateResources !== null) ||
              (capital && !plantsEnabled)) && (
              <div className="space-y-6 border-t border-card-border pt-6">
                <div>
                  <h3 className="text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
                    Structural &amp; capacity changes
                  </h3>
                  <p className="mt-0.5 text-body-sm text-muted">
                    Rare, high-impact decisions such as retooling or prospecting.
                  </p>
                </div>
                {strategy && (
                  <StrategyPanel
                    strategy={strategy}
                    sector={sector}
                    corporation={corporation}
                    isCeo={managesOperations || parentDirection != null}
                    strategyUpdating={strategyUpdating}
                    cancelTransitionLoading={cancelTransitionLoading}
                    onStrategyChange={handleStrategyChange}
                    initialReviewStrategyId={reviewStrategyId}
                    onReviewComplete={() => setReviewStrategyId(null)}
                    onCancelTransition={handleCancelTransition}
                    stateResources={stateResources}
                    financials={financials}
                    margins={margins}
                    plantsCapacityUnits={plantsEnabled ? (plants?.capacityUnits ?? null) : null}
                    suggestedStrategyId={plants?.retoolHint?.suggestedStrategyId ?? null}
                  />
                )}

                {sector.sectorType === "extraction" && stateResources !== null && (
                  <ResourceCapacityPanel
                    stateResources={stateResources}
                    capacityRows={extractionCapacity}
                    opportunities={extractionOpportunities}
                    prospectingContext={extractionProspectingContext}
                    stateId={sector.stateId}
                    countryId={sectorCountryId}
                    isCeo={isCeo}
                    corpId={corporation?._id ?? corpId}
                    rdScore={corporation?.rdScore ?? 0}
                    liquidCurrencyCode={corporation?.liquidCurrencyCode}
                    currentTurn={gameTurn?.currentTurn ?? 0}
                    prospectingEnabled={prospectingEnabled}
                    corpCanProspect={corporation?.canProspect === true}
                  />
                )}

                {/* Under plants the plant panel on Overview is the capacity surface;
                    the capital panel would restate a haircut model that no longer
                    describes how this sector works. */}
                {capital && !plantsEnabled && <CapitalPanel capital={capital} />}
              </div>
            )}
          </div>
        )}

        {activeTab === "market" && (
          <div className="mx-auto max-w-3xl space-y-6" role="tabpanel">
            <div>
              <h2 className="text-heading font-bold text-foreground">Market & supply chain</h2>
              <p className="mt-1 text-body text-muted">
                Trace margin pressure from inputs through to competitors.
              </p>
            </div>
            <MarketPositionPanel
              market={market}
              sector={sector}
              corporation={corporation}
              financials={financials}
              capitalEnabled={!!capital}
              clearingEnabled={!!pricing}
              room={marketBuildRoom}
            />
            {!plantsEnabled && margins && (
              <MarginsPanel
                pnl={plants?.pnl ?? null}
                margins={margins}
                inputLabels={commodities?.demands.map((d) => d.label) ?? []}
                fillAdjustedMarginPct={plants?.truth?.fillAdjustedMarginPct ?? null}
                policyStack={plants?.policyStack ?? []}
              />
            )}
            {commodities &&
              (plantsEnabled && plants ? (
                <InputsOutputsPanel
                  isCeo={isCeo}
                  commodities={commodities}
                  plants={plants}
                  countryId={sectorCountryId}
                  capacityRows={sector.sectorType === "extraction" ? extractionCapacity : null}
                  isExtraction={sector.sectorType === "extraction"}
                  forexEnabled={forexEnabled}
                  exchangeRates={exchangeRates}
                  stateId={sector.stateId}
                  stateName={sector.stateName}
                />
              ) : (
                <CommoditiesPanel
                  commodities={commodities}
                  countryId={sectorCountryId}
                  capacityRows={sector.sectorType === "extraction" ? extractionCapacity : null}
                  forexEnabled={forexEnabled}
                  exchangeRates={exchangeRates}
                />
              ))}
          </div>
        )}

        {labourEnabled && activeTab === "people" && (
          <div className="mx-auto max-w-3xl space-y-6" role="tabpanel">
            <div>
              <h2 className="text-heading font-bold text-foreground">People</h2>
              <p className="mt-1 text-body text-muted">
                Workforce policy and labour relations, without the financial noise.
              </p>
            </div>
            {labourEnabled && (
              <WageLevelPanel
                sector={sector}
                isCeo={managesOperations}
                wageDraft={wageDraft}
                wageSaving={wageSaving}
                wageMessage={wageMessage}
                wageError={wageError}
                onWageChange={(v) => dispatch({ type: "SET_WAGE_DRAFT", value: v })}
                onSave={handleSaveWage}
                labourCostPerTurn={wageBillPerTurn}
                formatCost={formatWageBill}
                financials={financials}
                margins={margins}
                sectorProfitPerTurn={peopleProfitPerTurn}
                sectorRevenuePerTurn={peopleRevenuePerTurn}
              />
            )}
            {labourFullEnabled && sector.undergroundUnrest && (
              <div
                role="status"
                className="rounded-xl border border-warning/40 bg-warning/10 p-4 text-body text-warning"
              >
                Underground labor unrest is elevated in this sector while unions are banned.
              </div>
            )}
            {labourFullEnabled && (
              <UnionBustingPanel
                sector={sector}
                isCeo={isCeo}
                corpId={corpId}
                sectorId={sectorId}
                onBusted={fetchData}
                labourCostPerTurn={wageBillPerTurn}
                formatCost={formatWageBill}
                liquidCurrencyCode={corporation.liquidCurrencyCode}
                margins={margins}
              >
                <OrganizeSectorAction
                  embedded
                  countryId={sectorCountryId}
                  sectorType={sector.sectorType}
                  sectorId={sectorId}
                  workers={sector.workers}
                  unionization={sector.unionization}
                  representingUnionId={sector.representingUnionId}
                  representingUnionName={sector.representingUnionName}
                  representingUnionApproval={sector.representingUnionApproval}
                  onOrganized={fetchData}
                />
              </UnionBustingPanel>
            )}
          </div>
        )}

        {/* Management section, CEO only, grouped by gravity */}
        {isCeo && activeTab === "management" && (
          <div className="mx-auto max-w-3xl" role="tabpanel">
            <ManagementPanel>
              <div>
                <GovernanceRow
                  label="Sector name"
                  summary={
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <span>{sector.displayName || `Default (${sector.sectorLabel})`}</span>
                      <Badge color="default" variant="subtle" className="text-body-sm">
                        Identity
                      </Badge>
                    </span>
                  }
                  actionLabel="Rename"
                >
                  <div className="space-y-2">
                    <p className="text-body-sm text-muted">
                      Give this sector a custom display name. Leave blank to use the default type
                      label.
                    </p>
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                      <input
                        type="text"
                        value={nameDraft}
                        onChange={(e) =>
                          dispatch({ type: "SET_NAME_DRAFT", value: e.target.value })
                        }
                        maxLength={40}
                        placeholder={sector.sectorLabel}
                        className="h-8 w-full rounded-md border border-card-border bg-background px-2.5 text-body-sm text-foreground focus:border-primary/60 focus:outline-none"
                      />
                      <SmallButton tone="primary" onClick={handleSaveName} disabled={nameSaving}>
                        {nameSaving ? "Saving..." : "Save name"}
                      </SmallButton>
                    </div>
                    {nameMessage && <p className="text-body-sm text-muted">{nameMessage}</p>}
                  </div>
                </GovernanceRow>

                <GovernanceRow
                  label="Secondary market"
                  summary={
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <span>{sector.forSale ? "Listed for sale" : "Not listed"}</span>
                      <Badge color="warning" variant="subtle" className="text-body-sm">
                        Major
                      </Badge>
                    </span>
                  }
                  actionLabel="Manage"
                >
                  <ForSalePanel
                    sector={sector}
                    corporation={corporation}
                    isCeo
                    forSaleInfo={null}
                    listing={listingForSale}
                    unlisting={unlistingForSale}
                    buying={false}
                    message={forSaleMessage}
                    listQuote={listQuote}
                    listQuoteError={listQuoteError}
                    onRequestListQuote={handleRequestListQuote}
                    onList={handleListForSale}
                    onUnlist={handleUnlistForSale}
                    onBuy={handleBuySector}
                  />
                </GovernanceRow>
              </div>

              {/* Abandon sector */}
              <AbandonPanel
                sector={sector}
                financials={financials}
                corporation={corporation}
                abandonConfirm={abandonConfirm}
                abandoning={abandoning}
                onConfirm={handleAbandon}
                onCancel={() => dispatch({ type: "SET_ABANDON_CONFIRM", value: false })}
                onShowConfirm={() => dispatch({ type: "SET_ABANDON_CONFIRM", value: true })}
              />
            </ManagementPanel>
          </div>
        )}

        {plantsEnabled && plants && managesOperations && (
          <BuildCapacityDialog
            open={buildOpen}
            onClose={() => setBuildOpen(false)}
            plants={plants}
            stateLabourMarket={sector.stateLabourMarket}
            stateName={sector.stateName}
            freightState={commodities?.freightState}
            sectorType={sector.sectorType}
            sectorLabel={sector.displayName || sector.sectorLabel}
            strategy={strategy}
            strategySiteActions={strategySiteActions}
            allowFinancing={isCeo}
            submitting={capacityBusy}
            errorMessage={capacityMessage}
            onWithdrawFinancing={(claimId) =>
              void runCapacityAction({ action: "withdraw_financing", claimId })
            }
            onSubmit={(units, financing) =>
              runCapacityAction({ action: "build", units, ...(financing ? { financing } : {}) })
            }
          />
        )}
      </main>
    </div>
  );
}
