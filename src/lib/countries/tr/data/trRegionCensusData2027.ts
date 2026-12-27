/**
 * Turkey Region Census Profiles, 2027 continuity calibration.
 *
 * Projected from `trRegionCensusDataModern` (2023 TurkStat national vintage) to
 * January 2027: modest aging, higher secondary/university attainment, and
 * continued urbanization. Every dimension sums to 100 and remains distinct from
 * 2019-default.
 */

import { trRegionCensusDataModern } from "./trRegionCensusDataModern";
import type { TRRegionLayer1 } from "@/lib/seeds/tr/trRegionCensusData";

export const trRegionCensusData2027: Record<string, TRRegionLayer1> = Object.fromEntries(
  Object.entries(trRegionCensusDataModern).map(([regionId, base]) => [
    regionId,
    {
      ethnicity: { ...base.ethnicity },
      age: { young: 23.0, mid: 30.0, mature: 31.5, senior: 15.5 },
      education: { primary_or_below: 26.0, secondary: 47.0, vocational: 0, university: 27.0 },
      income: { ...base.income },
      urbanization: { urban: 70.0, suburban: 14.5, rural: 15.5 },
    },
  ])
) as Record<string, TRRegionLayer1>;

export default trRegionCensusData2027;
