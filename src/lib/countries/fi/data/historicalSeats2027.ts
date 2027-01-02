/**
 * Opening 2027 Finnish Parliament from the April 2023 election: 200 seats. The
 * Swedish People's Party, Christian Democrats and single-seat lists sit as
 * independents.
 *
 * National party totals are the certified result. The regional split is a
 * modeled apportionment that matches every region's seat count, not a
 * published regional result.
 */
import type { OpeningRoster } from "@/lib/seats/expandRegionSeats";

const MEMBERS_BY_REGION_2027: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  FI_UUS: { fi_kok: 14, fi_ps: 8, fi_sdp: 10, fi_kesk: 1, fi_vihr: 6, fi_vas: 2, independent: 5 }, // 46
  FI_SW: { fi_kok: 7, fi_ps: 6, fi_sdp: 6, fi_kesk: 2, fi_vihr: 2, fi_vas: 2, independent: 3 }, // 28
  FI_HAM: { fi_kok: 12, fi_ps: 11, fi_sdp: 11, fi_kesk: 3, fi_vihr: 3, fi_vas: 2, independent: 1 }, // 43
  FI_EAS: { fi_kok: 8, fi_ps: 11, fi_sdp: 10, fi_kesk: 8, fi_vihr: 2, fi_vas: 2, independent: 1 }, // 42
  FI_OST: { fi_kok: 6, fi_ps: 8, fi_sdp: 4, fi_kesk: 7, fi_vas: 2, independent: 6 }, // 33
  FI_LAP: { fi_kok: 1, fi_ps: 2, fi_sdp: 2, fi_kesk: 2, fi_vas: 1 }, // 8
};

export const FI_ROSTER_2027: OpeningRoster = {
  byRegion: { deputy: MEMBERS_BY_REGION_2027 },
};
