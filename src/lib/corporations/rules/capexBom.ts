/**
 * Sector-specific physical capital-goods bills of materials (BOMs) and the
 * itemized build preview.
 *
 * Pure: plain data in, plain data out. No DB, clock, env, or randomness.
 */
import type { CommodityType } from "@/lib/constants/commoditiesCore";
import { COMMODITY_BASE_PRICES } from "@/lib/constants/commoditiesTables";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";

const DOMESTIC_CAPEX_SERVICES: ReadonlySet<CommodityType> = new Set([
  "freight",
  "construction_services",
  "healthcare_services",
  "real_estate_services",
]);

export function basePriceForEra(commodity: CommodityType, eraUnitScale: number): number {
  const raw = COMMODITY_BASE_PRICES[commodity] ?? 1;
  if (!(typeof eraUnitScale === "number" && Number.isFinite(eraUnitScale) && eraUnitScale > 0)) {
    return raw;
  }
  return eraUnitScale === 1 ? raw : Math.max(0.01, raw / eraUnitScale);
}

type CapexBomTier = "core" | "ancillary";

interface CapexBomEntry {
  readonly commodity: CommodityType;
  readonly weight: number;
  readonly tier: CapexBomTier;
}

/**
 * Compact 5-6 commodity BOM per sector type (weights sum to 1.0).
 *
 * Raw iron is omitted because steel already pulls iron upstream. Construction
 * sectors carry 0% construction_services so construction-short countries can
 * expand construction capacity using world-tradable equipment and materials.
 */
