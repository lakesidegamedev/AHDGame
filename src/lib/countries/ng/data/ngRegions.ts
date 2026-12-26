import type { State } from "@/lib/db/types/state";

/**
 * Nigeria's 6 geopolitical zones as State-compatible documents (aggregated,
 * not the 36 states + FCT). The playable sub-national units.
 *
 * - `houseDistricts` , House seats for the zone (must sum to 360).
 * - `stateSenateSeats` , Senate seats for the zone (must sum to 109).
 * - `votingSystem` , Placeholder; actual system is FPTP by federal
 *     constituency.
 */
export const ngRegions: State[] = [
  // ── North-West ───────────────────────────────────────────────────────────────
  {
    _id: "NORTH_WEST",
    countryId: "NG",
    regionType: "state",
    name: "North-West",
    population: 54_839_886,
    gdp: 23_305_071,
    houseDistricts: 95,
    stateSenateSeats: 21,
    region: "North-West",
    votingSystem: "fptp",
  },

  // ── North-East ───────────────────────────────────────────────────────────────
  {
    _id: "NORTH_EAST",
    countryId: "NG",
    regionType: "state",
    name: "North-East",
    population: 28_182_725,
    gdp: 14_565_669,
    houseDistricts: 50,
    stateSenateSeats: 18,
    region: "North-East",
    votingSystem: "fptp",
  },

  // ── North-Central ────────────────────────────────────────────────────────────
  {
    _id: "NORTH_CENTRAL",
    countryId: "NG",
    regionType: "state",
    name: "North-Central",
    population: 29_157_326,
    gdp: 18_935_370,
    houseDistricts: 53,
    stateSenateSeats: 18,
    region: "North-Central",
    votingSystem: "fptp",
  },

  // ── South-West ───────────────────────────────────────────────────────────────
  {
    _id: "SOUTH_WEST",
    countryId: "NG",
    regionType: "state",
    name: "South-West",
    population: 38_788_518,
    gdp: 37_854_046,
    houseDistricts: 72,
    stateSenateSeats: 18,
    region: "South-West",
    votingSystem: "fptp",
  },

  // ── South-South ──────────────────────────────────────────────────────────────
  {
    _id: "SOUTH_SOUTH",
    countryId: "NG",
    regionType: "state",
    name: "South-South",
    population: 28_153_979,
    gdp: 33_501_040,
    houseDistricts: 47,
    stateSenateSeats: 18,
    region: "South-South",
    votingSystem: "fptp",
  },

  // ── South-East ───────────────────────────────────────────────────────────────
  {
    _id: "SOUTH_EAST",
    countryId: "NG",
    regionType: "state",
    name: "South-East",
    population: 22_012_828,
    gdp: 17_478_804,
    houseDistricts: 43,
    stateSenateSeats: 16,
    region: "South-East",
    votingSystem: "fptp",
  },
];

/**
 * House of Representatives seats per geopolitical zone — denormalized for fast
 * lookup during election spawning. Must agree with `ngRegions[*].houseDistricts`.
 *
 * Total: 360 (zone-scaled to NASS allocation).
 */
export const NG_SEATS_PER_REGION: Record<string, number> = Object.fromEntries(
  ngRegions.map((r) => [r._id, r.houseDistricts])
);
