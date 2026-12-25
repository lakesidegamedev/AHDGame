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
  findOneAndUpdateResult,
}: {
  billStances: Array<Record<string, unknown>>;
  candidateEndorsements: Array<Record<string, unknown>>;
  electionCandidates: Array<Record<string, unknown>>;
  findOneAndUpdateResult?: Record<string, unknown> | null;
}) {
  const findOneAndUpdate = vi.fn().mockImplementation(async (filter: { _id: ObjectId }) => {
    if (findOneAndUpdateResult !== undefined) return findOneAndUpdateResult;
    return candidateEndorsements.find((e) => e._id === filter._id) ?? null;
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
        return { find: unionEndorsementsFind, findOneAndUpdate };
      }
      if (name === "electionCandidates") {
        return { find: electionCandidatesFind };
      }
      throw new Error(`unexpected collection ${name}`);
    },
  } as unknown as Db;

  return { db, findOneAndUpdate, unionEndorsementsFind };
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

    const { db, findOneAndUpdate, unionEndorsementsFind } = makeMockDb({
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
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { _id: endorsementId, kind: "candidate", status: { $ne: "withdrawn" } },
      {
        $set: expect.objectContaining({
          status: "withdrawn",
          betrayedAtTurn: 150,
          betrayedBillId: billId.toString(),
          betrayedBillTitle: "Clean Factory Act",
        }),
      },
      { returnDocument: "after" }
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

  it("skips already-withdrawn endorsements returned null from atomic guard", async () => {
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
      findOneAndUpdateResult: null,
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
