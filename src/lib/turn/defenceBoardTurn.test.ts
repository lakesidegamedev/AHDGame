import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { settleBoardLateFees } from "./defenceBoardTurn";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { MONEY_MOVE_COLLECTION } from "@/lib/banking/moneyMove";

function makeWorld(input: {
  contracts: Record<string, unknown>[];
  corps: Record<string, unknown>[];
  budgets: Record<string, unknown>[];
}) {
  const { memory } = createTransactionalMemoryDb();
  memory.seed("defenceContracts", input.contracts);
  memory.seed("corporations", input.corps);
  memory.seed("federalBudget", input.budgets);
  return memory;
}

const budget = (countryId: string, balance = 0) => ({
  _id: countryId,
  countryId,
  defenseAppropriation: { balance, encumbered: 0 },
});

const contract = (over: Record<string, unknown> = {}) => ({
  _id: new ObjectId(),
  countryId: "US",
  corporationId: new ObjectId(),
  sectorId: new ObjectId(),
  component: "air",
  boardOfferId: "offer-1",
  lotsOrdered: 3,
  lotsDelivered: 0,
  pricePerLot: 2_000_000,
  dueTurn: 753,
  status: "active",
  awardedTurn: 728,
  carryReason: "retooled_off_component",
  ...over,
});

