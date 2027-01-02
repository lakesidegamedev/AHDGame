/**
 * Opening 2027 Bulgarian National Assembly (240 seats) from the April 2026
 * election: Progressive Bulgaria 131, GERB-SDS 39, PP-DB 37, DPS 21, Revival 12.
 *
 * National party totals are the certified result. The regional split is a
 * modeled apportionment that matches every region's seat count, not a
 * published regional result.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";
import { expandRegionSeats } from "@/lib/seats/expandRegionSeats";

type BgPartySlug = "bg_pb" | "bg_gerb" | "bg_ppdb" | "bg_dps" | "bg_v";

const DEPUTIES_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<BgPartySlug, number>>>>
> = {
  BG31: { bg_pb: 16, bg_gerb: 4, bg_ppdb: 2, bg_dps: 1, bg_v: 1 }, // 24
  BG32: { bg_pb: 14, bg_gerb: 4, bg_ppdb: 3, bg_dps: 3, bg_v: 1 }, // 25
  BG33: { bg_pb: 15, bg_gerb: 5, bg_ppdb: 4, bg_dps: 5, bg_v: 2 }, // 31
  BG34: { bg_pb: 19, bg_gerb: 6, bg_ppdb: 4, bg_dps: 4, bg_v: 2 }, // 35
  BG41: { bg_pb: 41, bg_gerb: 12, bg_ppdb: 19, bg_dps: 1, bg_v: 3 }, // 76
  BG42: { bg_pb: 26, bg_gerb: 8, bg_ppdb: 5, bg_dps: 7, bg_v: 3 }, // 49
};

export const BG_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "BG", officeType: "president", party: "bg_pb" },
  { state: "BG", officeType: "primeMinister", party: "bg_pb" },
];

export const BG_DEPUTIES_2027: HistoricalSeat[] = expandRegionSeats(
  DEPUTIES_BY_REGION_2027,
  "assemblyDeputy"
);

export const BG_2027_SEATS: HistoricalSeat[] = [...BG_EXECUTIVE_2027, ...BG_DEPUTIES_2027];
