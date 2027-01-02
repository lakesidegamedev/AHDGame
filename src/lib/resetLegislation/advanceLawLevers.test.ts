import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { advanceLawLevers } from "./advanceLawLevers";

function world(
  federalBudgets: Record<string, unknown>[],
  programs: unknown[],
  stateBudgets: Record<string, unknown>[] = [],
  boards: Record<string, unknown>[] = [{ countryId: "US", scope: "national", references: {} }]
) {
  const db = createMockDb();
  const rows = (docs: unknown[]) => ({ toArray: vi.fn().mockResolvedValue(docs) });
  db.collection("resetLawPrograms").find.mockReturnValue(rows(programs));
  db.collection("resetLawOpeningBoards").find.mockReturnValue(rows(boards));
  db.collection("federalBudget").find.mockReturnValue(rows(federalBudgets));
  db.collection("stateBudgets").find.mockReturnValue(rows(stateBudgets));
  return db;
}
const customs = { country: "US", scope: "national", familyId: "L07", choice: "far_right" };
const stateRtw = {
  country: "US",
  scope: "regional",
  regionId: "TX",
  familyId: "L58",
  choice: "far_right",
};
const writtenFederal = (db: ReturnType<typeof createMockDb>) =>
  db.collectionMocks.federalBudget!.bulkWrite.mock.calls[0]?.[0][0].updateOne;
const writtenState = (db: ReturnType<typeof createMockDb>) =>
  db.collectionMocks.stateBudgets!.bulkWrite.mock.calls[0]?.[0][0].updateOne;

describe("advanceLawLevers", () => {
  it("takes one step toward the national law in force and stamps the turn", async () => {
    const db = world([{ _id: "federal" }], [customs]);
    await advanceLawLevers(db as unknown as Db, "world", 9);
    expect(writtenFederal(db).filter).toEqual({ _id: "federal" });
    const { lawLevers } = writtenFederal(db).update.$set;
    expect(lawLevers.turn).toBe(9);
    expect(lawLevers.importFreight).toBeLessThan(1);
    expect(lawLevers.importFreight).toBeGreaterThan(0.95);
  });

  it("does not step twice when a turn is run again", async () => {
    const db = world([{ _id: "federal", lawLevers: { turn: 9, importFreight: 0.9 } }], [customs]);
    expect(await advanceLawLevers(db as unknown as Db, "world", 9)).toEqual({
      countries: 0,
      regions: 0,
    });
    expect(writtenFederal(db)).toBeUndefined();
  });

  it("walks back to neutral once the law is gone", async () => {
    const db = world([{ _id: "federal", lawLevers: { turn: 9, importFreight: 0.8 } }], []);
    await advanceLawLevers(db as unknown as Db, "world", 10);
    expect(writtenFederal(db).update.$set.lawLevers.importFreight).toBeGreaterThan(0.8);
  });

  it("advances state lawLevers alongside national lawLevers in batched writes", async () => {
    const db = world(
      [{ _id: "federal" }],
      [customs, stateRtw],
      [{ _id: "TX", stateId: "TX", countryId: "US" }],
      [
        { countryId: "US", scope: "national", references: {} },
        { countryId: "US", scope: "regional", regionId: "TX", references: {} },
      ]
    );
    const result = await advanceLawLevers(db as unknown as Db, "world", 12);
    expect(result).toEqual({ countries: 1, regions: 1 });
    expect(writtenState(db).filter).toEqual({ _id: "TX", countryId: "US" });
    const stateLevers = writtenState(db).update.$set.lawLevers;
    expect(stateLevers.turn).toBe(12);
    expect(stateLevers.unionLawBias).toBeLessThan(0);
    expect(stateLevers.unionLawBias).toBeGreaterThan(-5);
  });

  it("walks state lawLevers back toward neutral when regional laws are cleared", async () => {
    const db = world(
      [],
      [],
      [{ _id: "TX", stateId: "TX", countryId: "US", lawLevers: { turn: 12, unionLawBias: -30 } }]
    );
    const result = await advanceLawLevers(db as unknown as Db, "world", 13);
    expect(result).toEqual({ countries: 0, regions: 1 });
    expect(writtenState(db).update.$set.lawLevers.unionLawBias).toBeGreaterThan(-30);
  });
});
