import { ObjectId, type Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { fadeBoardScandals } from "./scandals";

describe("fadeBoardScandals", () => {
  it("forgets one scandal per clean year and not twice in one turn", async () => {
    const memory = createInMemoryDb();
    const clean = new ObjectId();
    const recent = new ObjectId();
    memory.seed("corporations", [
      { _id: clean, boardScandals: 2, lastBoardScandalTurn: 52 },
      { _id: recent, boardScandals: 1, lastBoardScandalTurn: 53 },
    ]);
    const db = memory as unknown as Db;
    expect(await fadeBoardScandals(db, 100)).toBe(1);
    expect(await fadeBoardScandals(db, 100)).toBe(0);
    const docs = memory.collection("corporations").docs;
    expect(docs.find((d) => clean.equals(d._id as ObjectId))?.boardScandals).toBe(1);
    expect(docs.find((d) => recent.equals(d._id as ObjectId))?.boardScandals).toBe(1);
  });
});
