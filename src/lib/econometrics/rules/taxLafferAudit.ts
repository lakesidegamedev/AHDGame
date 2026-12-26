/**
 * Pure audit of tax laws, era Laffer revenue caps, consumption-tax GDP growth
 * drag, and tariff trade-growth drag using the game's live rule formulas.
 */

import { applyEraRevenueCap, eraRevenueCapKneePercent } from "@/lib/budget/rules/revenueCap";
import { tradeGrowthNode } from "@/lib/metricEngine/registry/economic";
import { getCatalog } from "@/lib/politicalLegislation/catalog";
import { LAW_COUNTRY_IDS, type LawCountryId } from "@/lib/politicalLegislation/types";
import { computeConsumptionTaxAdjustedGrowthRate } from "@/lib/turn/gdpGrowth";
import type { BalanceFlag } from "./redFlags";

interface LafferPoint {
  rawSharePct: number;
  effectiveSharePct: number;
  haircutPct: number;
  marginalYieldPerDollar: number | null;
}

interface CountryLafferCurve {
  countryId: LawCountryId;
  kneePct: number;
  points: LafferPoint[];
}

interface SalesTaxDragPoint {
  salesTaxPct: number;
  growthRate: number;
  growthDragPp: number;
}

interface CountrySalesTaxDrag {
  countryId: LawCountryId;
  neutralGrowthBaseline: number;
  points: SalesTaxDragPoint[];
}

interface TariffDragPoint {
  tariffPct: number;
  tradeGrowth: number;
  impliedSectorGrowthDragPp: number;
}

interface TaxSliderAuditRow {
  countryId: LawCountryId;
  lawId: string;
  taxType: string;
  minRate: number;
  maxRate: number;
  step: number;
  baselineRate: number;
  span: number;
}

export interface TaxLafferAuditReport {
  year: number;
  lafferCurves: CountryLafferCurve[];
  salesTaxDrag: CountrySalesTaxDrag[];
  tariffDrag: TariffDragPoint[];
  tariffNegativeAtPct: number | null;
  taxSlidersAudited: number;
  taxSliders: TaxSliderAuditRow[];
  flags: BalanceFlag[];
}

const RAW_SHARES = [0.2, 0.3, 0.4, 0.45, 0.5, 0.6, 0.7] as const;
const SALES_TAX_RATES = [0, 5, 10, 15, 20, 25, 30, 40] as const;
const TARIFF_RATES = [0, 5, 10, 15, 20, 30, 40, 50] as const;
const BASE_SECTOR_GROWTH = 2.5;
const TRADE_NX_WEIGHT = 0.15;

export function runTaxLafferAudit(
  options: { countries?: readonly LawCountryId[]; year?: number } = {}
): TaxLafferAuditReport {
  const countries = options.countries ?? LAW_COUNTRY_IDS;
  const year = options.year ?? 2027;
  const flags: BalanceFlag[] = [];

  const lafferCurves: CountryLafferCurve[] = countries.map((countryId) => {
    const kneePct = eraRevenueCapKneePercent(countryId);
    const points: LafferPoint[] = [];
    for (let i = 0; i < RAW_SHARES.length; i++) {
      const share = RAW_SHARES[i];
      const raw = share * 100;
      const effective = applyEraRevenueCap(raw, 100, year, countryId);
      const prev = i > 0 ? points[i - 1] : null;
      const marginalYieldPerDollar =
        prev !== null && raw > prev.rawSharePct
          ? (effective - prev.effectiveSharePct) / (raw - prev.rawSharePct)
          : null;
      points.push({
        rawSharePct: raw,
        effectiveSharePct: effective,
        haircutPct: raw > 0 ? ((raw - effective) / raw) * 100 : 0,
        marginalYieldPerDollar,
      });
    }
    return { countryId, kneePct, points };
  });

  const salesTaxDrag: CountrySalesTaxDrag[] = countries.map((countryId) => {
    const points: SalesTaxDragPoint[] = SALES_TAX_RATES.map((rate) => {
      const adj = computeConsumptionTaxAdjustedGrowthRate(BASE_SECTOR_GROWTH, rate, 0, countryId);
      return {
        salesTaxPct: rate,
        growthRate: adj,
        growthDragPp: adj - BASE_SECTOR_GROWTH,
      };
    });
    return {
      countryId,
      neutralGrowthBaseline: BASE_SECTOR_GROWTH,
      points,
    };
  });

  const tariffDrag: TariffDragPoint[] = TARIFF_RATES.map((tariff) => {
    const tradeGrowth = tradeGrowthNode.compute
      ? tradeGrowthNode.compute({
          current: { "economic.manufacturingCompetitiveness": 60 },
          prev: {},
          prevSimBaseline: {},
          providers: {
            fiscalTradeInputs: {
              tariff,
              foreignCorporateTax: 0,
              ftaPartnerCount: 0,
              blocMember: false,
              forexStrength: 0,
            },
          },
          spending: {},
          policyValue: 2.5,
        })
      : 2.5;
    return {
      tariffPct: tariff,
      tradeGrowth,
      impliedSectorGrowthDragPp: TRADE_NX_WEIGHT * (tradeGrowth - 2.5),
    };
  });
  const tariffNegativeAtPct = tariffDrag.find((p) => p.tradeGrowth < 0)?.tariffPct ?? null;

  const taxSliders: TaxSliderAuditRow[] = [];
  for (const countryId of countries) {
    const kneePct = eraRevenueCapKneePercent(countryId);
    for (const law of getCatalog(countryId, year)) {
      if (law.kind !== "tax" || !law.taxPolicy) continue;
      const tp = law.taxPolicy;
      const span = tp.maxRate - tp.minRate;
      taxSliders.push({
        countryId,
        lawId: law.id,
        taxType: tp.taxType,
        minRate: tp.minRate,
        maxRate: tp.maxRate,
        step: tp.step,
        baselineRate: tp.baselineRate,
        span,
      });

      if (tp.maxRate <= tp.minRate || tp.step <= 0) {
        flags.push({
          severity: "critical",
          code: "DEAD_LEVER",
          subject: `${countryId}:${law.id}`,
          countryId,
          summary: `Tax slider has no usable range (min=${tp.minRate}, max=${tp.maxRate}, step=${tp.step}).`,
          details: { minRate: tp.minRate, maxRate: tp.maxRate, step: tp.step },
        });
      } else if (tp.baselineRate < tp.minRate || tp.baselineRate > tp.maxRate) {
        flags.push({
          severity: "critical",
          code: "NEGATIVE_OR_INVERTED",
          subject: `${countryId}:${law.id}`,
          countryId,
          summary: `Tax baselineRate (${tp.baselineRate}) sits outside slider bounds [${tp.minRate}, ${tp.maxRate}].`,
          details: { baselineRate: tp.baselineRate, minRate: tp.minRate, maxRate: tp.maxRate },
        });
      } else if (tp.maxRate > kneePct) {
        flags.push({
          severity: "warn",
          code: "TERRIBLE_MARGINAL_ROI",
          subject: `${countryId}:${law.id}`,
          countryId,
          summary: `Max rate ${tp.maxRate}% exceeds era Laffer knee (${kneePct}%), where extra revenue faces 60% compression.`,
          details: { maxRate: tp.maxRate, kneePct },
        });
      }
    }
  }

  return {
    year,
    lafferCurves,
    salesTaxDrag,
    tariffDrag,
    tariffNegativeAtPct,
    taxSlidersAudited: taxSliders.length,
    taxSliders,
    flags,
  };
}
