import { expect, it } from "vitest";
import { NPV_ANNUAL_DISCOUNT_RATE } from "@/lib/constants/corporations";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { settledSectorValueAnchor } from "./settledSectorValue";

const site = { sectorType: "manufacturing" as const, capacityBookAnchor: 500 };
const turns = (...profits: number[]) => profits.map((profit, i) => ({ turn: i + 1, profit }));
const worth = (profit: number) => Math.round((profit * TURNS_PER_YEAR) / NPV_ANNUAL_DISCOUNT_RATE);

it("averages recent turns, so one bad turn does not wipe out a site", () => {
  expect(settledSectorValueAnchor(site, turns(100, 100, 100, 0), 2027, 1)).toBe(worth(75));
});

it("never values a site below what its plants cost", () => {
  expect(settledSectorValueAnchor(site, turns(-50, -50), 2027, 1)).toBe(500);
});

it("has no answer for a site that has not settled a turn", () => {
  expect(settledSectorValueAnchor(site, [], 2027, 1)).toBeNull();
  expect(settledSectorValueAnchor(site, undefined, 2027, 1)).toBeNull();
});
