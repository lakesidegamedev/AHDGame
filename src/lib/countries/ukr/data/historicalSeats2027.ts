import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

/**
 * Initial 2027 independent Ukraine seat roster (continuity calibration).
 *
 * Verkhovna Rada totals 450 seats matched per region to
 * `ukrRegions2027.houseDistricts`. Executive seats seat the President and
 * Prime Minister so wartime cabinet governance and diplomacy operate from turn 1.
 */
type UkrPartySlug = "ukr_sn" | "ukr_es" | "ukr_bat" | "ukr_holos" | "ukr_pzzh";

// Region totals match apportionSeats(450, UKR_2027_POPULATION):
// UKR_KYI: 98, UKR_WES: 101, UKR_POD: 37, UKR_DON: 58, UKR_DNI: 98, UKR_SOU: 58 (sum = 450).
const RADA_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<UkrPartySlug, number>>>>
> = {
  UKR_KYI: { ukr_sn: 56, ukr_es: 20, ukr_bat: 10, ukr_holos: 8, ukr_pzzh: 4 }, // 98
  UKR_WES: { ukr_sn: 48, ukr_es: 26, ukr_bat: 12, ukr_holos: 12, ukr_pzzh: 3 }, // 101
  UKR_POD: { ukr_sn: 22, ukr_es: 6, ukr_bat: 5, ukr_holos: 2, ukr_pzzh: 2 }, // 37
  UKR_DON: { ukr_sn: 38, ukr_es: 4, ukr_bat: 4, ukr_holos: 2, ukr_pzzh: 10 }, // 58
  UKR_DNI: { ukr_sn: 60, ukr_es: 12, ukr_bat: 10, ukr_holos: 6, ukr_pzzh: 10 }, // 98
  UKR_SOU: { ukr_sn: 34, ukr_es: 6, ukr_bat: 6, ukr_holos: 3, ukr_pzzh: 9 }, // 58
};

function expandRada(): HistoricalSeat[] {
  const rows: HistoricalSeat[] = [];
  for (const [state, partySeats] of Object.entries(RADA_BY_REGION_2027)) {
    for (const [party, seatsHeld] of Object.entries(partySeats)) {
      if (seatsHeld && seatsHeld > 0) {
        rows.push({ state, officeType: "radaDeputy", party, seatsHeld });
      }
    }
  }
  return rows;
}

export const UKR_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "UKR", officeType: "president", party: "ukr_sn" },
  { state: "UKR", officeType: "primeMinister", party: "ukr_sn" },
];

export const UKR_RADA_2027: HistoricalSeat[] = expandRada();

export const UKR_2027_SEATS: HistoricalSeat[] = [...UKR_EXECUTIVE_2027, ...UKR_RADA_2027];
