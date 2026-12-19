/**
 * Background economy of a region: the part of regional output outside the
 * simulated plants, as one revenue term per operating lane.
 *
 * It is a pure function of the region's GDP, country and the world preset, with
 * the same lane weights the opening markets were sized by. It exists only so
 * growth, economic-model, infrastructure and environment metrics keep a
 * denominator that does not swing with plant counts. It limits nothing: no
 * build, founding or sale reads it.
 */
import type { CountryId } from "@/lib/constants/countries";
import {
  OPERATING_SECTOR_TYPES,
  type OperatingSectorType,
} from "@/lib/constants/corporationsClient";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { gdpToAnchor } from "@/lib/currency/gdpAnchorRate";
import { computeStateEnterpriseSeedRevenue } from "@/lib/seeds/reference/stateEnterpriseSizing";
import { isBackgroundInPreset } from "@/lib/world/eraRoster";

const FINANCIAL_DAYS_PER_YEAR = Math.max(1, TURNS_PER_YEAR / 24);

export interface BackgroundSectorMass {
  /** ₳ revenue of the lane's background economy in the region. */
  revenue: number;
  sectorType: OperatingSectorType;
}

/**
 * One entry per operating lane; empty for a background-roster country.
 * Scales unmodeled regional output to the region's actual half-year (daily) GDP
 * minus simulated corporate revenue so a tiny corporate footprint cannot swing
 * an entire region's growth or sector mix.
 */
export function backgroundSectorMass(
  state: { _id: string; gdp: number; countryId: string },
  preset: string,
  ownedRevenueAnchor = 0
): BackgroundSectorMass[] {
  if (isBackgroundInPreset(preset, state.countryId)) return [];
  const gdp = Number.isFinite(state.gdp) ? Math.max(0, state.gdp) : 0;
  const seedRows = OPERATING_SECTOR_TYPES.map((lane) => ({
    sectorType: lane,
    revenue: computeStateEnterpriseSeedRevenue({
      gdp,
      countryId: state.countryId as CountryId,
      stateId: state._id,
      sectorType: lane,
      preset,
    }),
  }));
  if (!(gdp > 0)) return seedRows;

  const halfYearGdpAnchor =
    (gdpToAnchor(gdp, state.countryId as CountryId, preset) * 1_000_000) / FINANCIAL_DAYS_PER_YEAR;
  if (!Number.isFinite(halfYearGdpAnchor) || !(halfYearGdpAnchor > 0)) return seedRows;

  const owned = Number.isFinite(ownedRevenueAnchor) ? Math.max(0, ownedRevenueAnchor) : 0;
  const residualBackgroundAnchor = Math.max(0, halfYearGdpAnchor - owned);
  const seedTotal = seedRows.reduce((sum, row) => sum + row.revenue, 0);
  if (!(seedTotal > 0)) return seedRows;

  const scale = residualBackgroundAnchor / seedTotal;
  return seedRows.map((row) => ({
    sectorType: row.sectorType,
    revenue: Math.round(row.revenue * scale),
  }));
}
