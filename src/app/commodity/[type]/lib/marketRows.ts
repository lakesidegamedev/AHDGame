/**
 * The rows behind a market's totals: who offered the supply, who ordered the
 * demand and who received the fills, by kind of account, plus imports and
 * exports. Every block's rows add up to the total it shows. Pure.
 */
import type { FundedCountryMarket } from "@/lib/market/producerMarket/fundedCountryViewRules";
import {
  MARKET_ACCOUNT_KINDS,
  MARKET_KIND_LABELS,
  type MarketAccountKind,
  type UnitsByKind,
} from "@/lib/market/producerMarket/marketAttributionRules";

export interface MarketRow {
  key: string;
  label: string;
  units: number;
}

export interface MarketRowBlock {
  rows: MarketRow[];
  total: number;
}

export interface MarketRows {
  /** Who offered: rows add up to `supply.total`, the market's supply. */
  supply: MarketRowBlock;
  /** Who ordered: rows add up to `demand.total`, the market's demand. */
  demand: MarketRowBlock;
  /** Who received: rows add up to `received.total`; null when fills were not recorded. */
  received: MarketRowBlock | null;
  /** Units bought from other countries; null for the world, where trade nets out. */
  imports: number | null;
  /** Units sold to other countries; null for the world. */
  exports: number | null;
  /** World only: units that crossed a border, already counted once above. */
  crossBorder: number | null;
}

const KIND_ORDER: readonly MarketAccountKind[] = MARKET_ACCOUNT_KINDS;

function block(
  split: UnitsByKind | undefined,
  total: number,
  side: "sellers" | "buyers",
  unattributedLabel: string
): MarketRowBlock {
  const rows: MarketRow[] = [];
  for (const kind of KIND_ORDER) {
    const units = split?.[kind] ?? 0;
    if (!(units > 0)) continue;
    rows.push({ key: kind, label: MARKET_KIND_LABELS[kind][side], units });
  }
  // A book written before attribution has no split: one honest row.
  if (!split && total > 0)
    rows.push({ key: "unattributed", label: unattributedLabel, units: total });
  return { rows, total };
}

/**
 * Rows for one market view. `world` is true for the world market, where
 * imports and exports between countries are internal and shown only as a
 * note. Returns null when the market has no funded book (no rows to show).
 */
export function marketRows(
  market: FundedCountryMarket | null | undefined,
  options: { world: boolean; crossBorder?: number }
): MarketRows | null {
  if (!market) return null;
  return {
    supply: withStockRow(
      block(market.supplyBy, market.supply, "sellers", "Local offers"),
      market.carriedStock
    ),
    demand: block(market.demandBy, market.demand, "buyers", "Local orders"),
    received:
      market.filled === null ? null : block(market.filledBy, market.filled, "buyers", "Received"),
    imports: options.world ? null : market.imports,
    exports: options.world ? null : market.exports,
    crossBorder: options.world ? (options.crossBorder ?? null) : null,
  };
}

/** Label of the companies' new output when stock from earlier turns is shown apart. */
export const NEW_OUTPUT_LABEL = "Player and AI companies, made this turn";
/** Label of plants' unsold stock from earlier turns offered again. */
export const CARRIED_STOCK_LABEL = "Unsold stock from earlier turns";

/**
 * The company row split into this turn's output and stock carried from
 * earlier turns, so an old stock overhang is not read as new overproduction.
 * The block still adds up to the same total.
 */
function withStockRow(supply: MarketRowBlock, stock: number | undefined): MarketRowBlock {
  const i = supply.rows.findIndex((r) => r.key === "company");
  if (i < 0 || !(stock != null && stock > 0)) return supply;
  const company = supply.rows[i]!;
  const old = Math.min(stock, company.units);
  const rows = [...supply.rows];
  rows.splice(
    i,
    1,
    { key: "companyNew", label: NEW_OUTPUT_LABEL, units: company.units - old },
    { key: "carriedStock", label: CARRIED_STOCK_LABEL, units: old }
  );
  return { ...supply, rows };
}

/**
 * How offers compared with orders once old stock is set apart: new output
 * against orders decides whether a market is oversupplied, and stock is a
 * separate overhang. Ratios are offers over orders; null without orders.
 */
export function newOutputBalance(market: {
  supply: number;
  demand: number;
  carriedStock?: number;
}): { newSupply: number; stock: number; newRatio: number | null; totalRatio: number | null } {
  const stock = Math.max(0, Math.min(market.carriedStock ?? 0, market.supply));
  const newSupply = market.supply - stock;
  return {
    newSupply,
    stock,
    newRatio: market.demand > 0 ? newSupply / market.demand : null,
    totalRatio: market.demand > 0 ? market.supply / market.demand : null,
  };
}

