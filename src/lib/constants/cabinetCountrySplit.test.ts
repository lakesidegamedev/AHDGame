import { describe, expect, it } from "vitest";
import { getCabinetMechanics } from "./cabinetMechanics";
import { getMinisterialOrders } from "./cabinetOrders";
import { getCabinetPositions } from "./cabinetPositions";
import { ECON_COUNTRY_CABINET_POSITIONS } from "./econCountryCabinet";

/**
 * Countries moved onto their own cabinet files. Before the split they all read
 * the shared economy list. The seat ids must not move: sitting ministers are
 * stored against them.
 */
const SPLIT_COUNTRIES = ["AU", "BR", "FR", "IN", "IR", "IT", "KR", "MX", "SA", "TR", "TW", "ZA"];

/** Runs its own console with agents and operations instead of orders. */
const CONSOLE_SEAT = "director_of_intelligence";

describe("split country cabinets", () => {
  it("keeps the shared seat ids for all twelve countries", () => {
    const sharedIds = ECON_COUNTRY_CABINET_POSITIONS.map((position) => position.id);
    for (const countryId of SPLIT_COUNTRIES) {
      expect(
        getCabinetPositions(countryId).map((position) => position.id),
        countryId
      ).toEqual(sharedIds);
    }
  });

  it("gives each split country its own position list", () => {
    for (const countryId of SPLIT_COUNTRIES) {
      expect(getCabinetPositions(countryId), countryId).not.toBe(ECON_COUNTRY_CABINET_POSITIONS);
    }
  });

  it("still loads mechanics and orders for every seat", () => {
    for (const countryId of SPLIT_COUNTRIES) {
      for (const position of getCabinetPositions(countryId)) {
        const label = `${countryId}:${position.id}`;
        expect(getCabinetMechanics(countryId, position.id), label).toBeTruthy();
        if (position.id === CONSOLE_SEAT) continue;
        expect(getMinisterialOrders(countryId, position.id).length, label).toBeGreaterThan(0);
      }
    }
  });
});
