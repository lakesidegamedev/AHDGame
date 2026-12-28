/**
 * Initial 2027 Brazil Chamber of Deputies (513) and Federal Senate (81) seat
 * roster.
 *
 * CONTINUITY CALIBRATION after the 2022 election. All 513 Chamber seats are
 * matched per macro-region to `brRegions2027.houseDistricts`; all 81 Senate
 * seats match `brRegions2027.stateSenateSeats` (three per state/federal
 * district grouped into the five IBGE macro-regions). The five modeled 2027
 * parties absorb the seats so every party slug resolves to a seeded party in
 * `PARTY_ROSTERS_2027`/`brParties`. Executive rows seat the President and Vice
 * President so cabinet formation and succession run from turn 1.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type BrPartySlug = "br_pt" | "br_pl" | "br_mdb" | "br_uniao" | "br_psd";

const CHAMBER_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<BrPartySlug, number>>>>
> = {
  NORTE: { br_pt: 23, br_pl: 19, br_mdb: 11, br_uniao: 13, br_psd: 9 }, // 75
  NORDESTE: { br_pt: 60, br_pl: 22, br_mdb: 20, br_uniao: 23, br_psd: 19 }, // 144
  CENTRO_OESTE: { br_pt: 8, br_pl: 13, br_mdb: 6, br_uniao: 9, br_psd: 6 }, // 42
  SUDESTE: { br_pt: 50, br_pl: 50, br_mdb: 24, br_uniao: 32, br_psd: 23 }, // 179
  SUL: { br_pt: 16, br_pl: 23, br_mdb: 9, br_uniao: 15, br_psd: 10 }, // 73
};

const SENATE_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<BrPartySlug, number>>>>
> = {
  NORTE: { br_pt: 6, br_pl: 5, br_mdb: 3, br_uniao: 4, br_psd: 3 }, // 21
  NORDESTE: { br_pt: 11, br_pl: 4, br_mdb: 4, br_uniao: 4, br_psd: 4 }, // 27
  CENTRO_OESTE: { br_pt: 2, br_pl: 4, br_mdb: 2, br_uniao: 2, br_psd: 2 }, // 12
  SUDESTE: { br_pt: 3, br_pl: 3, br_mdb: 2, br_uniao: 2, br_psd: 2 }, // 12
  SUL: { br_pt: 2, br_pl: 3, br_mdb: 1, br_uniao: 2, br_psd: 1 }, // 9
};

function expandChamber(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<BrPartySlug, number>>>>>,
  officeType: "chamber" | "senate"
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

export const BR_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "BR", officeType: "president", party: "br_pt" },
  { state: "BR", officeType: "vicePresident", party: "br_pt" },
];

export const BR_CHAMBER_2027: HistoricalSeat[] = expandChamber(CHAMBER_BY_REGION_2027, "chamber");

export const BR_SENATE_2027: HistoricalSeat[] = expandChamber(SENATE_BY_REGION_2027, "senate");

export const BR_2027_SEATS: HistoricalSeat[] = [
  ...BR_EXECUTIVE_2027,
  ...BR_CHAMBER_2027,
  ...BR_SENATE_2027,
];
