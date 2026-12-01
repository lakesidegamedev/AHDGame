import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { writeParentBranding } from "./parentBrandingWrite";

function fixture() {
  const { db, memory } = createTransactionalMemoryDb();
  const parent = new ObjectId(),
    sub = new ObjectId(),
    user = new ObjectId(),
    ceo = new ObjectId();
  memory.seed("corporations", [
    { _id: parent, userId: user, ceoId: ceo, ceoType: "character" },
    {
      _id: sub,
      name: "Before",
      ceoType: "npp",
      totalShares: 100,
      subsidiaryFormalizedAtTurn: 1,
      shareholders: [{ corporationId: parent, shares: 60 }],
    },
  ]);
  memory.seed("shareOrders", []);
  memory.seed("shareListings", []);
  const actor = { userId: user.toHexString(), activeCharacterId: ceo.toHexString() };
  const save = () =>
    writeParentBranding(db, actor, sub, parent, { name: "Before" }, { $set: { name: "After" } });
  return { db, memory, parent, sub, actor, save };
}

describe("parent branding write", () => {
  it("rechecks parent control and applies the requested update once", async () => {
    const { memory, sub, save } = fixture();
    expect((await Promise.all([save(), save()])).sort()).toEqual([false, true]);
    expect(await memory.collection("corporations").findOne({ _id: sub })).toMatchObject({
      name: "After",
    });
  });
  it.each(["player CEO", "parent CEO", "control", "formalization"])(
    "rejects a changed %s",
    async (change) => {
      const { memory, sub, parent, save } = fixture();
      const corps = memory.collection("corporations");
      if (change === "player CEO")
        await corps.updateOne({ _id: sub }, { $set: { ceoType: "character", ceoVacant: false } });
      if (change === "parent CEO")
        await corps.updateOne({ _id: parent }, { $set: { ceoId: new ObjectId() } });
      if (change === "control")
        await corps.updateOne(
          { _id: sub },
          { $set: { shareholders: [{ corporationId: parent, shares: 49 }] } }
        );
      if (change === "formalization")
        await corps.updateOne({ _id: sub }, { $unset: { subsidiaryFormalizedAtTurn: "" } });
      expect(await save()).toBe(false);
      expect(await corps.findOne({ _id: sub })).toMatchObject({ name: "Before" });
    }
  );
});
