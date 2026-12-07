import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { Impeachment } from "@/lib/db/types/impeachment";
import { loadImpeachmentFallbackContext } from "./autoVoteNpps";

describe("impeachment target voting signal", () => {
  it("uses the targeted NPP minister's party and stance rather than the president's", async () => {
    const db = createInMemoryDb();
    const nppId = new ObjectId(),
      cabinetId = new ObjectId();
    db.seed("cabinetMembers", [
      { _id: cabinetId, countryId: "US", party: "2", isNPP: true, nppId },
    ]);
    db.seed("npps", [{ _id: nppId, policies: { economic: 3, social: -1 } }]);
    db.seed("electedOfficials", [
      { _id: new ObjectId(), countryId: "US", officeType: "president", party: "1" },
    ]);
    const imp = {
      countryId: "US",
      targetOffice: "cabinet",
      targetNppId: nppId,
      targetCabinetMemberId: cabinetId,
    } as Impeachment;
    const signal = await loadImpeachmentFallbackContext(db as unknown as Db, imp);
    expect(signal).toMatchObject({ targetParty: "2", targetStance: { economic: 3, social: -1 } });
  });
});
