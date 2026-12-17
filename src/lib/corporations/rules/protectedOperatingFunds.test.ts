import { describe, expect, it } from "vitest";
import { allocateOperatingExpense, operatingReserveTransfer } from "./protectedOperatingFunds";

describe("protected operating reserve", () => {
  it("conserves cash when the CEO funds or releases the reserve", () => {
    const opening = { liquid: 875, reserve: 125 };
    const funded = operatingReserveTransfer(opening, { direction: "fund", amount: 125 });
    expect(funded).toEqual({ liquid: 750, reserve: 250, moved: 125 });
    expect(operatingReserveTransfer(funded!, { direction: "release", amount: 125 })).toEqual({
      ...opening,
      moved: 125,
    });
  });

  it("bounds recurring funding and refuses an unfunded manual withdrawal", () => {
    const opening = { liquid: 25, reserve: 15 };
    expect(
      operatingReserveTransfer(opening, { direction: "fund", amount: 30, allowPartial: true })
    ).toEqual({ liquid: 0, reserve: 40, moved: 25 });
    expect(operatingReserveTransfer(opening, { direction: "release", amount: 30 })).toBeNull();
  });

  it("uses liquid cash first and caps the reserve draw at identified current costs", () => {
    const expenses = { wages: 35, operatingInputs: 60, upkeep: 20 };
    expect(allocateOperatingExpense({ liquid: 85, reserve: 200, ...expenses })).toEqual({
      liquidPaid: 85,
      reservePaid: 30,
      unpaid: 0,
    });
    expect(allocateOperatingExpense({ liquid: -10, reserve: 10, ...expenses })).toEqual({
      liquidPaid: 0,
      reservePaid: 10,
      unpaid: 105,
    });
  });
});