describe("settleBoardLateFees", () => {
  it("does not charge an active product-switch order before its deadline", async () => {
    const corpId = new ObjectId();
    const order = contract({ corporationId: corpId, countryId: "CA" });
    const memory = makeWorld({
      contracts: [order],
      corps: [{ _id: corpId, name: "Churchill Group", liquidCapital: 10_000_000 }],
      budgets: [budget("CA")],
    });

    expect(await settleBoardLateFees(memory as unknown as Db, 753)).toBe(0);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(10_000_000);
    expect(
      (memory.collection("federalBudget").docs[0].defenseAppropriation as { balance: number })
        .balance
    ).toBe(0);
    expect(memory.collection("defenceContracts").docs[0].lateFee).toBeUndefined();
    expect(memory.collection("defenceContracts").docs[0].lateFeeSettled).toBeUndefined();
  });

  it("charges 2% per turn up to the 20% cap on overdue product-switch orders and stops once settled", async () => {
    const corpId = new ObjectId();
    const order = contract({ corporationId: corpId, countryId: "CA" });
    const memory = makeWorld({
      contracts: [order],
      corps: [{ _id: corpId, name: "Churchill Group", liquidCapital: 10_000_000 }],
      budgets: [budget("CA")],
    });

    // Turn 754: 1 turn late -> 2% of 6,000,000 = 120,000.
    expect(await settleBoardLateFees(memory as unknown as Db, 754)).toBe(1);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(9_880_000);
    expect(memory.collection("defenceContracts").docs[0]).toMatchObject({
      lateFee: 120_000,
      lateFeePaid: true,
      lateFeePaidAmount: 120_000,
    });
    expect(memory.collection("defenceContracts").docs[0].lateFeeSettled).toBeUndefined();

    // Re-running the same turn does not double-charge.
    expect(await settleBoardLateFees(memory as unknown as Db, 754)).toBe(0);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(9_880_000);

    // Turn 755: 2 turns late -> total 4% (240,000), charges delta 120,000.
    expect(await settleBoardLateFees(memory as unknown as Db, 755)).toBe(1);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(9_760_000);
    expect(memory.collection("defenceContracts").docs[0]).toMatchObject({
      lateFee: 240_000,
      lateFeePaid: true,
      lateFeePaidAmount: 240_000,
    });

    // Turn 763: 10 turns late -> reaches 20% cap (1,200,000), settled.
    expect(await settleBoardLateFees(memory as unknown as Db, 763)).toBe(1);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(8_800_000);
    expect(
      (memory.collection("federalBudget").docs[0].defenseAppropriation as { balance: number })
        .balance
    ).toBe(1_200_000);
    expect(memory.collection("defenceContracts").docs[0]).toMatchObject({
      lateFee: 1_200_000,
      lateFeePaid: true,
      lateFeePaidAmount: 1_200_000,
      lateFeeSettled: true,
    });

    // Turn 770: already settled, no further charge.
    expect(await settleBoardLateFees(memory as unknown as Db, 770)).toBe(0);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(8_800_000);
  });

  it("caps a long-overdue product-switch order at 20% across countries consistently", async () => {
    const caCorpId = new ObjectId();
    const usCorpId = new ObjectId();
    const memory = makeWorld({
      contracts: [
        contract({
          countryId: "CA",
          corporationId: caCorpId,
          lotsOrdered: 3,
          pricePerLot: 2_080_062,
          dueTurn: 753,
        }),
        contract({
          countryId: "US",
          corporationId: usCorpId,
          lotsOrdered: 3,
          pricePerLot: 2_000_000,
          dueTurn: 753,
        }),
      ],
      corps: [
        { _id: caCorpId, name: "Churchill Group", liquidCapital: 10_000_000 },
        { _id: usCorpId, name: "Liberty Aero", liquidCapital: 10_000_000 },
      ],
      budgets: [budget("CA"), budget("US")],
    });

    expect(await settleBoardLateFees(memory as unknown as Db, 1068)).toBe(2);
    expect(
      (
        memory.collection("federalBudget").docs.find((d) => d.countryId === "CA")!
          .defenseAppropriation as { balance: number }
      ).balance
    ).toBe(1_248_037);
    expect(
      (
        memory.collection("federalBudget").docs.find((d) => d.countryId === "US")!
          .defenseAppropriation as { balance: number }
      ).balance
    ).toBe(1_200_000);
  });

  it("does not charge active orders stalled for non-product-switch reasons", async () => {
    const corpId = new ObjectId();
    const memory = makeWorld({
      contracts: [
        contract({ corporationId: corpId, carryReason: "supplier_ineligible" }),
        contract({ corporationId: corpId, carryReason: "no_output" }),
        contract({ corporationId: corpId, carryReason: "appropriation_short" }),
      ],
      corps: [{ _id: corpId, name: "Test Corp", liquidCapital: 10_000_000 }],
      budgets: [budget("US")],
    });

    expect(await settleBoardLateFees(memory as unknown as Db, 800)).toBe(0);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(10_000_000);
  });

  it("charges only the remaining delta when a stalled supplier switches back and completes late", async () => {
    const corpId = new ObjectId();
    const order = contract({ corporationId: corpId, countryId: "CA" });
    const memory = makeWorld({
      contracts: [order],
      corps: [{ _id: corpId, name: "Churchill Group", liquidCapital: 10_000_000 }],
      budgets: [budget("CA")],
    });

    // Two turns stalled past deadline -> 4% = 240,000 paid.
    expect(await settleBoardLateFees(memory as unknown as Db, 755)).toBe(1);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(9_760_000);

    // Supplier switches back and finishes 5 turns late -> total 10% = 600,000 (delta 360,000).
    const doc = memory.collection("defenceContracts").docs[0];
    doc.status = "complete";
    doc.completedTurn = 758;
    delete doc.carryReason;

    expect(await settleBoardLateFees(memory as unknown as Db, 758)).toBe(1);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(9_400_000);
    expect(
      (memory.collection("federalBudget").docs[0].defenseAppropriation as { balance: number })
        .balance
    ).toBe(600_000);
    expect(memory.collection("defenceContracts").docs[0]).toMatchObject({
      lateFee: 600_000,
      lateFeePaid: true,
      lateFeePaidAmount: 600_000,
      lateFeeSettled: true,
    });
  });

  it("settles cleanly without double-charging when a completed order already paid the same fee", async () => {
    const corpId = new ObjectId();
    const order = contract({
      corporationId: corpId,
      status: "complete",
      completedTurn: 755,
      lateFee: 240_000,
      lateFeePaid: true,
      lateFeePaidAmount: 240_000,
    });
    const memory = makeWorld({
      contracts: [order],
      corps: [{ _id: corpId, name: "Test Corp", liquidCapital: 10_000_000 }],
      budgets: [budget("US")],
    });

    expect(await settleBoardLateFees(memory as unknown as Db, 755)).toBe(0);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(10_000_000);
    expect(memory.collection("defenceContracts").docs[0]).toMatchObject({
      lateFee: 240_000,
      lateFeePaid: true,
      lateFeeSettled: true,
    });
  });

  it("does not queue partial money moves when a supplier cannot cover the fee and collects once funded", async () => {
    const corpId = new ObjectId();
    const orderA = contract({ corporationId: corpId, countryId: "CA" });
    const orderB = contract({ corporationId: corpId, countryId: "CA" });
    const memory = makeWorld({
      contracts: [orderA, orderB],
      corps: [{ _id: corpId, name: "Cash Short Corp", liquidCapital: 1_500_000 }],
      budgets: [budget("CA")],
    });

    // Each order owes 1,200,000 at cap. Cash covers only the first one.
    expect(await settleBoardLateFees(memory as unknown as Db, 800)).toBe(1);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(300_000);
    expect(memory.collection(MONEY_MOVE_COLLECTION).docs).toHaveLength(1);
    const docs = memory.collection("defenceContracts").docs;
    const paidDoc = docs.find((d) => d.lateFeePaid === true);
    const unpaidDoc = docs.find((d) => d.lateFeePaid === false);
    expect(paidDoc?.lateFeeSettled).toBe(true);
    expect(unpaidDoc?.lateFee).toBe(1_200_000);
    expect(unpaidDoc?.lateFeeSettled).toBeUndefined();

    // Once funded, the second order collects on the next sweep.
    memory.collection("corporations").docs[0].liquidCapital = 2_000_000;
    expect(await settleBoardLateFees(memory as unknown as Db, 801)).toBe(1);
    expect(memory.collection("corporations").docs[0].liquidCapital).toBe(800_000);
    expect(
      (memory.collection("federalBudget").docs[0].defenseAppropriation as { balance: number })
        .balance
    ).toBe(2_400_000);
  });
});
