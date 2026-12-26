import { ObjectId, type Db } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { processUnionEndorsementBetrayals } from "./endorsementBetrayal";

const applyBucketImpactsToVotersMock = vi.fn().mockResolvedValue(undefined);
const createSystemNewsPostMock = vi.fn().mockResolvedValue(undefined);

vi.mock("@/lib/legislation/enactTaxRate", () => ({
  applyBucketImpactsToVoters: (...args: unknown[]) => applyBucketImpactsToVotersMock(...args),
}));
vi.mock("@/lib/news", () => ({
  createSystemNewsPost: (...args: unknown[]) => createSystemNewsPostMock(...args),
}));
vi.mock("@/lib/db/sessionDb", () => ({
  afterCommit: vi.fn((_db: unknown, fn: () => unknown) => Promise.resolve(fn())),
}));

function makeMockDb({
  billStances,
  candidateEndorsements,
  electionCandidates,
  updateManyModifiedCount,
}: {
  billStances: Array<Record<string, unknown>>;
  candidateEndorsements: Array<Record<string, unknown>>;
  electionCandidates: Array<Record<string, unknown>>;
  updateManyModifiedCount?: number;
}) {
  const updateMany = vi.fn().mockImplementation(async (filter: { _id: { $in: ObjectId[] } }) => {
    const matchedIds = filter._id.$in.filter((id) =>
      candidateEndorsements.some((e) => e._id === id)
    );
    const modifiedCount =
      updateManyModifiedCount !== undefined ? updateManyModifiedCount : matchedIds.length;
    return { matchedCount: matchedIds.length, modifiedCount };
  });
  const unionEndorsementsFind = vi.fn().mockImplementation((filter: Record<string, unknown>) => ({
    toArray: async () => (filter.kind === "candidate" ? candidateEndorsements : billStances),
  }));
  const electionCandidatesFind = vi.fn().mockReturnValue({
    toArray: async () => electionCandidates,
  });

  const db = {
    collection: (name: string) => {
      if (name === "unionEndorsements") {
        return { find: unionEndorsementsFind, updateMany };
      }
      if (name === "electionCandidates") {
        return { find: electionCandidatesFind };
      }
      if (name === "unions") {
        return {
          bulkWrite: vi.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
        };
      }
      throw new Error(`unexpected collection ${name}`);
    },
  } as unknown as Db;

  return { db, updateMany, unionEndorsementsFind };
}

