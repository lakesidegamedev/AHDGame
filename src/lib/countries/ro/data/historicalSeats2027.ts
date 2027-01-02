/**
 * Opening 2027 Romanian parliament from the December 2024 election: 331
 * deputies and 134 senators. The 19 national-minority deputies sit as
 * independents. The Prime Minister is a non-party diplomat leading a Social
 * Democrat minority cabinet since October 2026.
 *
 * National party totals are the certified result. The regional split is a
 * modeled apportionment that matches every region's seat count, not a
 * published regional result.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";
import { expandRegionSeats } from "@/lib/seats/expandRegionSeats";

type RoPartySlug =
  "ro_psd" | "ro_aur" | "ro_pnl" | "ro_usr" | "ro_sos" | "ro_pot" | "ro_udmr" | "independent";

const DEPUTIES_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<RoPartySlug, number>>>>
> = {
  RO_BUC: { ro_psd: 8, ro_aur: 5, ro_pnl: 4, ro_usr: 8, ro_sos: 3, ro_pot: 2, independent: 2 }, // 32
  RO_MUN: { ro_psd: 21, ro_aur: 15, ro_pnl: 11, ro_usr: 7, ro_sos: 7, ro_pot: 6, independent: 4 }, // 71
  RO_OLT: { ro_psd: 13, ro_aur: 7, ro_pnl: 5, ro_usr: 3, ro_sos: 4, ro_pot: 3, independent: 1 }, // 36
  RO_TRA: {
    ro_psd: 11,
    ro_aur: 10,
    ro_pnl: 10,
    ro_usr: 8,
    ro_sos: 4,
    ro_pot: 4,
    ro_udmr: 18,
    independent: 4,
  }, // 69
  RO_VST: {
    ro_psd: 10,
    ro_aur: 9,
    ro_pnl: 7,
    ro_usr: 6,
    ro_sos: 3,
    ro_pot: 3,
    ro_udmr: 4,
    independent: 3,
  }, // 45
  RO_MOL: { ro_psd: 20, ro_aur: 15, ro_pnl: 10, ro_usr: 6, ro_sos: 6, ro_pot: 5, independent: 4 }, // 66
  RO_DOB: { ro_psd: 3, ro_aur: 2, ro_pnl: 2, ro_usr: 2, ro_sos: 1, ro_pot: 1, independent: 1 }, // 12
};

const SENATORS_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<RoPartySlug, number>>>>
> = {
  RO_BUC: { ro_psd: 3, ro_aur: 2, ro_pnl: 2, ro_usr: 4, ro_sos: 1, ro_pot: 1 }, // 13
  RO_MUN: { ro_psd: 9, ro_aur: 7, ro_pnl: 5, ro_usr: 3, ro_sos: 3, ro_pot: 2 }, // 29
  RO_OLT: { ro_psd: 5, ro_aur: 3, ro_pnl: 3, ro_usr: 1, ro_sos: 1, ro_pot: 1 }, // 14
  RO_TRA: { ro_psd: 5, ro_aur: 4, ro_pnl: 4, ro_usr: 4, ro_sos: 2, ro_udmr: 8, ro_pot: 1 }, // 28
  RO_VST: { ro_psd: 4, ro_aur: 4, ro_pnl: 3, ro_usr: 3, ro_sos: 1, ro_udmr: 2, ro_pot: 1 }, // 18
  RO_MOL: { ro_psd: 9, ro_aur: 7, ro_pnl: 4, ro_usr: 3, ro_sos: 3, ro_pot: 1 }, // 27
  RO_DOB: { ro_psd: 1, ro_aur: 1, ro_pnl: 1, ro_usr: 1, ro_sos: 1 }, // 5
};

export const RO_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "RO", officeType: "president", party: "independent" },
  { state: "RO", officeType: "primeMinister", party: "independent" },
];

export const RO_DEPUTIES_2027: HistoricalSeat[] = expandRegionSeats(
  DEPUTIES_BY_REGION_2027,
  "deputy"
);

export const RO_SENATORS_2027: HistoricalSeat[] = expandRegionSeats(
  SENATORS_BY_REGION_2027,
  "senator"
);

export const RO_2027_SEATS: HistoricalSeat[] = [
  ...RO_EXECUTIVE_2027,
  ...RO_DEPUTIES_2027,
  ...RO_SENATORS_2027,
];