const SECTOR_CAPEX_BOMS: Readonly<Record<OperatingSectorType, readonly CapexBomEntry[]>> = {
  energy: [
    { commodity: "construction_services", weight: 0.28, tier: "core" },
    { commodity: "steel", weight: 0.24, tier: "core" },
    { commodity: "building_materials", weight: 0.16, tier: "core" },
    { commodity: "electronics", weight: 0.12, tier: "core" },
    { commodity: "vehicles", weight: 0.1, tier: "ancillary" },
    { commodity: "freight", weight: 0.06, tier: "ancillary" },
    { commodity: "energy", weight: 0.04, tier: "ancillary" },
  ],
  extraction: [
    { commodity: "vehicles", weight: 0.28, tier: "core" },
    { commodity: "steel", weight: 0.24, tier: "core" },
    { commodity: "construction_services", weight: 0.2, tier: "core" },
    { commodity: "building_materials", weight: 0.12, tier: "core" },
    { commodity: "electronics", weight: 0.06, tier: "ancillary" },
    { commodity: "freight", weight: 0.06, tier: "ancillary" },
    { commodity: "energy", weight: 0.04, tier: "ancillary" },
  ],
  chemical_industries: [
    { commodity: "construction_services", weight: 0.26, tier: "core" },
    { commodity: "steel", weight: 0.22, tier: "core" },
    { commodity: "building_materials", weight: 0.16, tier: "core" },
    { commodity: "electronics", weight: 0.1, tier: "core" },
    { commodity: "vehicles", weight: 0.08, tier: "ancillary" },
    { commodity: "plastics", weight: 0.08, tier: "ancillary" },
    { commodity: "freight", weight: 0.06, tier: "ancillary" },
    { commodity: "energy", weight: 0.04, tier: "ancillary" },
  ],
  manufacturing: [
    { commodity: "steel", weight: 0.24, tier: "core" },
    { commodity: "construction_services", weight: 0.24, tier: "core" },
    { commodity: "electronics", weight: 0.18, tier: "core" },
    { commodity: "building_materials", weight: 0.12, tier: "core" },
    { commodity: "vehicles", weight: 0.1, tier: "ancillary" },
    { commodity: "software", weight: 0.06, tier: "ancillary" },
    { commodity: "freight", weight: 0.04, tier: "ancillary" },
    { commodity: "energy", weight: 0.02, tier: "ancillary" },
  ],
  defense: [
    { commodity: "steel", weight: 0.26, tier: "core" },
    { commodity: "electronics", weight: 0.22, tier: "core" },
    { commodity: "construction_services", weight: 0.22, tier: "core" },
    { commodity: "building_materials", weight: 0.1, tier: "core" },
    { commodity: "vehicles", weight: 0.1, tier: "ancillary" },
    { commodity: "software", weight: 0.06, tier: "ancillary" },
    { commodity: "freight", weight: 0.04, tier: "ancillary" },
  ],
  telecommunications: [
    { commodity: "electronics", weight: 0.3, tier: "core" },
    { commodity: "construction_services", weight: 0.22, tier: "core" },
    { commodity: "steel", weight: 0.14, tier: "core" },
    { commodity: "software", weight: 0.14, tier: "core" },
    { commodity: "vehicles", weight: 0.1, tier: "ancillary" },
    { commodity: "consulting_services", weight: 0.06, tier: "ancillary" },
    { commodity: "freight", weight: 0.04, tier: "ancillary" },
  ],
  real_estate: [
    { commodity: "construction_services", weight: 0.36, tier: "core" },
    { commodity: "building_materials", weight: 0.24, tier: "core" },
    { commodity: "steel", weight: 0.14, tier: "core" },
    { commodity: "vehicles", weight: 0.08, tier: "ancillary" },
    { commodity: "timber", weight: 0.06, tier: "ancillary" },
    { commodity: "consulting_services", weight: 0.04, tier: "ancillary" },
    { commodity: "plastics", weight: 0.04, tier: "ancillary" },
    { commodity: "freight", weight: 0.04, tier: "ancillary" },
  ],
  construction: [
    { commodity: "vehicles", weight: 0.34, tier: "core" },
    { commodity: "steel", weight: 0.24, tier: "core" },
    { commodity: "building_materials", weight: 0.22, tier: "core" },
    { commodity: "software", weight: 0.08, tier: "ancillary" },
    { commodity: "freight", weight: 0.08, tier: "ancillary" },
    { commodity: "energy", weight: 0.04, tier: "ancillary" },
  ],
  healthcare: [
    { commodity: "construction_services", weight: 0.26, tier: "core" },
    { commodity: "electronics", weight: 0.22, tier: "core" },
    { commodity: "building_materials", weight: 0.16, tier: "core" },
    { commodity: "software", weight: 0.12, tier: "core" },
    { commodity: "vehicles", weight: 0.08, tier: "ancillary" },
    { commodity: "plastics", weight: 0.06, tier: "ancillary" },
    { commodity: "consulting_services", weight: 0.06, tier: "ancillary" },
    { commodity: "freight", weight: 0.04, tier: "ancillary" },
  ],
  agriculture: [
    { commodity: "vehicles", weight: 0.3, tier: "core" },
    { commodity: "building_materials", weight: 0.2, tier: "core" },
    { commodity: "construction_services", weight: 0.2, tier: "core" },
    { commodity: "steel", weight: 0.12, tier: "core" },
    { commodity: "timber", weight: 0.06, tier: "ancillary" },
    { commodity: "plastics", weight: 0.06, tier: "ancillary" },
    { commodity: "freight", weight: 0.06, tier: "ancillary" },
  ],
  logistics: [
    { commodity: "vehicles", weight: 0.4, tier: "core" },
    { commodity: "construction_services", weight: 0.18, tier: "core" },
    { commodity: "building_materials", weight: 0.14, tier: "core" },
    { commodity: "steel", weight: 0.12, tier: "core" },
    { commodity: "software", weight: 0.08, tier: "ancillary" },
    { commodity: "freight", weight: 0.04, tier: "ancillary" },
    { commodity: "energy", weight: 0.04, tier: "ancillary" },
  ],
  media: [
    { commodity: "electronics", weight: 0.32, tier: "core" },
    { commodity: "software", weight: 0.26, tier: "core" },
    { commodity: "construction_services", weight: 0.16, tier: "core" },
    { commodity: "consulting_services", weight: 0.1, tier: "ancillary" },
    { commodity: "vehicles", weight: 0.08, tier: "ancillary" },
    { commodity: "building_materials", weight: 0.08, tier: "ancillary" },
  ],
  financial: [
    { commodity: "software", weight: 0.34, tier: "core" },
    { commodity: "electronics", weight: 0.22, tier: "core" },
    { commodity: "construction_services", weight: 0.16, tier: "core" },
    { commodity: "consulting_services", weight: 0.14, tier: "ancillary" },
    { commodity: "building_materials", weight: 0.08, tier: "ancillary" },
    { commodity: "vehicles", weight: 0.06, tier: "ancillary" },
  ],
  technology: [
    { commodity: "electronics", weight: 0.32, tier: "core" },
    { commodity: "software", weight: 0.22, tier: "core" },
    { commodity: "construction_services", weight: 0.16, tier: "core" },
    { commodity: "consulting_services", weight: 0.1, tier: "ancillary" },
    { commodity: "building_materials", weight: 0.08, tier: "ancillary" },
    { commodity: "vehicles", weight: 0.06, tier: "ancillary" },
    { commodity: "steel", weight: 0.06, tier: "ancillary" },
  ],
  retail: [
    { commodity: "construction_services", weight: 0.28, tier: "core" },
    { commodity: "building_materials", weight: 0.22, tier: "core" },
    { commodity: "electronics", weight: 0.14, tier: "core" },
    { commodity: "software", weight: 0.12, tier: "ancillary" },
    { commodity: "vehicles", weight: 0.1, tier: "ancillary" },
    { commodity: "freight", weight: 0.1, tier: "ancillary" },
    { commodity: "timber", weight: 0.04, tier: "ancillary" },
  ],
};

/** Unique set of commodities referenced by any sector BOM (for projected price reads). */
export const CAPEX_BOM_COMMODITIES: readonly CommodityType[] = Array.from(
  new Set(
    (Object.values(SECTOR_CAPEX_BOMS) as readonly (readonly CapexBomEntry[])[]).flatMap((entries) =>
      entries.map((entry) => entry.commodity)
    )
  )
).sort();