describe("processUnionEndorsementBetrayals", () => {
  beforeEach(() => {
    applyBucketImpactsToVotersMock.mockClear();
    createSystemNewsPostMock.mockClear();
  });

  it("withdraws endorsement, penalizes betraying character, and emits system news when voting opposite an endorsed bill", async () => {
    const unionId = new ObjectId();
    const billId = new ObjectId();
    const candidateDocId = new ObjectId();
    const characterId = new ObjectId();
    const endorsementId = new ObjectId();

    const { db, updateMany, unionEndorsementsFind } = makeMockDb({
      billStances: [{ unionId, billId, stance: "endorse" }],
      candidateEndorsements: [
        {
          _id: endorsementId,
          kind: "candidate",
          unionId,
          unionName: "United Workers",
          candidateId: candidateDocId,
          candidateName: "Jane Doe",
          membershipStrength: 80,
          status: "active",
        },
      ],
      electionCandidates: [{ _id: candidateDocId, characterId }],
    });

    const result = await processUnionEndorsementBetrayals(
      db,
      {
        _id: billId,
        title: "Clean Factory Act",
        votes: { [characterId.toString()]: "against" },
      },
      "US",
      150
    );

    expect(result).toEqual({ withdrawnCount: 1, penalizedLegislatorCount: 1 });
    // Matches bill stances written without an explicit `kind` field.
    expect(unionEndorsementsFind).toHaveBeenCalledWith(
      { billId, kind: { $ne: "candidate" } },
      expect.anything()
    );
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith(
      { _id: { $in: [endorsementId] }, kind: "candidate", status: { $ne: "withdrawn" } },
      {
        $set: expect.objectContaining({
          status: "withdrawn",
          betrayedAtTurn: 150,
          betrayedBillId: billId.toString(),
          betrayedBillTitle: "Clean Factory Act",
        }),
      }
    );
    expect(applyBucketImpactsToVotersMock).toHaveBeenCalledWith(
      db,
      [characterId.toString()],
      expect.objectContaining({
        "wealth:low": expect.any(Number),
        "education:no_college": expect.any(Number),
      })
    );
    expect(createSystemNewsPostMock).toHaveBeenCalledTimes(1);
    expect(createSystemNewsPostMock.mock.calls[0][0]).toContain("United Workers");
    expect(createSystemNewsPostMock.mock.calls[0][0]).toContain("Jane Doe");
    expect(createSystemNewsPostMock.mock.calls[0][0]).toContain("Clean Factory Act");
  });

  it("handles NPP legislators voted with npp_ prefix on opposed bills", async () => {
    const unionId = new ObjectId();
    const billId = new ObjectId();
    const candidateDocId = new ObjectId();
    const nppId = new ObjectId();
    const endorsementId = new ObjectId();

    const { db } = makeMockDb({
      billStances: [{ unionId, billId, stance: "oppose" }],
      candidateEndorsements: [
        {
          _id: endorsementId,
          kind: "candidate",
          unionId,
          unionName: "Dockworkers Union",
          candidateId: candidateDocId,
          candidateName: "Sen. Smith",
          membershipStrength: 50,
        },
      ],
      electionCandidates: [{ _id: candidateDocId, nppId }],
    });

    const result = await processUnionEndorsementBetrayals(
      db,
      {
        _id: billId,
        title: "Right to Work Act",
        votes: { [`npp_${nppId.toString()}`]: "for" },
      },
      "UK",
      200
    );

    expect(result).toEqual({ withdrawnCount: 1, penalizedLegislatorCount: 1 });
    expect(applyBucketImpactsToVotersMock).toHaveBeenCalledWith(
      db,
      [nppId.toString()],
      expect.objectContaining({
        "income:low": expect.any(Number),
        "education:no_qualifications": expect.any(Number),
      })
    );
  });

  it("batches multiple betrayed endorsements into a single updateMany call", async () => {
    const unionId = new ObjectId();
    const billId = new ObjectId();
    const candidateDocIdA = new ObjectId();
    const candidateDocIdB = new ObjectId();
    const characterIdA = new ObjectId();
    const characterIdB = new ObjectId();
    const endorsementIdA = new ObjectId();
    const endorsementIdB = new ObjectId();

    const { db, updateMany } = makeMockDb({
      billStances: [{ unionId, billId, stance: "endorse" }],
      candidateEndorsements: [
        {
          _id: endorsementIdA,
          kind: "candidate",
          unionId,
          unionName: "United Workers",
          candidateId: candidateDocIdA,
          candidateName: "Jane Doe",
          membershipStrength: 80,
          status: "active",
        },
        {
          _id: endorsementIdB,
          kind: "candidate",
          unionId,
          unionName: "United Workers",
          candidateId: candidateDocIdB,
          candidateName: "John Roe",
          membershipStrength: 60,
          status: "active",
        },
      ],
      electionCandidates: [
        { _id: candidateDocIdA, characterId: characterIdA },
        { _id: candidateDocIdB, characterId: characterIdB },
      ],
    });

    const result = await processUnionEndorsementBetrayals(
      db,
      {
        _id: billId,
        title: "Clean Factory Act",
        votes: {
          [characterIdA.toString()]: "against",
          [characterIdB.toString()]: "against",
        },
      },
      "US",
      155
    );

    expect(result).toEqual({ withdrawnCount: 2, penalizedLegislatorCount: 2 });
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith(
      {
        _id: { $in: [endorsementIdA, endorsementIdB] },
        kind: "candidate",
        status: { $ne: "withdrawn" },
      },
      expect.objectContaining({
        $set: expect.objectContaining({
          status: "withdrawn",
          betrayedAtTurn: 155,
          betrayedBillId: billId.toString(),
          betrayedBillTitle: "Clean Factory Act",
        }),
      })
    );
    expect(applyBucketImpactsToVotersMock).toHaveBeenCalledTimes(2);
    expect(createSystemNewsPostMock).toHaveBeenCalledTimes(2);
  });

  it("skips penalties and news when batched updateMany modifies zero documents", async () => {
    const unionId = new ObjectId();
    const billId = new ObjectId();
    const candidateDocId = new ObjectId();
    const characterId = new ObjectId();

    const { db } = makeMockDb({
      billStances: [{ unionId, billId, stance: "endorse" }],
      candidateEndorsements: [
        {
          _id: new ObjectId(),
          kind: "candidate",
          unionId,
          unionName: "United Workers",
          candidateId: candidateDocId,
          candidateName: "Jane Doe",
          membershipStrength: 80,
        },
      ],
      electionCandidates: [{ _id: candidateDocId, characterId }],
      updateManyModifiedCount: 0,
    });

    const result = await processUnionEndorsementBetrayals(
      db,
      { _id: billId, title: "Safety Act", votes: { [characterId.toString()]: "against" } },
      "US",
      150
    );

    expect(result).toEqual({ withdrawnCount: 0, penalizedLegislatorCount: 0 });
    expect(applyBucketImpactsToVotersMock).not.toHaveBeenCalled();
    expect(createSystemNewsPostMock).not.toHaveBeenCalled();
  });

  it("is non-throwing when database queries fail", async () => {
    const db = {
      collection: () => ({
        find: () => ({
          toArray: async () => {
            throw new Error("db down");
          },
        }),
      }),
    } as unknown as Db;

    await expect(
      processUnionEndorsementBetrayals(
        db,
        { _id: new ObjectId(), title: "Any Bill", votes: {} },
        "US",
        10
      )
    ).resolves.toEqual({ withdrawnCount: 0, penalizedLegislatorCount: 0 });
  });
});
