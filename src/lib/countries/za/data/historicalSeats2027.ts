/**
 * Initial 2027 Republic of South Africa seat roster (continuity calibration).
 *
 * Unicameral National Assembly totals 400 PR seats matched per macro-region
 * to `zaRegions2027.houseDistricts`.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type ZaPartySlug =
  "za_anc" | "za_da" | "za_mk" | "za_eff" | "za_ifp" | "za_pa" | "za_ffp" | "za_asa" | "za_udm";

const NATIONAL_ASSEMBLY_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<ZaPartySlug, number>>>>
> = {
  ZA_GAU: {
    za_anc: 37,
    za_da: 29,
    za_mk: 11,
    za_eff: 14,
    za_ifp: 3,
    za_pa: 3,
    za_ffp: 2,
    za_asa: 4,
    za_udm: 1,
  }, // 104
  ZA_WCP: {
    za_anc: 10,
    za_da: 26,
    za_mk: 2,
    za_eff: 4,
    za_pa: 4,
    za_ffp: 1,
    za_asa: 1,
  }, // 48
  ZA_KZN: {
    za_anc: 18,
    za_da: 11,
    za_mk: 34,
    za_eff: 3,
    za_ifp: 13,
    za_asa: 1,
  }, // 80
  ZA_ECP: {
    za_anc: 34,
    za_da: 9,
    za_mk: 3,
    za_eff: 6,
    za_pa: 2,
    za_ffp: 1,
    za_udm: 2,
  }, // 57
  ZA_NOR: {
    za_anc: 64,
    za_da: 13,
    za_mk: 12,
    za_eff: 14,
    za_ifp: 3,
    za_pa: 1,
    za_ffp: 2,
    za_asa: 2,
  }, // 111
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
