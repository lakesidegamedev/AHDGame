import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { spendPoliticalStrength } from "./spendPoliticalStrength";

describe("vacant state party spend", () => {
  it.each(["chairId", "viceChairId", "treasurerId"] as const)(
    "refuses without charging if %s fills before debit",
    async (seat) => {
      const f = createTransactionalMemoryDb();
      f.memory.seed("statePartyOrg", [
        {
          _id: "CA_1",
          countryId: "US",
          stateId: "CA",
          partyId: "1",
          politicalStrength: 20,
          chairId: null,
          viceChairId: null,
          treasurerId: null,
          [seat]: new ObjectId(),
        },
      ]);
      const result = await spendPoliticalStrength(
        {
          countryId: "US",
          stateId: "CA",
          partyId: "1",
          scope: "state",
          requireVacantStateOffices: true,
          baseCost: 2,
          action: "build-org",
          turn: 1,
          now: new Date(),
        },
        f.db
      );
      expect(result).toMatchObject({ ok: false, reason: "vacancy-changed" });
      expect(
        (
          await f.db
            .collection<{ _id: string; politicalStrength: number }>("statePartyOrg")
            .findOne({ _id: "CA_1" })
        )?.politicalStrength
      ).toBe(20);
      expect(await f.db.collection("partyPoliticalStrengthLedger").countDocuments({})).toBe(0);
    }
  );
  it("permits an appointed campaigner when elected seats are vacant", async () => {
    const f = createTransactionalMemoryDb();
    f.memory.seed("statePartyOrg", [
      {
        _id: "CA_1",
        countryId: "US",
        stateId: "CA",
        partyId: "1",
        politicalStrength: 20,
        campaignerId: new ObjectId(),
      },
    ]);
    const result = await spendPoliticalStrength(
      {
        countryId: "US",
        stateId: "CA",
        partyId: "1",
        scope: "state",
        requireVacantStateOffices: true,
        baseCost: 2,
        action: "build-org",
        turn: 1,
        now: new Date(),
      },
      f.db
    );
    expect(result).toMatchObject({ ok: true, newPoliticalStrength: 18 });
  });
});
