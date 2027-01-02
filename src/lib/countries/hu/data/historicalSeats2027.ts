/**
 * Opening 2027 Hungarian National Assembly (199 seats) from the April 2026
 * election: Tisza 141, Fidesz-KDNP 52, Mi Hazánk 6.
 *
 * National party totals are the certified result. The regional split is a
 * modeled apportionment that matches every region's seat count, not a
 * published regional result.
 */
import type { OpeningRoster } from "@/lib/seats/expandRegionSeats";

type HuPartySlug = "hu_tisza" | "hu_fidesz" | "hu_mh";

const DEPUTIES_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<HuPartySlug, number>>>>
> = {
  HU_BUD: { hu_tisza: 30, hu_fidesz: 5 }, // 35
  HU_PES: { hu_tisza: 20, hu_fidesz: 6, hu_mh: 1 }, // 27
  HU_TRW: { hu_tisza: 30, hu_fidesz: 11, hu_mh: 1 }, // 42
  HU_TRS: { hu_tisza: 12, hu_fidesz: 5, hu_mh: 1 }, // 18
  HU_NOR: { hu_tisza: 14, hu_fidesz: 8, hu_mh: 1 }, // 23
  HU_ALF: { hu_tisza: 35, hu_fidesz: 17, hu_mh: 2 }, // 54
};

export const HU_ROSTER_2027: OpeningRoster = {
  national: [
    { state: "HU", officeType: "president", party: "independent" },
    { state: "HU", officeType: "primeMinister", party: "hu_tisza" },
  ],
  byRegion: { assemblyDelegate: DEPUTIES_BY_REGION_2027 },
};