/** Sum of a block's rows. */
export function rowsTotal(rows: readonly MarketRow[]): number {
  return rows.reduce((sum, r) => sum + r.units, 0);
}

/**
 * Producer or consumer list rows that add up to the market total: the
 * companies listed, then every other kind of seller or buyer. The company
 * part is the split's company figure, so a list that lacks a company (a
 * corporation renamed or removed) shows the difference as "Other companies".
 */
export function listRowsWithOthers(
  companies: readonly { units: number }[],
  split: UnitsByKind | undefined,
  side: "sellers" | "buyers"
): MarketRow[] | null {
  if (!split) return null;
  const listed = companies.reduce((sum, c) => sum + Math.max(0, c.units), 0);
  const companyTotal = split.company ?? 0;
  const rows: MarketRow[] = [];
  const unlisted = companyTotal - listed;
  if (unlisted > 1e-6 * Math.max(1, companyTotal))
    rows.push({ key: "otherCompanies", label: "Other companies", units: unlisted });
  for (const kind of KIND_ORDER) {
    if (kind === "company") continue;
    const units = split[kind] ?? 0;
    if (units > 0) rows.push({ key: kind, label: MARKET_KIND_LABELS[kind][side], units });
  }
  return rows;
}

/** One coloured part of a supply, demand or received bar. */
export interface Segment {
  label: string;
  units: number;
  className: string;
}

const SELLER_SHADES = [
  "bg-success",
  "bg-success/70",
  "bg-success/55",
  "bg-success/40",
  "bg-success/30",
];
const BUYER_SHADES = [
  "bg-info",
  "bg-info/80",
  "bg-info/65",
  "bg-info/50",
  "bg-info/40",
  "bg-info/30",
];

function shaded(rows: readonly MarketRow[], shades: readonly string[]): Segment[] {
  return rows.map((r, i) => ({
    label: r.label,
    units: r.units,
    className: shades[Math.min(i, shades.length - 1)]!,
  }));
}

/**
 * The bar's segments. With a funded book, supply is split by who offered it
 * plus imports, demand by who ordered it plus substitution orders and
 * exports, and received by who got it, so each row's parts add up to the
 * total it shows. Background economy sellers and buyers are their own parts.
 */
export function balanceParts({
  supply,
  demand,
  imports,
  market,
  world,
}: {
  supply: number;
  demand: number;
  imports?: number | null;
  market?: FundedCountryMarket | null;
  world: boolean;
}): { supplyParts: Segment[]; demandParts: Segment[]; receivedParts: Segment[] | null } {
  const rows = marketRows(market, { world });
  if (market && rows) {
    const supplyParts = shaded(rows.supply.rows, SELLER_SHADES);
    if (!world && market.imports > 0)
      supplyParts.push({ label: "Imports", units: market.imports, className: "bg-success/20" });
    const demandParts = shaded(rows.demand.rows, BUYER_SHADES);
    if (market.spilloverRequested > 0)
      demandParts.push({
        label: "Substitution orders",
        units: market.spilloverRequested,
        className: "bg-info/25",
      });
    if (!world && market.exports > 0)
      demandParts.push({ label: "Exports", units: market.exports, className: "bg-info/20" });
    return {
      supplyParts,
      demandParts,
      receivedParts: rows.received ? shaded(rows.received.rows, BUYER_SHADES) : null,
    };
  }
  const importsKnown = typeof imports === "number" && imports > 0;
  return {
    supplyParts: importsKnown
      ? [
          { label: "Local offers", units: supply, className: "bg-success" },
          { label: "Imports", units: imports ?? 0, className: "bg-success/45" },
        ]
      : [{ label: "Offered", units: supply, className: "bg-success" }],
    demandParts: [{ label: "Ordered", units: demand, className: "bg-info" }],
    receivedParts: null,
  };
}

/**
 * Whole units for a total and its parts, rounded so the parts shown add up
 * exactly to the total shown (largest remainder). Negative parts count as 0.
 */
export function wholeUnitsAddingUp(parts: readonly number[]): { total: number; parts: number[] } {
  const clean = parts.map((u) => (Number.isFinite(u) && u > 0 ? u : 0));
  const total = Math.round(clean.reduce((sum, u) => sum + u, 0));
  const floors = clean.map(Math.floor);
  let left = total - floors.reduce((sum, u) => sum + u, 0);
  const order = clean
    .map((u, i) => ({ i, rest: u - Math.floor(u) }))
    .sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    floors[i]! += 1;
    left -= 1;
  }
  return { total, parts: floors };
}

/** A whole number of units with thousands separators, e.g. "11,758 campaigns". */
export function formatWholeUnits(units: number, unit: string): string {
  return `${Math.round(units).toLocaleString("en-US")} ${unit}`;
}

