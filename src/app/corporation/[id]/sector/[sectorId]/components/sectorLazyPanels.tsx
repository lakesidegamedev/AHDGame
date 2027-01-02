"use client";

import dynamic from "next/dynamic";
import { Skeleton } from "@/components/ui/Skeleton";

const PanelFallback = () => (
  <div className="space-y-4">
    <Skeleton className="h-10 w-48 rounded-lg" />
    <Skeleton className="h-48 w-full rounded-xl" />
  </div>
);

export const StrategyPanel = dynamic(() => import("../sections/StrategyPanel"), {
  loading: PanelFallback,
});
export const MarginsPanel = dynamic(() => import("../sections/MarginsPanel"), {
  loading: PanelFallback,
});
export const CommoditiesPanel = dynamic(() => import("../sections/CommoditiesPanel"), {
  loading: PanelFallback,
});
export const ProductionPolicyPanel = dynamic(() => import("../sections/ProductionPolicyPanel"), {
  loading: PanelFallback,
});
export const WageLevelPanel = dynamic(() => import("../sections/WageLevelPanel"), {
  loading: PanelFallback,
});
export const PricingPanel = dynamic(() => import("../sections/PricingPanel"), {
  loading: PanelFallback,
});
export const CapitalPanel = dynamic(() => import("../sections/CapitalPanel"), {
  loading: PanelFallback,
});
export const SupplyPriorityPanel = dynamic(() => import("../sections/SupplyPriorityPanel"), {
  ssr: false,
});
export const InventoryPanel = dynamic(() => import("../sections/InventoryPanel"), {
  loading: PanelFallback,
});
export const UnionBustingPanel = dynamic(() => import("../sections/UnionBustingPanel"), {
  loading: PanelFallback,
});
export const ManagementPanel = dynamic(() => import("../sections/ManagementPanel"), {
  loading: PanelFallback,
});
export const AbandonPanel = dynamic(() => import("../sections/AbandonPanel"), {
  loading: PanelFallback,
});
export const ParentAbandonPanel = dynamic(() => import("../sections/ParentAbandonPanel"), {
  loading: PanelFallback,
});
export const ResourceCapacityPanel = dynamic(() => import("../sections/ResourceCapacityPanel"), {
  loading: PanelFallback,
});
export const InputsOutputsPanel = dynamic(() => import("../sections/InputsOutputsPanel"), {
  loading: PanelFallback,
});
export const BuildCapacityDialog = dynamic(() => import("./BuildCapacityDialog"), {
  ssr: false,
});
export const OrganizeSectorAction = dynamic(
  () =>
    import("@/components/unions/OrganizeSectorAction").then((m) => ({
      default: m.OrganizeSectorAction,
    })),
  { loading: PanelFallback }
);
export const ForSalePanel = dynamic(() => import("../sections/ForSalePanel"));
export const NpcSectorOfferPanel = dynamic(() => import("../sections/NpcSectorOfferPanel"));
export const StrandedPlantBanner = dynamic(() => import("../sections/StrandedPlantBanner"));
export const RetoolHintBanner = dynamic(() => import("../sections/RetoolHintBanner"));
export const MarketRewardBanner = dynamic(() => import("../sections/MarketRewardBanner"));
