/**
 * Automatic expansion: which of a company's sites deserves the next plant, and
 * how much money it may use. Player companies, autopilot and NPP companies all
 * rank their sites with this.
 *
 * A site is judged by amounts, never by a demand-to-supply ratio. Three buyers
 * for one unit looks like a desperate shortage as a ratio, but it is two units:
 * one plant floods it and the price collapses next turn. So a shortage counts
 * only when it could fill a whole plant, and sites are compared in money.
 *
 * Pure: plain data in, plain data out.
 */

/** What the next plant chases: the most extra profit, or the largest shortage. */
export type ExpansionFocus = "profit" | "shortage";

export interface ExpansionOrder {
  turn: number;
  sectorId: string;
  plants: number;
  units: number;
  costAnchor: number;
}

/** Why nothing was ordered on the last turn. */
export type ExpansionHold =
  /** A site is worth a plant, and the savings do not cover one yet. */
  | "saving"
  /** No site sells well, earns and has room for a whole plant. */
  | "no_room"
  /** Cash is at or under the amount the company keeps back. */
  | "cash";

/** A company's standing expansion order, stored on the corporation. */
export interface CorporationExpansion {
  /** Share of revenue set aside each turn, in percent. 0 is off. */
  sharePct: number;
  focus: ExpansionFocus;
  /** Set aside and not spent yet, in anchor money. Part of company cash, not a separate account. */
  savedAnchor?: number;
  /** Missing units last seen at each site, so a one-turn spike is not built for. */
  seen?: Record<string, number>;
  hold?: ExpansionHold | null;
  /** Site being saved for while `hold` is "saving". */
  nextSectorId?: string | null;
  nextCostAnchor?: number | null;
  /** Everything ordered on the last turn that ordered anything. */
  lastOrders?: ExpansionOrder[];
}

export const EXPANSION_MAX_SHARE_PCT = 50;

/**
 * What a newly founded company starts with. It only builds where a site earns and a
 * lasting shortage would keep a whole plant busy, so a company nobody tunes still
 * grows, and the CEO can turn it off or up with one slider.
 */
export const FOUNDING_EXPANSION: CorporationExpansion = { sharePct: 10, focus: "profit" };

/** Share of a shortage one company may order for in one turn; the rest is left to rivals and the next reading. */
const EXPANSION_SHORTAGE_SHARE = 0.5;

/** Whether an amount of missing supply could keep a whole plant busy. */
export function fillsWholePlant(missingUnits: number, plantUnits: number): boolean {
  return missingUnits > 0 && plantUnits > 0 && missingUnits >= plantUnits;
}

/**
 * The shortage that has lasted: the smaller of this turn's reading and last
 * turn's. A site with no earlier reading waits one turn.
 */
export function lastingShortage(now: number | null, before: number | undefined): number {
  if (now === null || !Number.isFinite(now) || before === undefined) return 0;
  return Math.max(0, Math.min(now, before));
}

/** Whole plants worth ordering for a shortage: half of it, at least one, none if it is under a plant. */
export function plantsForShortage(missingUnits: number, plantUnits: number): number {
  if (!fillsWholePlant(missingUnits, plantUnits)) return 0;
  return Math.max(1, Math.floor((missingUnits * EXPANSION_SHORTAGE_SHARE) / plantUnits));
}

/**
 * What an order is worth, in money a turn. "profit" is the extra profit its
 * sellable units would earn; "shortage" is the sales the whole shortage stands
 * for. Both are amounts in one currency, so a small market never outranks a big
 * one for having an extreme price.
 */
export function expansionWorth(input: {
  focus: ExpansionFocus;
  orderUnits: number;
  missingUnits: number;
  /** Sales and profit for each unit of running capacity, in one currency. */
  salesPerUnit: number;
  profitPerUnit: number;
}): number {
  const units =
    input.focus === "shortage"
      ? Math.max(0, input.missingUnits)
      : Math.max(0, Math.min(input.orderUnits, input.missingUnits));
  const perUnit = input.focus === "shortage" ? input.salesPerUnit : input.profitPerUnit;
  return Number.isFinite(perUnit) ? units * Math.max(0, perUnit) : 0;
}

/** Money expansion may use this turn: last turn's savings plus this turn's share, never more than spare cash. */
export function expansionFunds(input: {
  savedLocal: number;
  revenuePerTurnLocal: number;
  sharePct: number;
  spareCashLocal: number;
}): number {
  const share = Math.max(0, Math.min(EXPANSION_MAX_SHARE_PCT, input.sharePct)) / 100;
  const wanted = Math.max(0, input.savedLocal) + Math.max(0, input.revenuePerTurnLocal) * share;
  return Math.min(wanted, Math.max(0, input.spareCashLocal));
}

/** Turns until the next plant is paid for, or null when it never will be at this rate. */
export function turnsToAfford(
  costLeft: number,
  revenuePerTurn: number,
  sharePct: number
): number | null {
  if (!(costLeft > 0)) return 0;
  const perTurn = (revenuePerTurn * sharePct) / 100;
  return perTurn > 0 ? Math.ceil(costLeft / perTurn) : null;
}
