import { describe, it, expect } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { retirePaidOffPersonalCredit } from "./retirement";
import { loadBankingPolicy } from "@/lib/banking/policy";

function setup(closed = true) {
  const fixture = createTransactionalMemoryDb();
  fixture.memory.seed("gameConfig", [
    {
      _id: "default",
      personalLocClosed: closed,
      lineOfCreditEnabled: true,
      privateBankingEnabled: true,
    },
  ]);
  return fixture;
}
describe("personal central bank credit retirement", () => {
  it("continues servicing while any currency has principal or interest", async () => {
    const { db } = setup();
    for (const balances of [{ USD: 1 }, { EUR: 0.01 }]) {
      expect(
        await retirePaidOffPersonalCredit(db, [{ lineOfCredit: { balances, arrears: {} } }])
      ).toBe(false);
    }
    expect(
      await retirePaidOffPersonalCredit(db, [
        { lineOfCredit: { balances: {}, arrears: { JPY: 1 } } },
      ])
    ).toBe(false);
  });
  it("waits for journal entries and settlement holds", async () => {
    for (const [collection, entry] of [
      ["bankMoneyMoves", { kind: "line_of_credit", status: "partial" }],
      ["characters", { pendingLocSettlement: { key: "payment" } }],
      ["centralBanks", { pendingLocReserveCredit: { key: "credit" } }],
      ["centralBanks", { pendingLocBookMutationId: "draw" }],
    ] as const) {
      const { db, memory } = setup();
      memory.seed(collection, [{ _id: "hold", ...entry }]);
      expect(await retirePaidOffPersonalCredit(db, [])).toBe(false);
    }
  });
  it("retires once at zero and keeps private banking active", async () => {
    const { db } = setup();
    expect(
      await retirePaidOffPersonalCredit(db, [
        { lineOfCredit: { balances: { USD: 0 }, arrears: {}, accountsOpened: { USD: true } } },
      ])
    ).toBe(true);
    expect(await loadBankingPolicy(db)).toMatchObject({
      personalLocClosed: true,
      lineOfCredit: false,
      privateBanking: true,
    });
    expect(await retirePaidOffPersonalCredit(db, [])).toBe(false);
    expect(await retirePaidOffPersonalCredit(setup(false).db, [])).toBe(false);
  });
});
