/**
 * Initial 2027 Polish Third Republic seat roster (continuity calibration).
 *
 * Sejm totals 460 seats matched per region to `plRegions2027.houseDistricts`
 * and `PL_2027.config.legislature.lowerChamber.seats`.
 * Senate totals 100 seats matched per region to `plRegions2027.stateSenateSeats`
 * and `PL_2027.config.legislature.upperChamber.seats`.
 * Party balances reflect the October 2023 PKW Sejm result (PiS 194, KO 157,
 * Third Way 65, New Left 26, Confederation 18) and Senate coalition majority.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type PlPartySlug = "pl_pis" | "pl_ko" | "pl_td" | "pl_lewica" | "pl_konf";

const DEPUTIES_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<PlPartySlug, number>>>>
> = {
  PL_MAZ: { pl_ko: 26, pl_pis: 24, pl_td: 10, pl_lewica: 5, pl_konf: 3 }, // 68
  PL_LOD: { pl_pis: 19, pl_ko: 13, pl_td: 6, pl_lewica: 3, pl_konf: 2 }, // 43
  PL_MAL: { pl_pis: 36, pl_ko: 17, pl_td: 8, pl_lewica: 3, pl_konf: 3 }, // 67
  PL_SLK: { pl_ko: 24, pl_pis: 25, pl_td: 8, pl_lewica: 4, pl_konf: 3 }, // 64
  PL_DSL: { pl_ko: 19, pl_pis: 16, pl_td: 6, pl_lewica: 4, pl_konf: 2 }, // 47
  PL_WLK: { pl_ko: 18, pl_pis: 13, pl_td: 7, pl_lewica: 3, pl_konf: 2 }, // 43
  PL_POM: { pl_ko: 34, pl_pis: 36, pl_td: 14, pl_lewica: 4, pl_konf: 2 }, // 90
  PL_EAS: { pl_pis: 25, pl_ko: 6, pl_td: 6, pl_konf: 1 }, // 38
};

const SENATORS_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<PlPartySlug, number>>>>
> = {
  PL_MAZ: { pl_ko: 8, pl_pis: 4, pl_td: 2, pl_lewica: 1 }, // 15
  PL_LOD: { pl_pis: 4, pl_ko: 3, pl_td: 1, pl_lewica: 1 }, // 9
  PL_MAL: { pl_pis: 9, pl_ko: 4, pl_td: 2 }, // 15
  PL_SLK: { pl_ko: 6, pl_pis: 5, pl_td: 2, pl_lewica: 1 }, // 14
  PL_DSL: { pl_ko: 5, pl_pis: 3, pl_td: 1, pl_lewica: 1 }, // 10
  PL_WLK: { pl_ko: 5, pl_pis: 2, pl_td: 1, pl_lewica: 1 }, // 9
  PL_POM: { pl_ko: 11, pl_pis: 5, pl_td: 2, pl_lewica: 2 }, // 20
  PL_EAS: { pl_pis: 5, pl_ko: 1, pl_td: 1, pl_lewica: 1 }, // 8
};

function expandChamber(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<PlPartySlug, number>>>>>,
  officeType: "sejmDeputy" | "senator"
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

export const PL_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "PL", officeType: "president", party: "pl_pis" },
  { state: "PL", officeType: "primeMinister", party: "pl_ko" },
];

export const PL_DEPUTIES_2027: HistoricalSeat[] = expandChamber(
  DEPUTIES_BY_REGION_2027,
  "sejmDeputy"
);

export const PL_SENATORS_2027: HistoricalSeat[] = expandChamber(SENATORS_BY_REGION_2027, "senator");

export const PL_2027_SEATS: HistoricalSeat[] = [
  ...PL_EXECUTIVE_2027,
  ...PL_DEPUTIES_2027,
  ...PL_SENATORS_2027,
];
