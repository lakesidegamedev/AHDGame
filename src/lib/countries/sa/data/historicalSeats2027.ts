/**
 * Initial 2027 Kingdom of Saudi Arabia seat roster (continuity calibration).
 *
 * Unicameral Majlis al-Shura (Consultative Assembly) totals 150 seats matched
 * per macro-region to `saRegions2027.houseDistricts`.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type SaPartySlug = "sa_royal" | "sa_tech" | "sa_cons" | "sa_eif" | "sa_hmc" | "sa_nde";

const MAJLIS_AL_SHURA_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<SaPartySlug, number>>>>
> = {
  SA_RIY: { sa_royal: 21, sa_tech: 8, sa_cons: 3, sa_eif: 2, sa_hmc: 2, sa_nde: 4 }, // 40
  SA_MEK: { sa_royal: 17, sa_tech: 6, sa_cons: 4, sa_eif: 1, sa_hmc: 6, sa_nde: 2 }, // 36
  SA_EAS: { sa_royal: 12, sa_tech: 5, sa_cons: 2, sa_eif: 6, sa_hmc: 1, sa_nde: 2 }, // 28
  SA_MAD: { sa_royal: 11, sa_tech: 4, sa_cons: 3, sa_eif: 1, sa_hmc: 3, sa_nde: 2 }, // 24
  SA_NOR: { sa_royal: 12, sa_tech: 2, sa_cons: 3, sa_eif: 1, sa_hmc: 1, sa_nde: 3 }, // 22
};

function expandChamber(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<SaPartySlug, number>>>>>,
  officeType: "majlisAlShuraMember"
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

export const SA_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "SA", officeType: "king", party: "sa_royal" },
  { state: "SA", officeType: "primeMinister", party: "sa_royal" },
];

export const SA_MAJLIS_AL_SHURA_2027: HistoricalSeat[] = expandChamber(
  MAJLIS_AL_SHURA_BY_REGION_2027,
  "majlisAlShuraMember"
);

export const SA_2027_SEATS: HistoricalSeat[] = [...SA_EXECUTIVE_2027, ...SA_MAJLIS_AL_SHURA_2027];
