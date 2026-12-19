import { beforeEach, describe, it, expect, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { getNationalStateId } from "@/lib/policy/nationalStateId";
import { changeFederalStance } from "./changeFederalStance";

vi.mock("@/lib/turn/currentTurn", () => ({ getCurrentTurn: vi.fn().mockResolvedValue(100) }));

describe("national stances on a country's independence bids", () => {
  const setup = () => {
    const db = createMockDb();
    db.collection("states").findOne.mockResolvedValue({ _id: "TX" });
    db.collection("states").find.mockImplementation(() => ({
      toArray: vi
        .fn()
        .mockResolvedValue([
          { _id: "ME" },
          { _id: "NH" },
          { _id: "VT" },
          { _id: "MA" },
          { _id: "RI" },
          { _id: "CT" },
        ]),
    }));
    const collection = db.collection("governorOfficeState");
    collection.findOne.mockResolvedValue({ gubernatorialActions: 2, westminsterStances: {} });
    collection.updateOne.mockResolvedValue({ modifiedCount: 1 });
    return { db: db as unknown as Db, mock: db, collection };
  };
  beforeEach(() => vi.clearAllMocks());

  it("lets the US national office take a stance on Texas without a UK ministry", async () => {
    const { db, mock, collection } = setup();
    expect(
      (await changeFederalStance(db, { countryId: "US", stateId: "TX", policy: "pro" })).status
    ).toBe(200);
    const [filter, update] = collection.updateOne.mock.calls[0];
    expect(filter).toMatchObject({
      countryId: "US",
      stateId: getNationalStateId("US"),
      "westminsterStances.TX.policy": { $exists: false },
    });
    expect(update.$set["westminsterStances.TX"]).toEqual({ policy: "pro", changedAtTurn: 100 });
    expect(update.$set["westminsterStances.TX"]).not.toHaveProperty("changedUnderGovernment");
    expect(mock.collection("governmentFormations").findOne).not.toHaveBeenCalled();
  });

  it("stores a bloc stance under the bloc id and requires every member to still exist", async () => {
    const { db, collection } = setup();
    expect(
      (await changeFederalStance(db, { countryId: "US", stateId: "NE_BLOC", policy: "pro" })).status
    ).toBe(200);
    expect(collection.updateOne.mock.calls[0][1].$set).toHaveProperty([
      "westminsterStances.NE_BLOC",
    ]);
    collection.updateOne.mockClear();
    const mock = db as unknown as ReturnType<typeof createMockDb>;
    mock.collection("states").find.mockImplementation(() => ({
      toArray: vi.fn().mockResolvedValue([{ _id: "ME" }]),
    }));
    expect(
      (await changeFederalStance(db, { countryId: "US", stateId: "NE_BLOC", policy: "pro" })).status
    ).toBe(404);
    expect(collection.updateOne).not.toHaveBeenCalled();
  });

  it("rejects a bloc member and another country's region", async () => {
    const { db, collection } = setup();
    expect(
      (await changeFederalStance(db, { countryId: "US", stateId: "ME", policy: "pro" })).status
    ).toBe(404);
    expect(
      (await changeFederalStance(db, { countryId: "US", stateId: "SCO", policy: "pro" })).status
    ).toBe(404);
    expect(collection.updateOne).not.toHaveBeenCalled();
  });
});
