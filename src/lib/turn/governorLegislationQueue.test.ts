import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import { getSubNationalLegislatureKey } from "@/lib/constants/countries";
import { createAsyncIterableCursor, createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

const mockCanManageOffice = vi.fn();
const mockCancelQueue = vi.fn();

vi.mock("@/lib/governorOffice/access", () => ({
  canManageOffice: (...args: unknown[]) => mockCanManageOffice(...args),
}));
vi.mock("@/lib/governorOffice/legislation/cancelQueue", () => ({
  cancelQueue: (...args: unknown[]) => mockCancelQueue(...args),
}));

const QUEUER = new ObjectId(); // the chair/officer who queued (NOT the seat holder)
const NPP_ID = new ObjectId();

function pendingEntry() {
  return {
    _id: new ObjectId(),
    countryId: "US",
    stateId: "TX",
    governorCharacterId: QUEUER,
    governorName: "Jane Chair",
    targetNppId: NPP_ID,
    targetNppName: "Reform NPP",
    targetPartyId: "3",
    title: "A Bill",
    summary: "Summary",
    proposalActionCost: 1,
    proposalNpiCost: 5,
    queuedAtTurn: 200,
    status: "pending",
  };
}

describe("processGovernorLegislationQueue — NPP-office officer authority", () => {
  let db: MockDb;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
    // Pending queue entry due to fire.
    db.collection("governorLegislationQueue").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([pendingEntry()]),
    });
    // NPP still eligible (batched preload).
    db.collection("npps").find.mockReturnValue(
      createAsyncIterableCursor([
        {
          _id: NPP_ID,
          party: "3",
          retiredAt: null,
        },
      ])
    );
    // electedOfficials: the regional executive seat is held by an NPP (so a
    // by-characterId lookup of the QUEUER returns null), but the NPP holds a
    // sub-national seat.
    db.collection("electedOfficials").find.mockReturnValue(
      createAsyncIterableCursor([
        {
          nppId: NPP_ID,
          officeType: getSubNationalLegislatureKey("US"),
          state: "TX",
          seatsHeld: 1,
        },
      ])
    );
    // No active bill already in flight for this NPP.
    db.collection("stateBills").findOne.mockResolvedValue(null);
  });

  it("fires an officer-queued bill when the queuer can still manage the NPP-held office", async () => {
    mockCanManageOffice.mockResolvedValue(true);
    const { processGovernorLegislationQueue } = await import("./governorLegislationQueue");
    const result = await processGovernorLegislationQueue(db as unknown as Db, 201);

    expect(result.fired).toBe(1);
    expect(result.cancelled).toBe(0);
    expect(db.collection("stateBills").insertOne).toHaveBeenCalledTimes(1);
    expect(db.collection("stateBills").insertOne).toHaveBeenCalledWith(
      expect.objectContaining({ proposalPayerId: QUEUER })
    );
    expect(db.collection("npps").find).toHaveBeenCalledWith(
      { _id: { $in: [NPP_ID] } },
      { projection: { party: 1, retiredAt: 1 } }
    );
    expect(db.collection("electedOfficials").find).toHaveBeenCalledWith(
      expect.objectContaining({
        nppId: { $in: [NPP_ID] },
        state: { $in: ["TX"] },
      }),
      { projection: { _id: 0, nppId: 1, officeType: 1, state: 1, seatsHeld: 1 } }
    );
    expect(mockCancelQueue).not.toHaveBeenCalled();
    // Authorization was resolved via the shared office-access helper.
    expect(mockCanManageOffice).toHaveBeenCalledWith(expect.anything(), "US", "TX", QUEUER);
  });

  it("refunds a queued bill when a competing proposal takes its NPP sponsor", async () => {
    mockCanManageOffice.mockResolvedValue(true);
    const entry = pendingEntry();
    db.collection("governorLegislationQueue").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([entry]),
    });
    db.collection("stateBills").insertOne.mockRejectedValueOnce(
      Object.assign(
        new Error("E11000 duplicate key error index: stateBills_active_party_npp dup key: {}"),
        {
          code: 11000,
        }
      )
    );

    const { processGovernorLegislationQueue } = await import("./governorLegislationQueue");
    const result = await processGovernorLegislationQueue(db as unknown as Db, 201);

    expect(result).toEqual({ fired: 0, cancelled: 1 });
    expect(mockCancelQueue).toHaveBeenCalledWith(db, entry._id, "npp_already_has_active_bill");
    expect(db.collection("governorLegislationQueue").updateOne).not.toHaveBeenCalled();
  });

  it("propagates duplicate errors from unrelated indexes", async () => {
    mockCanManageOffice.mockResolvedValue(true);
    const error = Object.assign(new Error("E11000 duplicate key error index: _id_ dup key: {}"), {
      code: 11000,
    });
    db.collection("stateBills").insertOne.mockRejectedValueOnce(error);

    const { processGovernorLegislationQueue } = await import("./governorLegislationQueue");
    await expect(processGovernorLegislationQueue(db as unknown as Db, 201)).rejects.toBe(error);
    expect(mockCancelQueue).not.toHaveBeenCalled();
  });

  it("cancels (refunds) when the queuer can no longer manage the office", async () => {
    mockCanManageOffice.mockResolvedValue(false);
    const { processGovernorLegislationQueue } = await import("./governorLegislationQueue");
    const result = await processGovernorLegislationQueue(db as unknown as Db, 201);

    expect(result.fired).toBe(0);
    expect(result.cancelled).toBe(1);
    expect(db.collection("stateBills").insertOne).not.toHaveBeenCalled();
    expect(mockCancelQueue).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "governor_left_office"
    );
  });

  it("cancels (refunds) when queued provisions fail the strict fire-time schema (audit S6)", async () => {
    mockCanManageOffice.mockResolvedValue(true);
    db.collection("governorLegislationQueue").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          ...pendingEntry(),
          provisions: [{ type: "tariff", scopeType: "economy_wide", rate: 50 }],
        },
      ]),
    });
    const { processGovernorLegislationQueue } = await import("./governorLegislationQueue");
    const result = await processGovernorLegislationQueue(db as unknown as Db, 201);

    expect(result.fired).toBe(0);
    expect(result.cancelled).toBe(1);
    expect(db.collection("stateBills").insertOne).not.toHaveBeenCalled();
    expect(mockCancelQueue).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "invalid_provisions"
    );
  });

  it("cancels (refunds) a queued v2 law whose family an active bill already carries", async () => {
    mockCanManageOffice.mockResolvedValue(true);
    const lawEntry = {
      ...pendingEntry(),
      provisions: [
        {
          type: "reset_law",
          familyId: "L10",
          scope: "regional",
          regionId: "TX",
          choice: "center_left",
        },
      ],
    };
    db.collection("governorLegislationQueue").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([lawEntry]),
    });
    db.collection("stateBills").find.mockReturnValue(
      createAsyncIterableCursor([
        { countryId: "US", stateId: "TX", provisions: [{ type: "reset_law", familyId: "L10" }] },
      ])
    );
    const { processGovernorLegislationQueue } = await import("./governorLegislationQueue");
    const result = await processGovernorLegislationQueue(db as unknown as Db, 201);

    expect(result).toEqual({ fired: 0, cancelled: 1 });
    expect(db.collection("stateBills").insertOne).not.toHaveBeenCalled();
    expect(mockCancelQueue).toHaveBeenCalledWith(
      expect.anything(),
      lawEntry._id,
      "invalid_provisions"
    );
    expect(db.collection("stateBills").find).toHaveBeenCalledTimes(1);
  });

  it("fires a queued v2 law when no active bill carries its family", async () => {
    mockCanManageOffice.mockResolvedValue(true);
    db.collection("governorLegislationQueue").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          ...pendingEntry(),
          provisions: [
            {
              type: "reset_law",
              familyId: "L10",
              scope: "regional",
              regionId: "TX",
              choice: "center_left",
            },
          ],
        },
      ]),
    });
    db.collection("stateBills").find.mockReturnValue(
      createAsyncIterableCursor([
        { countryId: "US", stateId: "TX", provisions: [{ type: "reset_law", familyId: "L19" }] },
      ])
    );
    const { processGovernorLegislationQueue } = await import("./governorLegislationQueue");
    const result = await processGovernorLegislationQueue(db as unknown as Db, 201);

    expect(result).toEqual({ fired: 1, cancelled: 0 });
    expect(mockCancelQueue).not.toHaveBeenCalled();
  });

  it("still fires when queued provisions are valid sub-national provisions", async () => {
    mockCanManageOffice.mockResolvedValue(true);
    db.collection("governorLegislationQueue").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          ...pendingEntry(),
          provisions: [{ legislationTypeId: "min_wage", effectDirection: 1 }],
        },
      ]),
    });
    const { processGovernorLegislationQueue } = await import("./governorLegislationQueue");
    const result = await processGovernorLegislationQueue(db as unknown as Db, 201);

    expect(result.fired).toBe(1);
    expect(mockCancelQueue).not.toHaveBeenCalled();
  });

  it("freezes the current law on the fired bill's provisions", async () => {
    // Fire time is the queue's analogue of proposal. Without a snapshot here the
    // bill detail page re-reads the live law, so after enactment the current-law
    // box shows the bill's own outcome.
    mockCanManageOffice.mockResolvedValue(true);
    db.collection("governorLegislationQueue").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          ...pendingEntry(),
          provisions: [{ legislationTypeId: "min_wage", policyOptionId: "o2", effectDirection: 1 }],
        },
      ]),
    });
    db.collection("legislationTypes").find.mockReturnValue({
      toArray: async () => [
        {
          _id: "min_wage",
          name: "Minimum Wage",
          policyOptions: [
            { id: "o1", name: "Federal Floor", effectDirection: 1, explanation: "No top-up." },
            { id: "o2", name: "Living Wage", effectDirection: 1, explanation: "Indexed floor." },
          ],
        },
      ],
    });
    db.collection("statePolicies").find.mockReturnValue({
      toArray: async () => [
        { legislationTypeId: "min_wage", policyOptionId: "o1", policyOptionIndex: 0 },
      ],
    });
    db.collection("enactedLaws").find.mockReturnValue({
      sort: () => ({ toArray: async () => [] }),
    });

    const { processGovernorLegislationQueue } = await import("./governorLegislationQueue");
    const result = await processGovernorLegislationQueue(db as unknown as Db, 201);

    expect(result.fired).toBe(1);
    const inserted = db.collection("stateBills").insertOne.mock.calls[0]?.[0] as {
      provisions: Array<Record<string, unknown>>;
    };
    expect(inserted.provisions[0]).toMatchObject({
      currentPolicyOptionIdSnapshot: "o1",
      currentPolicyOptionNameSnapshot: "Federal Floor",
      currentPolicyOptionExplanationSnapshot: "No top-up.",
      policyOptionNameSnapshot: "Living Wage",
      policyOptionExplanationSnapshot: "Indexed floor.",
    });
  });

  it("does not mutate the queue document when snapshotting the fired bill", async () => {
    // The bill takes a copy: a queue entry that fails later must not carry
    // snapshot fields written for a bill that was never inserted.
    mockCanManageOffice.mockResolvedValue(true);
    const entry = {
      ...pendingEntry(),
      provisions: [{ legislationTypeId: "min_wage", policyOptionId: "o2", effectDirection: 1 }],
    };
    db.collection("governorLegislationQueue").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([entry]),
    });
    db.collection("legislationTypes").find.mockReturnValue({
      toArray: async () => [
        {
          _id: "min_wage",
          name: "Minimum Wage",
          policyOptions: [
            { id: "o1", name: "Federal Floor", effectDirection: 1 },
            { id: "o2", name: "Living Wage", effectDirection: 1 },
          ],
        },
      ],
    });
    db.collection("statePolicies").find.mockReturnValue({
      toArray: async () => [
        { legislationTypeId: "min_wage", policyOptionId: "o1", policyOptionIndex: 0 },
      ],
    });
    db.collection("enactedLaws").find.mockReturnValue({
      sort: () => ({ toArray: async () => [] }),
    });

    const { processGovernorLegislationQueue } = await import("./governorLegislationQueue");
    await processGovernorLegislationQueue(db as unknown as Db, 201);

    expect(entry.provisions[0]).not.toHaveProperty("currentPolicyOptionIdSnapshot");
  });
});
