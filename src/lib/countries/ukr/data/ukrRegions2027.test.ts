import { describe, expect, it } from "vitest";
import { apportionSeats } from "@/lib/seeds/reference/rules/apportionSeats";
import { ukrRegions2027 } from "./ukrRegions2027";

describe("Ukraine 2027 regions", () => {
  it("shares the 450 Rada seats by population", () => {
    const populations = Object.fromEntries(ukrRegions2027.map((r) => [r._id, r.population ?? 0]));
    const seats = Object.fromEntries(ukrRegions2027.map((r) => [r._id, r.houseDistricts]));
    expect(seats).toEqual(apportionSeats(450, populations));
  });
});
