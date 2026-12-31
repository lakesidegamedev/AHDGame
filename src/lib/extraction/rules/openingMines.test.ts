import { describe, expect, it } from "vitest";
import { getStateResourceCapacity } from "@/lib/seeds/reference/stateResourceCapacity";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";
import { OPENING_MINE_NEED_2027, planOpeningMines, type OpeningMineCountry } from "./openingMines";

function world2027(): OpeningMineCountry[] {
  const regions = new Map<string, OpeningMineCountry["regions"][number][]>();
  for (const [key, row] of Object.entries(getStateResourceCapacity("2027-default"))) {
    const rows = regions.get(row.countryId) ?? [];
    rows.push({ stateId: key.split(":")[1]!, resources: row.resources });
    regions.set(row.countryId, rows);
  }
  return [...regions].map(([countryId, rows]) => ({
    countryId,
    regions: rows,
    companyPlants: [6, 4, 4],
  }));
}

describe("planOpeningMines", () => {
  const plan = planOpeningMines(world2027());
  const mines = [...plan.values()].flat();
  const recipes = (countryId: string) => plan.get(countryId)!.map((mine) => mine.strategyId);

  it("opens fuel where the fuel is, not rare earth pits", () => {
    expect(recipes("SA")).not.toContain("rare_earth_mining");
    expect(recipes("SA").some((id) => id === "oil_gas" || id === "natural_gas_drilling")).toBe(
      true
    );
    expect(recipes("PL")).toContain("coal_mining");
  });

  it("gives every company a mine on a deposit that supports it", () => {
    for (const mine of mines) expect(mine.supportedDailyRevenue).toBeGreaterThan(0);
    for (const country of plan.values()) expect(country).toHaveLength(3);
  });

  it("only uses recipes that exist, so no mine opens without a production line", () => {
    const known = new Set(SECTOR_STRATEGIES.extraction.map((strategy) => strategy.id));
    for (const id of Object.keys(OPENING_MINE_NEED_2027)) expect(known).toContain(id);
  });

  it("keeps the world mix close to what the economy orders", () => {
    const need = Object.values(OPENING_MINE_NEED_2027).reduce((a, b) => a + b, 0);
    for (const [id, wanted] of Object.entries(OPENING_MINE_NEED_2027)) {
      const share = mines.filter((mine) => mine.strategyId === id).length / mines.length;
      expect(Math.abs(share - wanted / need), id).toBeLessThan(0.08);
    }
  });

  it("spreads companies after the same resource over different deposits", () => {
    const [first, second] = planOpeningMines(
      [
        {
          countryId: "XX",
          regions: [
            { stateId: "BIG", resources: { coal: 900 } },
            { stateId: "SMALL", resources: { coal: 300 } },
          ],
          companyPlants: [2, 2],
        },
      ],
      { coal_mining: 1 }
    ).get("XX")!;
    expect([first!.stateId, second!.stateId]).toEqual(["BIG", "SMALL"]);
  });

  it("leaves out a country with nothing to mine", () => {
    const barren = { countryId: "XX", regions: [], companyPlants: [2] };
    expect(planOpeningMines([barren]).size).toBe(0);
  });
});
