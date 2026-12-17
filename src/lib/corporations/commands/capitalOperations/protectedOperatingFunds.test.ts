import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { fundProtectedOperatingReserves } from "@/lib/turn/corporation/fundProtectedOperatingReserves";
import { updateProtectedOperatingFunds } from "./protectedOperatingFunds";

vi.mock("@/lib/api/requireCorporationActions", () => ({
  requireCorporationActionsEnabled: async () => null,
}));

function fixture() {
  const { db, memory } = createTransactionalMemoryDb();
  const _id = new ObjectId();
  const ceoId = new ObjectId();
  const userId = new ObjectId();
  memory.seed("gameState", [{ _id: "current", currentTurn: 10 }]);
  memory.seed("corporations", [
    { _id, ceoId, userId, countryId: "US", liquidCurrencyCode: "USD", liquidCapital: 100 },
  ]);
  const ceo = { userId: userId.toHexString(), activeCharacterId: ceoId.toHexString() };
  return {
    db,
    ceo,
    id: _id.toHexString(),
    read: () => corporationsCollection(db).findOne({ _id }),
  };
}

describe("protected operating funds commands", () => {
  it("moves funds for the CEO and handles concurrent withdrawals without overdraw", async () => {
    const { db, ceo, id, read } = fixture();
    const otherOwner = { userId: new ObjectId().toHexString() };
    expect(
      (await updateProtectedOperatingFunds(db, id, otherOwner, { kind: "fund", amount: 80 })).status
    ).toBe(403);
    expect(
      (await updateProtectedOperatingFunds(db, id, ceo, { kind: "fund", amount: 80 })).status
    ).toBe(200);
    const results = await Promise.all([
      updateProtectedOperatingFunds(db, id, ceo, { kind: "release", amount: 60 }),
      updateProtectedOperatingFunds(db, id, ceo, { kind: "release", amount: 60 }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 400]);
    expect(await read()).toMatchObject({ liquidCapital: 80, operatingReserveBalance: 20 });
  });

  it("funds once per turn and leaves existing businesses without a schedule untouched", async () => {
    const { db, ceo, id, read } = fixture();
    await fundProtectedOperatingReserves(db, 10);
    expect(await read()).not.toHaveProperty("operatingReserveBalance");
    const schedule = await updateProtectedOperatingFunds(db, id, ceo, {
      kind: "recurring",
      amount: 60,
    });
    expect(schedule.status).toBe(200);
    await fundProtectedOperatingReserves(db, 10);
    await fundProtectedOperatingReserves(db, 10);
    expect(await read()).toMatchObject({
      liquidCapital: 40,
      operatingReserveBalance: 60,
      operatingReserveFundedTurn: 10,
    });
    await fundProtectedOperatingReserves(db, 11);
    expect(await read()).toMatchObject({
      liquidCapital: 0,
      operatingReserveBalance: 100,
      operatingReserveFundedTurn: 11,
    });
  });
});
