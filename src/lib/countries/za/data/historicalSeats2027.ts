/**
 * Initial 2027 Republic of South Africa seat roster (continuity calibration).
 *
 * Unicameral National Assembly totals 400 PR seats matched per macro-region
 * to `zaRegions2027.houseDistricts`.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type ZaPartySlug = "za_anc" | "za_da" | "za_mk" | "za_eff" | "za_ifp" | "za_pa";

const NATIONAL_ASSEMBLY_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<ZaPartySlug, number>>>>
> = {
  ZA_GAU: { za_anc: 40, za_da: 31, za_mk: 11, za_eff: 15, za_ifp: 3, za_pa: 4 }, // 104
  ZA_WCP: { za_anc: 10, za_da: 27, za_mk: 2, za_eff: 4, za_pa: 5 }, // 48
  ZA_KZN: { za_anc: 18, za_da: 12, za_mk: 34, za_eff: 3, za_ifp: 13 }, // 80
  ZA_ECP: { za_anc: 36, za_da: 9, za_mk: 3, za_eff: 7, za_pa: 2 }, // 57
  ZA_NOR: { za_anc: 66, za_da: 14, za_mk: 12, za_eff: 15, za_ifp: 3, za_pa: 1 }, // 111
};

function expandChamber(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<ZaPartySlug, number>>>>>,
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

export const ZA_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "ZA", officeType: "president", party: "za_anc" },
];

export const ZA_NATIONAL_ASSEMBLY_2027: HistoricalSeat[] = expandChamber(
  NATIONAL_ASSEMBLY_BY_REGION_2027,
  "nationalAssemblyMp"
);

export const ZA_2027_SEATS: HistoricalSeat[] = [...ZA_EXECUTIVE_2027, ...ZA_NATIONAL_ASSEMBLY_2027];