/** Labelled rows and their total as whole units that add up exactly. */
export function wholeUnitRows(
  parts: readonly { label: string; units: number }[],
  unit: string
): { total: string; rows: { label: string; value: string }[] } {
  const whole = wholeUnitsAddingUp(parts.map((p) => p.units));
  return {
    total: formatWholeUnits(whole.total, unit),
    rows: parts.map((p, i) => ({ label: p.label, value: formatWholeUnits(whole.parts[i]!, unit) })),
  };
}

export interface CorpParticipantInput {
  corpId: string;
  name: string;
  typeLabel?: string;
  sequentialId?: number;
  logoUrl?: string;
  units: number;
}

export interface SyntheticConsumerInput {
  name: string;
  units: number;
  receivedUnits?: number;
  description?: string;
}

export type RankedProducerRow =
  | {
      kind: "company";
      key: string;
      corpId: string;
      sequentialId?: number;
      logoUrl?: string;
      name: string;
      typeLabel?: string;
      units: number;
    }
  | {
      kind: "other";
      key: string;
      label: string;
      badge: string;
      units: number;
    };

export type RankedConsumerRow =
  | {
      kind: "company";
      key: string;
      corpId: string;
      sequentialId?: number;
      logoUrl?: string;
      name: string;
      typeLabel?: string;
      units: number;
    }
  | {
      kind: "households";
      key: string;
      countryId?: string;
      label: string;
      units: number;
    }
  | {
      kind: "other";
      key: string;
      countryId?: string;
      label: string;
      badge: string;
      units: number;
    };

const SHORT_KIND_BADGES: Record<MarketAccountKind, string> = {
  company: "Companies",
  households: "Households",
  publicBuyer: "Government",
  investmentBuyer: "Construction",
  backgroundEconomy: "Background",
  wideEconomy: "Background",
  other: "Other",
};

/**
 * Producers ranked largest first by volume. When settled with a funded split,
 * non-company supply sources and unlisted companies join the same list so all
 * rows add up to `market.supply`.
 */
export function buildRankedProducers(input: {
  producers: readonly CorpParticipantInput[];
  market?: FundedCountryMarket | null;
  settled: boolean;
}): { rows: RankedProducerRow[]; total: number } {
  const rows: RankedProducerRow[] = input.producers
    .filter((c) => c.units > 0)
    .map((c) => ({
      kind: "company" as const,
      key: `corp-${c.corpId}`,
      corpId: c.corpId,
      sequentialId: c.sequentialId,
      logoUrl: c.logoUrl,
      name: c.name,
      typeLabel: c.typeLabel,
      units: c.units,
    }));

  if (input.settled && input.market?.supplyBy) {
    const extra = listRowsWithOthers(input.producers, input.market.supplyBy, "sellers") ?? [];
    for (const r of extra) {
      if (!(r.units > 0)) continue;
      rows.push({
        kind: "other",
        key: `src-${r.key}`,
        label: r.label,
        badge:
          r.key === "otherCompanies"
            ? "Companies"
            : (SHORT_KIND_BADGES[r.key as MarketAccountKind] ?? "Market"),
        units: r.units,
      });
    }
    rows.sort((a, b) => b.units - a.units);
    return { rows, total: input.market.supply };
  }

  rows.sort((a, b) => b.units - a.units);
  const total = rows.reduce((sum, r) => sum + r.units, 0);
  return { rows, total };
}

/**
 * Consumers ranked largest first by volume: companies, households by country,
 * governments by country, construction buyers, and background economy in one
 * order-of-magnitude list. With a settled split, all rows add up to `market.demand`.
 */
