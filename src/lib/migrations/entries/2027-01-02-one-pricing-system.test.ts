import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { MIGRATIONS } from "../registry";
import { migration } from "./2027-01-02-one-pricing-system";

const sites = [
  { _id: "cost", pricingMode: "costPlus", pricingPosture: 0.1, costPlusCostBasis: { turn: 4 } },
  { _id: "under-cost", pricingMode: "costPlus", pricingPosture: -0.1, autoPricingStance: "margin" },
  { _id: "bare-cost", pricingMode: "costPlus" },
  { _id: "undercut", pricingMode: "market", pricingPosture: null, autoPricingStance: "undercut" },
  { _id: "margin", autoPricingStance: "margin" },
  { _id: "own-price", pricingMode: "market", pricingPosture: 0.2, autoPricingStance: "undercut" },
  {
    _id: "directed",
    pricingMode: "market",
    pricingPosture: 0,
    parentDirectedPricing: { pricingMode: "market", pricingPosture: 0, untilTurn: 9 },
  },
  { _id: "untouched", pricingPosture: 0.05 },
];

const moved = {
  cost: { _id: "cost", pricingPosture: null, priceFloorMarkup: 0.1 },
  "under-cost": { _id: "under-cost", pricingPosture: null, priceFloorMarkup: 0 },
  "bare-cost": { _id: "bare-cost", pricingPosture: null, priceFloorMarkup: 0 },
  undercut: { _id: "undercut", pricingPosture: -0.08 },
  margin: { _id: "margin", pricingPosture: 0.15 },
  "own-price": { _id: "own-price", pricingPosture: 0.2 },
  directed: {
    _id: "directed",
    pricingPosture: 0,
    parentDirectedPricing: { pricingPosture: 0, untilTurn: 9 },
  },
  untouched: { _id: "untouched", pricingPosture: 0.05 },
};

function world() {
  const memory = createInMemoryDb();
  memory.collection("corporateSectors").docs.push(...(structuredClone(sites) as never[]));
  const read = () =>
    Object.fromEntries(memory.collection("corporateSectors").docs.map((doc) => [doc._id, doc]));
  return { db: memory as unknown as Db, read };
}

describe("2027-01-02-one-pricing-system", () => {
  it("runs in the normal chain, so saved worlds get it too", () => {
    expect(MIGRATIONS).toContain(migration);
    expect(migration.idempotent).toBe(true);
  });

  it("keeps what each old mode was for, and a rerun changes nothing", async () => {
    const { db, read } = world();
    const first = await migration.execute(db, { dryRun: false });
    expect(first.documentsScanned).toBe(7);
    expect(read()).toEqual(moved);
    const second = await migration.execute(db, { dryRun: false });
    expect(second).toMatchObject({ documentsScanned: 0, documentsUpdated: 0 });
    expect(read()).toEqual(moved);
  });

  it("only counts on a dry run", async () => {
    const { db, read } = world();
    const before = structuredClone(read());
    const result = await migration.execute(db, { dryRun: true });
    expect(result.notes).toEqual([
      "3 cost-plus sites get a lowest price",
      "2 sites get the target of their automatic stance",
    ]);
    expect(read()).toEqual(before);
  });
});
