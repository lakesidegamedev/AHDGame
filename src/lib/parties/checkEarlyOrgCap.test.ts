import { describe, expect, it, vi } from "vitest";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { checkEarlyNationalOrgCap } from "./checkEarlyOrgCap";

describe("checkEarlyNationalOrgCap", () => {
  it("skips database lookups outside turns 49-72 or for state-pool builds", async () => {
    const db = createMockDb() as unknown as MockDb;
    expect(
      await checkEarlyNationalOrgCap(db as never, {
        countryId: "US",
        partyId: "5",
        scope: "national-targeted",
        currentTurn: 100,
      })
    ).toBeUndefined();
    expect(
      await checkEarlyNationalOrgCap(db as never, {
        countryId: "US",
        partyId: "5",
        scope: "state",
        currentTurn: 55,
      })
    ).toBeUndefined();
    expect(db.collectionMocks.politicalParties).toBeUndefined();
  });

  it("blocks national org building during turns 49-72 when an unseated default party has an open chair election", async () => {
    const db = createMockDb() as unknown as MockDb;
    db.collection("politicalParties").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ sequentialId: 1 }]),
    });
    db.collection("nationalPartyElections").countDocuments.mockResolvedValue(1);

    const refusal = await checkEarlyNationalOrgCap(db as never, {
      countryId: "US",
      partyId: "5",
      scope: "national-targeted",
      currentTurn: 52,
    });
    expect(refusal).toContain("founding national chair elections");
  });

  it("enforces the per-turn national org build cap during turns 49-72 once default chairs are seated", async () => {
    const db = createMockDb() as unknown as MockDb;
    db.collection("politicalParties").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collection("orgRegLedger").countDocuments.mockResolvedValueOnce(2).mockResolvedValueOnce(3);

    expect(
      await checkEarlyNationalOrgCap(db as never, {
        countryId: "US",
        partyId: "5",
        scope: "national-targeted",
        currentTurn: 55,
      })
    ).toBeUndefined();

    const refusal = await checkEarlyNationalOrgCap(db as never, {
      countryId: "US",
      partyId: "5",
      scope: "national-targeted",
      currentTurn: 55,
    });
    expect(refusal).toContain("Early-iteration fairness cap");
  });
});