export function buildRankedConsumers(input: {
  consumers: readonly CorpParticipantInput[];
  market?: FundedCountryMarket | null;
  countryBooks?: Readonly<Record<string, FundedCountryMarket>> | null;
  activeCountry?: string | null;
  countryName?: (countryId: string) => string;
  syntheticDemandSources?: readonly SyntheticConsumerInput[];
  marketDemand?: number;
  settled: boolean;
}): { rows: RankedConsumerRow[]; total: number } {
  const labelCountry = input.countryName ?? ((id: string) => id);
  const rows: RankedConsumerRow[] = input.consumers
    .filter((c) => c.units > 0)
    .map((c) => ({
      kind: "company" as const,
      key: `corp-${c.corpId}`,
      corpId: c.corpId,
      sequentialId: c.sequentialId,
      logoUrl: c.logoUrl,
      name: c.name,
      typeLabel: c.typeLabel,
      units: c.units,
    }));

  if (input.settled && input.market?.demandBy) {
    const split = input.market.demandBy;
    const listedCompany = rows.reduce((sum, r) => sum + r.units, 0);
    const companyTotal = split.company ?? 0;
    const unlistedCompanies = companyTotal - listedCompany;
    if (unlistedCompanies > 1e-6 * Math.max(1, companyTotal)) {
      rows.push({
        kind: "other",
        key: "src-otherCompanies",
        label: "Other companies",
        badge: "Companies",
        units: unlistedCompanies,
      });
    }

    const pushCountryAccount = (
      kind: "households" | "publicBuyer",
      suffix: string,
      fallbackLabel: string,
      residualLabel: string
    ) => {
      const totalForKind = split[kind] ?? 0;
      if (!(totalForKind > 0)) return;
      if (input.activeCountry) {
        if (kind === "households") {
          rows.push({
            kind: "households",
            key: `hh-${input.activeCountry}`,
            countryId: input.activeCountry,
            label: `${labelCountry(input.activeCountry)} ${suffix}`,
            units: totalForKind,
          });
        } else {
          rows.push({
            kind: "other",
            key: `gov-${input.activeCountry}`,
            countryId: input.activeCountry,
            label: `${labelCountry(input.activeCountry)} ${suffix}`,
            badge: "Government",
            units: totalForKind,
          });
        }
        return;
      }
      if (input.countryBooks) {
        let accounted = 0;
        for (const [countryId, book] of Object.entries(input.countryBooks)) {
          const units = book.demandBy?.[kind] ?? 0;
          if (!(units > 0)) continue;
          accounted += units;
          if (kind === "households") {
            rows.push({
              kind: "households",
              key: `hh-${countryId}`,
              countryId,
              label: `${labelCountry(countryId)} ${suffix}`,
              units,
            });
          } else {
            rows.push({
              kind: "other",
              key: `gov-${countryId}`,
              countryId,
              label: `${labelCountry(countryId)} ${suffix}`,
              badge: "Government",
              units,
            });
          }
        }
        const residual = totalForKind - accounted;
        if (residual > 1e-6 * Math.max(1, totalForKind)) {
          if (kind === "households") {
            rows.push({
              kind: "households",
              key: "hh-other",
              label: residualLabel,
              units: residual,
            });
          } else {
            rows.push({
              kind: "other",
              key: "gov-other",
              label: residualLabel,
              badge: "Government",
              units: residual,
            });
          }
        }
        return;
      }
      if (kind === "households") {
        rows.push({ kind: "households", key: "hh-all", label: fallbackLabel, units: totalForKind });
      } else {
        rows.push({
          kind: "other",
          key: "gov-all",
          label: fallbackLabel,
          badge: "Government",
          units: totalForKind,
        });
      }
    };

    pushCountryAccount("households", "Households", "Households", "Other households");
    pushCountryAccount("publicBuyer", "Government", "Governments", "Other governments");

    for (const kind of ["investmentBuyer", "backgroundEconomy", "wideEconomy", "other"] as const) {
      const units = split[kind] ?? 0;
      if (!(units > 0)) continue;
      rows.push({
        kind: "other",
        key: `src-${kind}`,
        label: MARKET_KIND_LABELS[kind].buyers,
        badge: SHORT_KIND_BADGES[kind],
        units,
      });
    }

    rows.sort((a, b) => b.units - a.units);
    return { rows, total: input.market.demand };
  }

  for (const s of input.syntheticDemandSources ?? []) {
    if (!(s.units > 0)) continue;
    const isHouseholds = s.name.toLowerCase().includes("household");
    if (isHouseholds) {
      rows.push({
        kind: "households",
        key: `syn-${s.name}`,
        label: s.name,
        units: s.units,
      });
    } else {
      rows.push({
        kind: "other",
        key: `syn-${s.name}`,
        label: s.name,
        badge: s.receivedUnits != null ? "Buyer" : "System",
        units: s.units,
      });
    }
  }

  if (
    input.marketDemand != null &&
    input.marketDemand > 0 &&
    (input.syntheticDemandSources ?? []).some((s) => s.receivedUnits != null)
  ) {
    const listed = rows.reduce((sum, r) => sum + r.units, 0);
    const unlisted = Math.round((input.marketDemand - listed) * 100) / 100;
    if (unlisted > 0) {
      rows.push({
        kind: "other",
        key: "syn-unlisted",
        label: "Other buyers",
        badge: "Unlisted",
        units: unlisted,
      });
    }
  }

  rows.sort((a, b) => b.units - a.units);
  const total =
    input.marketDemand != null && input.marketDemand > 0
      ? Math.max(
          input.marketDemand,
          rows.reduce((sum, r) => sum + r.units, 0)
        )
      : rows.reduce((sum, r) => sum + r.units, 0);
  return { rows, total };
}
