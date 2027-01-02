import { freeOwnSupply } from "@/lib/corporations/rules/freeOwnSupply";
import type { CorporateSector } from "@/lib/db/types";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { decisionProfit } from "@/lib/market/producerMarket/internalTransferPricingRules";

export interface SectorProfitInfo {
  sector: CorporateSector;
  income: number;
  margin: number;
  isProfitable: boolean;
  marginCategory: "loss" | "thin" | "healthy" | "strong";
}

/**
 * Classifies the last measured result of each sector for NPP decisions. With
 * `managementAccounts` (own-site deliveries at market value), a plant is read
 * on its management account (decisionProfit), so output its own company took
 * is not a loss and the receiving site carries the charge. Pass the exchange
 * rate to count goods handed over free the same way.
 */
export function analyzeSectorProfitability(
  sectors: CorporateSector[],
  preferPhysicalPnl = false,
  managementAccounts = false,
  hostPerAnchorOf?: (sector: CorporateSector) => number
): SectorProfitInfo[] {
  return sectors.map((sector) => {
    const booked = preferPhysicalPnl ? sector.plantsPnl : undefined;
    const account = booked
      ? managementAccounts
        ? {
            revenue: booked.revenue + Math.max(0, booked.internalSupplyIncome ?? 0),
            profit: decisionProfit(booked, true),
          }
        : booked
      : undefined;
    const handed = account && hostPerAnchorOf ? freeOwnSupply(sector) : null;
    const perDay = handed && hostPerAnchorOf ? hostPerAnchorOf(sector) * TURNS_PER_DAY : 0;
    const physicalPnl =
      account && handed
        ? {
            revenue: account.revenue + handed.given * perDay,
            profit: account.profit + (handed.given - handed.taken) * perDay,
          }
        : account;
    const revenue = physicalPnl?.revenue ?? sector.revenue ?? 0;
    const margin =
      physicalPnl && physicalPnl.revenue > 0
        ? (100 * physicalPnl.profit) / physicalPnl.revenue
        : (sector.effectiveProfitMargin ?? sector.profitMargin ?? 0);
    const income = physicalPnl?.profit ?? revenue * (margin / 100);
    const isProfitable = income > 0;
    const marginCategory: SectorProfitInfo["marginCategory"] =
      margin < 0 ? "loss" : margin < 10 ? "thin" : margin < 25 ? "healthy" : "strong";
    return { sector, income, margin, isProfitable, marginCategory };
  });
}

/** NPP decision read: physical P&L when plants are on, management accounts at stage 3. */
export function nppSectorProfitability(
  sectors: CorporateSector[],
  plants?: { enabled?: boolean; captiveMarketValue?: boolean },
  hostPerAnchorOf?: (sector: CorporateSector) => number
): SectorProfitInfo[] {
  return analyzeSectorProfitability(
    sectors,
    plants?.enabled === true,
    plants?.captiveMarketValue === true,
    hostPerAnchorOf
  );
}
