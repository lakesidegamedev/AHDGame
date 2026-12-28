/**
 * Initial 2027 Kingdom of Saudi Arabia seat roster (continuity calibration).
 *
 * Unicameral Majlis al-Shura (Consultative Assembly) totals 150 seats matched
 * per macro-region to `saRegions2027.houseDistricts`.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type SaPartySlug = "sa_royal" | "sa_tech" | "sa_cons";

const MAJLIS_AL_SHURA_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<SaPartySlug, number>>>>
> = {
  SA_RIY: { sa_royal: 26, sa_tech: 10, sa_cons: 4 }, // 40
  SA_MEK: { sa_royal: 23, sa_tech: 8, sa_cons: 5 }, // 36
  SA_EAS: { sa_royal: 17, sa_tech: 8, sa_cons: 3 }, // 28
  SA_MAD: { sa_royal: 15, sa_tech: 5, sa_cons: 4 }, // 24
  SA_NOR: { sa_royal: 15, sa_tech: 3, sa_cons: 4 }, // 22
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
