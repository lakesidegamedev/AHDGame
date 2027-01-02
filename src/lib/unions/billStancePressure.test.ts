import { ObjectId, type Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { loadUnionBillPulls } from "./billStancePressure";

describe("loadUnionBillPulls", () => {
  it("nets each bill's union stances and leaves out candidates and other bills", async () => {
    const memory = createInMemoryDb();
    const bill = new ObjectId();
    const quiet = new ObjectId();
    const other = new ObjectId();
    const [strong, weak] = [new ObjectId(), new ObjectId()];
    memory.seed("unions", [
      { _id: strong, approval: 80 },
      { _id: weak, approval: 30 },
    ]);
    memory.seed("unionEndorsements", [
      { _id: new ObjectId(), unionId: strong, billId: bill, stance: "endorse" },
      { _id: new ObjectId(), unionId: weak, billId: bill, stance: "oppose" },
      { _id: new ObjectId(), unionId: strong, billId: other, stance: "oppose" },
      { _id: new ObjectId(), unionId: strong, kind: "candidate", candidateId: new ObjectId() },
    ]);
    const pulls = await loadUnionBillPulls(memory as unknown as Db, [
      { _id: bill },
      { _id: quiet },
    ]);
    expect([...pulls]).toEqual([[bill.toString(), 5]]);
  });
});
