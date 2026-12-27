/**
 * Initial 2027 Republic of Korea seat roster (continuity calibration).
 *
 * Unicameral National Assembly totals 300 seats matched per macro-region
 * to `krRegions2027.houseDistricts`.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type KrPartySlug =
  "kr_dpk" | "kr_ppp" | "kr_rkp" | "kr_nrp" | "kr_pp" | "kr_bip" | "kr_sdp" | "kr_oth";

const NATIONAL_ASSEMBLY_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<KrPartySlug, number>>>>
> = {
  KR_SEO: {
    kr_dpk: 45,
    kr_ppp: 22,
    kr_rkp: 3,
    kr_nrp: 1,
    kr_pp: 1,
    kr_bip: 1,
    kr_sdp: 1,
  }, // 74
  KR_GYE: { kr_dpk: 52, kr_ppp: 20, kr_rkp: 3, kr_nrp: 1, kr_pp: 1, kr_oth: 1 }, // 78
  KR_BUS: { kr_dpk: 18, kr_ppp: 49, kr_rkp: 2, kr_nrp: 1, kr_pp: 1, kr_oth: 1 }, // 72
  KR_JEO: { kr_dpk: 28, kr_ppp: 3, kr_rkp: 2, kr_oth: 1 }, // 34
  KR_CHU: { kr_dpk: 22, kr_ppp: 8, kr_rkp: 2 }, // 32
  KR_GAN: { kr_dpk: 4, kr_ppp: 6 }, // 10
};

function expandChamber(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<KrPartySlug, number>>>>>,
  officeType: "nationalAssemblyMp"
): HistoricalSeat[] {
  const rows: HistoricalSeat[] = [];
  for (const [state, partySeats] of Object.entries(byRegion)) {
    for (const [party, seatsHeld] of Object.entries(partySeats)) {
      if (seatsHeld && seatsHeld > 0) {
        rows.push({ state, officeType, party, seatsHeld });
      }
    }
  }
  return rows;
}

export const KR_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "KR", officeType: "president", party: "kr_dpk" },
  { state: "KR", officeType: "primeMinister", party: "kr_dpk" },
];

export const KR_NATIONAL_ASSEMBLY_2027: HistoricalSeat[] = expandChamber(
  NATIONAL_ASSEMBLY_BY_REGION_2027,
  "nationalAssemblyMp"
);

export const KR_2027_SEATS: HistoricalSeat[] = [...KR_EXECUTIVE_2027, ...KR_NATIONAL_ASSEMBLY_2027];
