import type { Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { HealContext } from "../types";
import { defect } from "./AHD-2027-opening-program-fit";

const ctx: HealContext = { env: "prod", dryRun: true, now: new Date("2027-01-02T00:00:00Z") };

function world(currentTurn: number, preset = "2027-default") {
  const memory = createInMemoryDb();
  memory.seed("gameState", [{ _id: "current", currentTurn, preset }]);
  memory.seed("federalBudget", [
    { _id: "DE", countryId: "DE" },
    { _id: "UK", countryId: "UK", programCostScaleByCategoryBaseline: { other: 1 } },
    { _id: "FR", countryId: "FR" },
  ]);
  return memory as unknown as Db;
}

describe("2027 opening program fit repair", () => {
  it("picks only unfitted law-book countries in a young world", async () => {
    const plan = await defect.plan(world(18), ctx);
    expect(plan.payload).toEqual(["DE"]);
    expect(plan.moneyDelta).toBe(0);
  });
  it("refuses an established world and other eras", async () => {
    expect((await defect.detect(world(969), ctx)).affected).toBe(0);
    expect((await defect.detect(world(18, "1991-default"), ctx)).affected).toBe(0);
  });
});
