/**
 * Initial 2027 Russian Federation seat roster.
 *
 * State Duma totals 450 seats matched per region to `ruRegions2027.houseDistricts`.
 * Federation Council totals 178 delegated seats matched per region to
 * `ruRegions2027.stateSenateSeats`. Executive seats provide the seated President
 * and Prime Minister so cabinet formation and foreign policy run from turn 1.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type RuPartySlug = "ru_er" | "ru_kprf" | "ru_srzp" | "ru_ldpr" | "ru_np";

const DUMA_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<RuPartySlug, number>>>>
> = {
  CEN: { ru_er: 68, ru_kprf: 15, ru_srzp: 7, ru_ldpr: 6, ru_np: 6 }, // 102
  NWR: { ru_er: 19, ru_kprf: 4, ru_srzp: 3, ru_ldpr: 2, ru_np: 2 }, // 30
  NOR: { ru_er: 9, ru_kprf: 2, ru_srzp: 1, ru_ldpr: 1 }, // 13
  CBE: { ru_er: 15, ru_kprf: 4, ru_srzp: 1, ru_ldpr: 1, ru_np: 1 }, // 22
  VOL: { ru_er: 49, ru_kprf: 9, ru_srzp: 4, ru_ldpr: 4, ru_np: 3 }, // 69
  NCA: { ru_er: 58, ru_kprf: 6, ru_srzp: 3, ru_ldpr: 2, ru_np: 2 }, // 71
  URA: { ru_er: 39, ru_kprf: 8, ru_srzp: 4, ru_ldpr: 3, ru_np: 2 }, // 56
  WSB: { ru_er: 33, ru_kprf: 5, ru_srzp: 2, ru_ldpr: 2, ru_np: 2 }, // 44
  ESB: { ru_er: 19, ru_kprf: 3, ru_srzp: 1, ru_ldpr: 1, ru_np: 1 }, // 25
  FEA: { ru_er: 15, ru_kprf: 1, ru_srzp: 1, ru_ldpr: 1 }, // 18
};

const COUNCIL_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<RuPartySlug, number>>>>
> = {
  CEN: { ru_er: 22, ru_kprf: 2, ru_srzp: 1, ru_ldpr: 1 }, // 26
  NWR: { ru_er: 8, ru_kprf: 1, ru_ldpr: 1 }, // 10
  NOR: { ru_er: 10, ru_kprf: 1, ru_srzp: 1 }, // 12
  CBE: { ru_er: 8, ru_kprf: 2 }, // 10
  VOL: { ru_er: 22, ru_kprf: 2, ru_ldpr: 1, ru_srzp: 1 }, // 26
  NCA: { ru_er: 30, ru_kprf: 1, ru_srzp: 1 }, // 32
  URA: { ru_er: 12, ru_kprf: 1, ru_ldpr: 1 }, // 14
  WSB: { ru_er: 16, ru_kprf: 1, ru_ldpr: 1 }, // 18
  ESB: { ru_er: 10, ru_kprf: 1, ru_srzp: 1 }, // 12
  FEA: { ru_er: 15, ru_kprf: 1, ru_ldpr: 1, ru_srzp: 1 }, // 18
};

function expandChamber(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<RuPartySlug, number>>>>>,
  officeType: "dumaDeputy" | "federationCouncilMember"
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

export const RU_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "RU", officeType: "president", party: "ru_er" },
  { state: "RU", officeType: "primeMinister", party: "ru_er" },
];

export const RU_DUMA_2027: HistoricalSeat[] = expandChamber(DUMA_BY_REGION_2027, "dumaDeputy");

export const RU_COUNCIL_2027: HistoricalSeat[] = expandChamber(
  COUNCIL_BY_REGION_2027,
  "federationCouncilMember"
);

export const RU_2027_SEATS: HistoricalSeat[] = [
  ...RU_EXECUTIVE_2027,
  ...RU_DUMA_2027,
  ...RU_COUNCIL_2027,
];
