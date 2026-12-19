import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import type { InputBlocker, InputReceipt } from "@/lib/market/producerMarket/rules/inputReceipt";

/** Smallest missing share of the need that counts as a shortage. */
export const INPUT_SHORT_SHARE = 0.001;

/** One input's last settled turn on the same daily basis as the sector's flow rows. */
export interface InputShortageReading {
  turn: number;
  neededPerDay: number;
  arrivedPerDay: number;
  missingPerDay: number;
  /** Units a day that came from the company's own sites. Absent on older receipts or when none did. */
  ownSitePerDay?: number;
  /** Units a day delivered via corporate group priority. Absent when none did. */
  groupSupplyPerDay?: number;
  /** Gross market value (anchor per day) of group-priority deliveries. */
  groupGrossAnchorPerDay?: number;
  /** Settled intra-group rebate (anchor per day) refunded for group-priority deliveries. */
  groupRebateAnchorPerDay?: number;
  blocker?: InputBlocker;
}

export interface GroupSupplyInputReading {
  commodity: string;
  unitsPerDay: number;
  grossAnchorPerDay: number;
  rebateAnchorPerDay: number;
}

/**
 * Last turn's needed, arrived and missing units for one input, in units a day
 * (receipts are per turn). Null when the receipt carries no row for it, such
 * as a receipt written before per-input receipts existed.
 */
export function inputShortageReading(
  receipts: readonly InputReceipt[] | null | undefined,
  commodity: string,
  turn: number,
  groupInput?: GroupSupplyInputReading | null
): InputShortageReading | null {
  const row = receipts?.find((r) => r.commodity === commodity);
  if (!row) return null;
  const missingShare = row.neededUnits > 0 ? row.missingUnits / row.neededUnits : 0;
  const short = missingShare > INPUT_SHORT_SHARE;
  const hasGroup = groupInput != null && groupInput.unitsPerDay > 0;
  return {
    turn,
    neededPerDay: row.neededUnits * TURNS_PER_DAY,
    arrivedPerDay: row.arrivedUnits * TURNS_PER_DAY,
    missingPerDay: short ? row.missingUnits * TURNS_PER_DAY : 0,
    ...(row.ownSiteUnits && row.ownSiteUnits > 0
      ? { ownSitePerDay: row.ownSiteUnits * TURNS_PER_DAY }
      : {}),
    ...(hasGroup
      ? {
          groupSupplyPerDay: groupInput.unitsPerDay,
          groupGrossAnchorPerDay: Math.max(0, groupInput.grossAnchorPerDay),
          groupRebateAnchorPerDay: Math.max(0, groupInput.rebateAnchorPerDay),
        }
      : {}),
    ...(short && row.blocker ? { blocker: row.blocker } : {}),
  };
}

/** Plain-words reason for a blocker, for the shortage row. */
export function inputBlockerText(blocker: InputBlocker): string {
  switch (blocker) {
    case "sold_out":
      return "Sellers had none left to sell.";
    case "price_above_limit":
      return "Every offer was priced above your limit.";
    case "not_delivered":
      return "Supply was on offer within your limit but did not reach this plant. Check freight, the trade lane and your funds.";
    case "no_offers":
      return "Nobody offered this good in this market.";
    case "not_eligible":
      return "Supply was on offer within your limit, but only from sellers this plant cannot buy from because of trade routes, embargoes or tariffs.";
    case "buyer_budget":
      return "Supply was on offer within your limit, but the company's funds for this order ran out.";
    case "freight_capacity":
      return "Freight capacity ran out. Carriers had no more to sell.";
  }
}

export interface InputSourceSplit {
  ownSitePerDay: number;
  boughtPerDay: number;
  /** Every unit came from own sites, so there is no purchase price to show. */
  allOwnSite: boolean;
}

/**
 * How a row's daily units divide between the company's own sites and purchases.
 * Null when no own-site units were recorded, so older receipts keep the plain row.
 */
export function inputSourceSplit(
  unitsPerDay: number,
  ownSitePerDay: number | null | undefined
): InputSourceSplit | null {
  if (!(typeof ownSitePerDay === "number" && ownSitePerDay > 0)) return null;
  const own = Math.min(ownSitePerDay, Math.max(unitsPerDay, ownSitePerDay));
  const bought = Math.max(0, unitsPerDay - own);
  return {
    ownSitePerDay: own,
    boughtPerDay: bought,
    allOwnSite: bought <= 1e-9 * Math.max(1, unitsPerDay),
  };
}
