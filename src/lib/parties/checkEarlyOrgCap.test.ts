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

  it("excludes state-pool ledger notes from the early national org cap while counting national and legacy notes", async () => {
    const db = createMockDb() as unknown as MockDb;
    db.collection("politicalParties").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });

    const ledgerRows = [
      {
        countryId: "US",
        turn: 55,
        partyId: "5",
        metric: "org",
        source: "action",
        note: "action:build-org:state",
      },
      {
        countryId: "US",
        turn: 55,
        partyId: "5",
        metric: "org",
        source: "action",
        note: "action:build-org:state",
      },
      {
        countryId: "US",
        turn: 55,
        partyId: "5",
        metric: "org",
        source: "action",
        note: "action:build-org:state",
      },
      {
        countryId: "US",
        turn: 55,
        partyId: "5",
        metric: "org",
        source: "action",
        note: "action:build-org:national",
      },
      {
        countryId: "US",
        turn: 55,
        partyId: "5",
        metric: "org",
        source: "action",
        note: "action:build-org",
      },
    ];

    db.collection("orgRegLedger").countDocuments.mockImplementation(
      async (filter: { note?: string | { $in?: string[] } }) => {
        const noteFilter = filter.note;
        return ledgerRows.filter((row) => {
          if (typeof noteFilter === "string") return row.note === noteFilter;
          if (noteFilter && Array.isArray(noteFilter.$in)) return noteFilter.$in.includes(row.note);
          return false;
        }).length;
      }
    );

    expect(
      await checkEarlyNationalOrgCap(db as never, {
        countryId: "US",
        partyId: "5",
        scope: "national-targeted",
        currentTurn: 55,
      })
    ).toBeUndefined();

    expect(db.collectionMocks.orgRegLedger.countDocuments).toHaveBeenCalledWith({
      countryId: "US",
      turn: 55,
      partyId: "5",
      metric: "org",
      source: "action",
      note: { $in: ["action:build-org:national", "action:build-org"] },
    });

    ledgerRows.push({
      countryId: "US",
      turn: 55,
      partyId: "5",
      metric: "org",
      source: "action",
      note: "action:build-org:national",
    });

    const refusal = await checkEarlyNationalOrgCap(db as never, {
      countryId: "US",
      partyId: "5",
      scope: "national-targeted",
      currentTurn: 55,
    });
    expect(refusal).toContain("Early-iteration fairness cap");
  });
});
