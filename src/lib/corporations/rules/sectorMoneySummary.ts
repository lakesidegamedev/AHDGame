/**
 * Reconciled overview money bridge, raw wear-per-turn calculation, and the
 * 3-channel funded site modifiers summary shown inside Overview -> Market & money.
 *
 * Pure: plain data in, plain data out.
 */
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { organisationalOutputFactor } from "@/lib/market/producerMarket/efficiencyRules";

export interface SectorProfitBridgeInput {
  /** Operating profit from sales (revenue + revenue effects - operating costs). */
  operatingProfit: number;
  /** Government subsidy paid separately from sales revenue. */
  subsidyReceived: number;
  /** Share of the monopoly charge paid to this smaller rival. */
  rivalPayout?: number;
  /** Free internal supply sent to own sites, valued at asking price (memo only). */
  ownSiteOutputMemo: number;
  /** Free internal inputs received from own sites, valued at market price (memo only). */
  ownSiteInputSavingsMemo?: number;
}

export interface SectorProfitBridge {
  operatingProfit: number;
  subsidyReceived: number;
  rivalPayout: number;
  /** Operating profit plus government subsidy and monopoly charge share: total cash profit earned by this sector. */
  totalSectorCashProfit: number;
  ownSiteOutputMemo: number;
  ownSiteInputSavingsMemo: number;
  /** Total cash profit plus memo value of free own-site transfers. */
  totalValueInclInternalMemo: number;
}

