import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { advanceLawLevers } from "./advanceLawLevers";

function world(budget: Record<string, unknown>, programs: unknown[]) {
  const db = createMockDb();
  const rows = (docs: unknown[]) => ({ toArray: vi.fn().mockResolvedValue(docs) });
  db.collection("resetLawPrograms").find.mockReturnValue(rows(programs));
  db.collection("resetLawOpeningBoards").find.mockReturnValue(
    rows([{ countryId: "US", references: {} }])
  );
  db.collection("federalBudget").find.mockReturnValue(rows([budget]));
  return db;
}
const customs = { country: "US", familyId: "L07", choice: "far_right" };
const written = (db: ReturnType<typeof createMockDb>) =>
  db.collectionMocks.federalBudget!.bulkWrite.mock.calls[0]?.[0][0].updateOne;

describe("advanceLawLevers", () => {
  it("takes one step toward the law in force and stamps the turn", async () => {
    const db = world({ _id: "federal" }, [customs]);
    await advanceLawLevers(db as unknown as Db, "world", 9);
    expect(written(db).filter).toEqual({ _id: "federal" });
    const { lawLevers } = written(db).update.$set;
    expect(lawLevers.turn).toBe(9);
    expect(lawLevers.importFreight).toBeLessThan(1);
    expect(lawLevers.importFreight).toBeGreaterThan(0.95);
  });

  it("does not step twice when a turn is run again", async () => {
    const db = world({ _id: "federal", lawLevers: { turn: 9, importFreight: 0.9 } }, [customs]);
    expect(await advanceLawLevers(db as unknown as Db, "world", 9)).toEqual({ countries: 0 });
    expect(written(db)).toBeUndefined();
  });

  it("walks back to neutral once the law is gone", async () => {
    const db = world({ _id: "federal", lawLevers: { turn: 9, importFreight: 0.8 } }, []);
    await advanceLawLevers(db as unknown as Db, "world", 10);
    expect(written(db).update.$set.lawLevers.importFreight).toBeGreaterThan(0.8);
  });
});