const SECTOR_CAPEX_BASKETS: Readonly<
  Record<OperatingSectorType, Readonly<Partial<Record<CommodityType, number>>>>
> = Object.fromEntries(
  (Object.entries(SECTOR_CAPEX_BOMS) as [OperatingSectorType, readonly CapexBomEntry[]][]).map(
    ([sectorType, entries]) => [
      sectorType,
      Object.fromEntries(entries.map((entry) => [entry.commodity, entry.weight])) as Partial<
        Record<CommodityType, number>
      >,
    ]
  )
) as Record<OperatingSectorType, Readonly<Partial<Record<CommodityType, number>>>>;

/** Returns the BOM entry list for a sector type, or null if unrecognized. */
export function sectorCapexBomEntries(
  sectorType: OperatingSectorType | string | null | undefined
): readonly CapexBomEntry[] | null {
  if (!sectorType) return null;
  return (
    (SECTOR_CAPEX_BOMS as Record<string, readonly CapexBomEntry[] | undefined>)[sectorType] ?? null
  );
}

/** Returns the normalized commodity weight basket for a sector type, or null if unrecognized. */
export function sectorCapexBasket(
  sectorType: OperatingSectorType | string | null | undefined
): Readonly<Partial<Record<CommodityType, number>>> | null {
  if (!sectorType) return null;
  return (
    (
      SECTOR_CAPEX_BASKETS as Record<
        string,
        Readonly<Partial<Record<CommodityType, number>>> | undefined
      >
    )[sectorType] ?? null
  );
}

/**
 * Resolves each BOM commodity's host-relevant live market price from stored
 * `commodityPrices` docs. Domestic services use the host country's national
 * price; world-tradable goods use the world price.
 */
export function resolveCapexLivePriceMap(
  docs:
    | readonly {
        commodity: CommodityType;
        basePrice?: number | null;
        globalPrice?: number | null;
        nationalPrices?: Record<string, number> | null;
      }[]
    | null
    | undefined,
  countryId: string | null | undefined,
  eraUnitScale = 1
): Partial<Record<CommodityType, number>> {
  const out: Partial<Record<CommodityType, number>> = {};
  if (!docs || docs.length === 0) return out;
  for (const doc of docs) {
    if (!doc?.commodity) continue;
    const national =
      countryId && DOMESTIC_CAPEX_SERVICES.has(doc.commodity)
        ? doc.nationalPrices?.[countryId]
        : undefined;
    const candidate =
      typeof national === "number" && Number.isFinite(national) && national > 0
        ? national
        : typeof doc.globalPrice === "number" &&
            Number.isFinite(doc.globalPrice) &&
            doc.globalPrice > 0
          ? doc.globalPrice
          : typeof doc.basePrice === "number" && Number.isFinite(doc.basePrice) && doc.basePrice > 0
            ? doc.basePrice
            : basePriceForEra(doc.commodity, eraUnitScale);
    if (typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0) {
      out[doc.commodity] = candidate;
    }
  }
  return out;
}

export interface CapexBomLine {
  commodity: CommodityType;
  tier: CapexBomTier;
  weight: number;
  livePriceAnchor: number;
  basePriceAnchor: number;
  priceRatio: number;
  spendAnchor: number;
  estimatedUnits: number;
}

/**
 * Itemized capital-goods breakdown for a build order's material budget.
 * Row `spendAnchor` values sum exactly to `materialBudgetAnchor`.
 */
export function buildCapexBomPreview(input: {
  sectorType: OperatingSectorType;
  materialBudgetAnchor: number;
  livePrices?: Readonly<Partial<Record<CommodityType, number>>> | null;
  eraUnitScale?: number;
}): CapexBomLine[] {
  const entries = sectorCapexBomEntries(input.sectorType);
  const budget =
    Number.isFinite(input.materialBudgetAnchor) && input.materialBudgetAnchor > 0
      ? input.materialBudgetAnchor
      : 0;
  if (!entries || entries.length === 0) return [];
  const scale = input.eraUnitScale ?? 1;
  return entries.map((entry) => {
    const basePriceAnchor = basePriceForEra(entry.commodity, scale);
    const rawLive = input.livePrices?.[entry.commodity];
    const livePriceAnchor =
      typeof rawLive === "number" && Number.isFinite(rawLive) && rawLive > 0
        ? rawLive
        : basePriceAnchor;
    const spendAnchor = budget * entry.weight;
    return {
      commodity: entry.commodity,
      tier: entry.tier,
      weight: entry.weight,
      livePriceAnchor,
      basePriceAnchor,
      priceRatio: basePriceAnchor > 0 ? livePriceAnchor / basePriceAnchor : 1,
      spendAnchor,
      estimatedUnits: livePriceAnchor > 0 ? spendAnchor / livePriceAnchor : 0,
    };
  });
}
