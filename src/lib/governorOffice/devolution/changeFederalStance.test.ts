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

describe("UK stances inherit through the sitting ministry", () => {
  const changeUK = (db: Db, stateId: string, policy: "independence" | "pro") =>
    changeFederalStance(db, { countryId: "UK", stateId, policy });
  const setup = () => {
    const db = createMockDb();
    db.collection("states").findOne.mockResolvedValue({ _id: "SCO" });
    const collection = db.collection("governorOfficeState");
    collection.findOne.mockResolvedValue({
      gubernatorialActions: 2,
      westminsterStances: { WAL: { policy: "pro", changedAtTurn: 99 } },
    });
    collection.updateOne.mockResolvedValue({ modifiedCount: 1 });
    return { db: db as unknown as Db, mock: db, collection };
  };
  beforeEach(() => vi.clearAllMocks());

  it("changes Scotland without overwriting Wales or its cooldown", async () => {
    const { db, collection } = setup();
    expect((await changeUK(db, "SCO", "independence")).status).toBe(200);
    const [filter, update] = collection.updateOne.mock.calls[0];
    expect(filter).toMatchObject({
      countryId: "UK",
      stateId: getNationalStateId("UK"),
      gubernatorialActions: { $gte: 2 },
      "westminsterStances.SCO.policy": { $exists: false },
      "westminsterStances.SCO.changedAtTurn": { $exists: false },
    });
    expect(update.$set).toHaveProperty("westminsterStances.SCO", {
      policy: "independence",
      changedAtTurn: 100,
    });
    expect(update.$set).not.toHaveProperty("westminsterStances.WAL");
    expect(update.$inc).toEqual({ gubernatorialActions: -2 });
  });

  it("rejects Wales on its own cooldown without spending AP", async () => {
    const { db, collection } = setup();
    expect((await changeUK(db, "WAL", "independence")).status).toBe(400);
    expect(collection.updateOne).not.toHaveBeenCalled();
  });

  it("reports a lost concurrent update without claiming success", async () => {
    const { db, collection } = setup();
    collection.updateOne.mockResolvedValue({ modifiedCount: 0 });
    expect((await changeUK(db, "SCO", "pro")).status).toBe(409);
  });

  it("does not create a national office with a new AP balance when missing", async () => {
    const { db, collection } = setup();
    collection.findOne.mockResolvedValue(null);
    expect((await changeUK(db, "NIR", "pro")).status).toBe(409);
    expect(collection.updateOne).not.toHaveBeenCalled();
  });

  it("lets a new ministry change each inherited region, then starts a fresh cooldown", async () => {
    const { db, collection } = setup();
    const mock = db as unknown as ReturnType<typeof createMockDb>;
    mock.collection("governmentFormations").findOne.mockResolvedValue({
      status: "formed",
      cycle: 2,
      pmCharacterId: "new-pm",
      formedTurn: 100,
    });
    expect((await changeUK(db, "WAL", "independence")).status).toBe(200);
    const [filter, update] = collection.updateOne.mock.calls[0];
    expect(filter["westminsterStances.WAL.changedUnderGovernment"]).toEqual({ $exists: false });
    const stance = update.$set["westminsterStances.WAL"];
    expect(stance.changedUnderGovernment).toBeTruthy();
    collection.findOne.mockResolvedValue({
      gubernatorialActions: 2,
      westminsterStances: { WAL: stance },
    });
    expect((await changeUK(db, "WAL", "pro")).status).toBe(400);
    expect(collection.updateOne).toHaveBeenCalledTimes(1);
  });

  it("rejects a departed or missing region without changing policy or spending AP", async () => {
    const { db, collection } = setup();
    const mock = db as unknown as ReturnType<typeof createMockDb>;
    mock.collection("states").findOne.mockResolvedValue(null);
    expect((await changeUK(db, "SCO", "pro")).status).toBe(404);
    expect(collection.updateOne).not.toHaveBeenCalled();
  });
});
