import { describe, expect, it } from "vitest";
import type { CountryId } from "@/lib/constants/countries";
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";
import { seatGroupsFor } from "@/lib/seats/rules/historicalSeats";
import {
  buildRpSourceStateCountryMap,
  remapCountrySeatsForRp,
  remapHistoricalSeatsForRp,
} from "./rpHistoricalSeats";
import {
  isRpRegionId,
  RP_ACTIVE_COUNTRIES,
  RP_DEMOTED_TO_BACKGROUND,
  RP_PRESET_ID,
} from "./rpModeManifest";

describe("rpHistoricalSeats", () => {
  it("drops demoted CA/PL/SE and background IE seats", () => {
    const seats: HistoricalSeat[] = [
      { state: "ON", officeType: "caCommons", party: "ca_lib", seatsHeld: 78 },
      { state: "PL_MAZ", officeType: "sejmDeputy", party: "pl_ko", seatsHeld: 40 },
      { state: "SE_STO", officeType: "member", party: "se_sap", seatsHeld: 12 },
      { state: "IE_DUB", officeType: "dail", party: "ie_ff", seatsHeld: 15 },
      { state: "NY", officeType: "house", party: "democrat", seatsHeld: 26 },
    ];
    const map = buildRpSourceStateCountryMap();
    map.set("ON", "CA");
    map.set("PL_MAZ", "PL");
    map.set("SE_STO", "SE");
    map.set("IE_DUB", "IE");

    const remapped = remapHistoricalSeatsForRp(seats, map);
    expect(remapped).toEqual([
      { state: "US_NE", officeType: "house", party: "democrat", seatsHeld: 26 },
    ]);
  });

  it("skips unknown foreign states instead of tagging them as US", () => {
    const seats: HistoricalSeat[] = [
      { state: "MYSTERY_REGION", officeType: "member", party: "unknown", seatsHeld: 5 },
      { state: "TX", officeType: "house", party: "republican", seatsHeld: 25 },
    ];
    const remapped = remapHistoricalSeatsForRp(seats, buildRpSourceStateCountryMap());
    expect(remapped).toEqual([
      { state: "US_S", officeType: "house", party: "republican", seatsHeld: 25 },
    ]);
  });

  it("drops suppressed US offices and keeps president, vicePresident, and aggregated house", () => {
    const usSeats: HistoricalSeat[] = [
      { state: "US", officeType: "president", party: "republican" },
      { state: "US", officeType: "vicePresident", party: "republican" },
      { state: "NY", officeType: "senate", party: "democrat", senateClass: 1 },
      { state: "NY", officeType: "governor", party: "democrat" },
      { state: "NY", officeType: "stateSenate", party: "democrat", seatsHeld: 42 },
      { state: "NY", officeType: "house", party: "democrat", seatsHeld: 19 },
      { state: "MA", officeType: "house", party: "democrat", seatsHeld: 9 },
      { state: "PA", officeType: "house", party: "republican", seatsHeld: 10 },
    ];

    const remapped = remapCountrySeatsForRp("US", usSeats);
    expect(remapped).toEqual([
      { state: "US", officeType: "president", party: "republican" },
      { state: "US", officeType: "vicePresident", party: "republican" },
      { state: "US_NE", officeType: "house", party: "democrat", seatsHeld: 28 },
      { state: "US_NE", officeType: "house", party: "republican", seatsHeld: 10 },
    ]);
  });

  it("drops sub-national offices on 1-region RP nations and keeps national seats unmerged", () => {
    const deSeats: HistoricalSeat[] = [
      { state: "BY", officeType: "ministerPresident", party: "de_csu" },
      { state: "BY", officeType: "landtag", party: "de_csu", seatsHeld: 85 },
      { state: "BW", officeType: "bundestag", party: "de_cdu", seatsHeld: 20 },
      { state: "BY", officeType: "bundestag", party: "de_cdu", seatsHeld: 12 },
    ];
    expect(remapCountrySeatsForRp("DE", deSeats)).toEqual([
      { state: "DE_ALL", officeType: "bundestag", party: "de_cdu", seatsHeld: 32 },
    ]);

    const jpSeats: HistoricalSeat[] = [
      { state: "TYO", officeType: "governor", party: "jp_ldp" },
      { state: "TYO", officeType: "regionalCouncil", party: "jp_ldp", seatsHeld: 30 },
      { state: "TYO", officeType: "sangiin", party: "jp_ldp", seatsHeld: 2, chamberClass: 1 },
      { state: "OSK", officeType: "sangiin", party: "jp_ldp", seatsHeld: 1, chamberClass: 1 },
      { state: "TYO", officeType: "sangiin", party: "jp_ldp", seatsHeld: 3, chamberClass: 2 },
    ];
    expect(remapCountrySeatsForRp("JP", jpSeats)).toEqual([
      { state: "JP_ALL", officeType: "sangiin", party: "jp_ldp", seatsHeld: 3, chamberClass: 1 },
      { state: "JP_ALL", officeType: "sangiin", party: "jp_ldp", seatsHeld: 3, chamberClass: 2 },
    ]);

    const execSeats: HistoricalSeat[] = [
      { state: "FR_IDF", officeType: "president", party: "fr_re" },
      { state: "FR_IDF", officeType: "primeMinister", party: "fr_re" },
    ];
    expect(remapCountrySeatsForRp("FR", execSeats)).toEqual([
      { state: "FR", officeType: "president", party: "fr_re" },
      { state: "FR", officeType: "primeMinister", party: "fr_re" },
    ]);
  });

  it("remaps the real 2027-default preset seat groups cleanly", () => {
    const groups = seatGroupsFor(RP_PRESET_ID);
    const activeSet = new Set<string>(RP_ACTIVE_COUNTRIES);
    const demotedSet = new Set<string>(RP_DEMOTED_TO_BACKGROUND);

    for (const [rawCid, groupSeats] of Object.entries(groups)) {
      const cid = rawCid as CountryId;
      if (!groupSeats) continue;
      const remapped = remapCountrySeatsForRp(cid, groupSeats);
      if (demotedSet.has(cid) || !activeSet.has(cid)) {
        expect(remapped).toEqual([]);
        continue;
      }
      for (const seat of remapped) {
        expect(seat.state === cid || isRpRegionId(seat.state)).toBe(true);
      }
    }

    const usRemapped = remapCountrySeatsForRp("US", groups.US ?? []);
    expect(usRemapped.some((s) => s.officeType === "senate")).toBe(false);
    expect(usRemapped.some((s) => s.officeType === "governor")).toBe(false);
    expect(usRemapped.some((s) => s.officeType === "stateSenate")).toBe(false);
    const houseTotal = usRemapped
      .filter((s) => s.officeType === "house")
      .reduce((sum, s) => sum + (s.seatsHeld ?? 1), 0);
    expect(houseTotal).toBe(435);

    for (const multiRegionCid of ["CN", "RU"] as const) {
      const govs = remapCountrySeatsForRp(multiRegionCid, groups[multiRegionCid] ?? []).filter(
        (s) => s.officeType === "governor"
      );
      expect(new Set(govs.map((g) => g.state)).size).toBe(govs.length);
    }
  });
});