export function buildSectorProfitBridge(input: SectorProfitBridgeInput): SectorProfitBridge {
  const num = (v: number | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const operatingProfit = num(input.operatingProfit);
  const subsidyReceived = Math.max(0, num(input.subsidyReceived));
  const rivalPayout = Math.max(0, num(input.rivalPayout));
  const ownSiteOutputMemo = Math.max(0, num(input.ownSiteOutputMemo));
  const ownSiteInputSavingsMemo = Math.max(0, num(input.ownSiteInputSavingsMemo));
  const totalSectorCashProfit = operatingProfit + subsidyReceived + rivalPayout;
  const totalValueInclInternalMemo = totalSectorCashProfit + ownSiteOutputMemo;
  return {
    operatingProfit,
    subsidyReceived,
    rivalPayout,
    totalSectorCashProfit,
    ownSiteOutputMemo,
    ownSiteInputSavingsMemo,
    totalValueInclInternalMemo,
  };
}

export interface FacilityWearRate {
  wearPctPerTurn: number;
  rawFacilitiesPerTurn: number;
  rawFacilitiesPerDay: number;
}

export function computeRawFacilityWear(
  plantCount: number,
  wearFractionPerTurn: number
): FacilityWearRate {
  const count = Number.isFinite(plantCount) && plantCount > 0 ? plantCount : 0;
  const frac =
    Number.isFinite(wearFractionPerTurn) && wearFractionPerTurn > 0 ? wearFractionPerTurn : 0;
  const rawFacilitiesPerTurn = count * frac;
  return {
    wearPctPerTurn: frac * 100,
    rawFacilitiesPerTurn,
    rawFacilitiesPerDay: rawFacilitiesPerTurn * TURNS_PER_DAY,
  };
}

export interface SiteModifierLine {
  label: string;
  pp?: number;
  amountPerDay?: number;
  separate?: boolean;
}

export interface SiteModifiersSummary {
  /** Combined physical output multiplier (organisationalOutputFactor). */
  productivityMultiplier: number;
  productivityItems: { label: string; pp: number }[];
  stateMetrics: { label: string; pp: number; raw?: string }[];
  /** Net percentage of sold revenue from funded revenue effects (excludes separate subsidies). */
  revenueEffectsNetPp: number;
  revenueEffectsTotalPerDay: number;
  revenueItems: SiteModifierLine[];
  costSurchargesTotalPerDay: number;
  costItems: { label: string; amountPerDay: number }[];
}

export function buildSiteModifiersSummary(input: {
  stateConditionsPp: number;
  soeEfficiencyPp?: number;
  stateMetrics?: { label: string; pp: number; raw?: string }[];
  salesRevenuePerDay: number;
  revenueEffects?: readonly { key: string; label: string; anchor: number }[];
  subsidyReceivedPerDay?: number;
  rivalPayoutPerDay?: number;
  subsidyPp?: number;
  dominanceCostPerDay?: number;
  managementOverheadPerDay?: number;
  compliancePerDay?: number;
}): SiteModifiersSummary {
  const num = (v: number | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const stateConditionsPp = num(input.stateConditionsPp);
  const soeEfficiencyPp = Math.min(0, num(input.soeEfficiencyPp));

  const productivityMultiplier = organisationalOutputFactor({
    soeEfficiencyPp,
    regionalPp: stateConditionsPp,
  });

  const productivityItems: { label: string; pp: number }[] = [];
  if (Math.abs(stateConditionsPp) >= 0.05) {
    productivityItems.push({
      label: "State conditions",
      pp: Math.round(stateConditionsPp * 10) / 10,
    });
  }
  if (Math.abs(soeEfficiencyPp) >= 0.05) {
    productivityItems.push({
      label: "State enterprise efficiency",
      pp: Math.round(soeEfficiencyPp * 10) / 10,
    });
  }

  const salesRev = Math.max(0, num(input.salesRevenuePerDay));
  const revenueItems: SiteModifierLine[] = [];
  let revenueEffectsTotalPerDay = 0;
  for (const line of input.revenueEffects ?? []) {
    if (!Number.isFinite(line.anchor) || Math.abs(line.anchor) < 1e-6) continue;
    revenueEffectsTotalPerDay += line.anchor;
    const pp = salesRev > 0 ? (line.anchor / salesRev) * 100 : undefined;
    revenueItems.push({
      label: line.label,
      ...(pp != null ? { pp: Math.round(pp * 10) / 10 } : {}),
      amountPerDay: line.anchor,
    });
  }
  const subsidyAmt = Math.max(0, num(input.subsidyReceivedPerDay));
  if (subsidyAmt > 0) {
    const subsidyPp =
      typeof input.subsidyPp === "number" && input.subsidyPp > 0
        ? input.subsidyPp
        : salesRev > 0
          ? (subsidyAmt / salesRev) * 100
          : undefined;
    revenueItems.push({
      label: "Government subsidy (separate)",
      ...(subsidyPp != null ? { pp: Math.round(subsidyPp * 10) / 10 } : {}),
      amountPerDay: subsidyAmt,
      separate: true,
    });
  }
  const rivalPayout = Math.max(0, num(input.rivalPayoutPerDay));
  if (rivalPayout > 0) {
    revenueItems.push({
      label: "Share of monopoly charges (separate)",
      ...(salesRev > 0 ? { pp: Math.round((rivalPayout / salesRev) * 1000) / 10 } : {}),
      amountPerDay: rivalPayout,
      separate: true,
    });
  }
  const revenueEffectsNetPp =
    salesRev > 0 ? Math.round((revenueEffectsTotalPerDay / salesRev) * 1000) / 10 : 0;

  const costItems: { label: string; amountPerDay: number }[] = [];
  const dom = Math.max(0, num(input.dominanceCostPerDay));
  const ovh = Math.max(0, num(input.managementOverheadPerDay));
  const comp = Math.max(0, num(input.compliancePerDay));
  if (dom > 0) costItems.push({ label: "State dominance surcharge", amountPerDay: dom });
  if (ovh > 0) costItems.push({ label: "Management overhead", amountPerDay: ovh });
  if (comp > 0) costItems.push({ label: "Compliance", amountPerDay: comp });
  const costSurchargesTotalPerDay = dom + ovh + comp;

  return {
    productivityMultiplier,
    productivityItems,
    stateMetrics: (input.stateMetrics ?? []).filter((m) => Math.abs(m.pp) >= 0.01),
    revenueEffectsNetPp,
    revenueEffectsTotalPerDay,
    revenueItems,
    costSurchargesTotalPerDay,
    costItems,
  };
}
