/**
 * Initial 2027 Commonwealth of Australia seat roster (continuity calibration).
 *
 * House of Representatives totals 151 seats matched per state/territory to `auRegions2027.houseDistricts`.
 * Senate totals 76 seats matched per state/territory to `auRegions2027.stateSenateSeats`.
 */
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";

type AuPartySlug =
  "au_alp" | "au_lnp" | "au_grn" | "au_phon" | "au_kap" | "au_ca" | "au_jln" | "au_ind";

const HOUSE_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<AuPartySlug, number>>>>
> = {
  AU_NSW: { au_alp: 26, au_lnp: 15, au_ind: 6 }, // 47
  AU_VIC: { au_alp: 24, au_lnp: 10, au_grn: 1, au_ind: 4 }, // 39
  AU_QLD: { au_alp: 6, au_lnp: 20, au_grn: 3, au_kap: 1 }, // 30
  AU_WA: { au_alp: 9, au_lnp: 5, au_ind: 1 }, // 15
  AU_SA: { au_alp: 6, au_lnp: 2, au_ca: 1, au_ind: 1 }, // 10
  AU_TAS: { au_alp: 2, au_lnp: 3 }, // 5
  AU_ACT: { au_alp: 3 }, // 3
  AU_NT: { au_alp: 2 }, // 2
};

const SENATE_BY_REGION_2027: Readonly<
  Record<string, Readonly<Partial<Record<AuPartySlug, number>>>>
> = {
  AU_NSW: { au_alp: 4, au_lnp: 5, au_grn: 2, au_ind: 1 }, // 12
  AU_VIC: { au_alp: 4, au_lnp: 5, au_grn: 2, au_ind: 1 }, // 12
  AU_QLD: { au_alp: 3, au_lnp: 5, au_grn: 2, au_phon: 2 }, // 12
  AU_WA: { au_alp: 4, au_lnp: 5, au_grn: 2, au_ind: 1 }, // 12
  AU_SA: { au_alp: 5, au_lnp: 5, au_grn: 1, au_ind: 1 }, // 12
  AU_TAS: { au_alp: 4, au_lnp: 4, au_grn: 2, au_jln: 1, au_ind: 1 }, // 12
  AU_ACT: { au_alp: 1, au_ind: 1 }, // 2
  AU_NT: { au_alp: 1, au_lnp: 1 }, // 2
};

function expandChamber(
  byRegion: Readonly<Record<string, Readonly<Partial<Record<AuPartySlug, number>>>>>,
  officeType: "mp" | "senator"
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

export const AU_EXECUTIVE_2027: HistoricalSeat[] = [
  { state: "AU", officeType: "governorGeneral", party: "au_alp" },
  { state: "AU", officeType: "primeMinister", party: "au_alp" },
];

export const AU_HOUSE_2027: HistoricalSeat[] = expandChamber(HOUSE_BY_REGION_2027, "mp");

export const AU_SENATE_2027: HistoricalSeat[] = expandChamber(SENATE_BY_REGION_2027, "senator");

export const AU_2027_SEATS: HistoricalSeat[] = [
  ...AU_EXECUTIVE_2027,
  ...AU_HOUSE_2027,
  ...AU_SENATE_2027,
];
