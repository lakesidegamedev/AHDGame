import type { SectorDetail } from "../CorporationPageTypes";
import { sectorDisplayProfit } from "../sectorSortUtils";

/**
 * External+internal placed share threshold below which an active sector is
 * flagged on the Overview page as struggling to place its output.
 */
export const LOW_PLACEMENT_SHARE_THRESHOLD = 0.5;

/**
 * Delivery-limited share threshold at or above which low sales are caused by
 * freight or grid capacity rather than pricing or demand.
 */
export const DELIVERY_LIMITED_SHARE_THRESHOLD = 0.25;

export interface SectorIssueEntry {
  sectorId: string;
  label: string;
  placedShare: number | null;
  profitDaily: number;
}

export interface SectorHealthSummary {
  activeCount: number;
  lowSales: SectorIssueEntry[];
  deliveryLimited: SectorIssueEntry[];
  losing: SectorIssueEntry[];
  totalLossDaily: number;
}

function sectorLabel(sector: SectorDetail): string {
  const region = sector.displayName ?? sector.stateName;
  return `${region} ${sector.sectorLabel}`;
}

/**
 * Summarize active-sector sales and profit problems for the corporation
 * overview without generating inbox notifications.
 */
export function summarizeSectorHealth(sectors: readonly SectorDetail[]): SectorHealthSummary {
  const lowSales: SectorIssueEntry[] = [];
  const deliveryLimited: SectorIssueEntry[] = [];
  const losing: SectorIssueEntry[] = [];
  let activeCount = 0;
  let totalLossDaily = 0;

  for (const sector of sectors) {
    if (sector.mothballed || sector.embargoSuspended) continue;
    activeCount += 1;

    const profitDaily = sectorDisplayProfit(sector);
    const hasProduced =
      typeof sector.producedUnits === "number" &&
      Number.isFinite(sector.producedUnits) &&
      sector.producedUnits > 0;
    const placedShare =
      hasProduced && typeof sector.fillRate === "number" && Number.isFinite(sector.fillRate)
        ? Math.max(0, Math.min(1, sector.fillRate + (sector.ownSiteShare ?? 0)))
        : null;

    const entry: SectorIssueEntry = {
      sectorId: sector._id,
      label: sectorLabel(sector),
      placedShare,
      profitDaily,
    };

    if (placedShare != null && placedShare < LOW_PLACEMENT_SHARE_THRESHOLD) {
      const deliveryLimitedShare = sector.deliveryLimitedFraction ?? 0;
      if (deliveryLimitedShare >= DELIVERY_LIMITED_SHARE_THRESHOLD) {
        deliveryLimited.push(entry);
      } else {
        lowSales.push(entry);
      }
    }

    if (typeof sector.profit === "number" && Number.isFinite(profitDaily) && profitDaily < 0) {
      losing.push(entry);
      totalLossDaily += -profitDaily;
    }
  }

  lowSales.sort((a, b) => (a.placedShare ?? 1) - (b.placedShare ?? 1));
  deliveryLimited.sort((a, b) => (a.placedShare ?? 1) - (b.placedShare ?? 1));
  losing.sort((a, b) => a.profitDaily - b.profitDaily);

  return {
    activeCount,
    lowSales,
    deliveryLimited,
    losing,
    totalLossDaily,
  };
}
