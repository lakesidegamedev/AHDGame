vi.mock("@/lib/db/sessionDb", async () =>
  (await import("@/lib/test-utils/atomicDomainMock")).atomicDomainMock()
);
/**
 * Unit tests for primaryResolution: resolvePrimariesIfNeeded, recordPrimarySnapshots,
 * and accumulateGeneralElectionVotes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { Db } from "mongodb";
import type { Election } from "@/lib/db/types";
import { ObjectId } from "mongodb";
import {
  resolvePrimariesIfNeeded,
  recordPrimarySnapshots,
  accumulateGeneralElectionVotes,
} from "./primaryResolution";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/countries/us/usPresidentialNomination", () => ({
  finalizeUsPresidentialNominees: vi.fn().mockResolvedValue([]),
  findUsPresidentialPairIds: vi.fn(async (_db: Db, elections: Election[]) =>
    elections.filter((election) => election.usDualNominationPending).map((election) => election._id)
  ),
}));
vi.mock("@/lib/notifications", () => ({
  createNotifications: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/achievements", () => ({
  awardAchievement: vi.fn(),
  resolveUserIdFromCharacter: vi.fn().mockResolvedValue(new ObjectId()),
}));
vi.mock("@/lib/elections/engine/candidateEnrichment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/elections/engine/candidateEnrichment")>()),
  fetchEnrichedCandidates: vi.fn(),
}));
vi.mock("@/lib/elections/engine/tallyInitialization", () => ({ initElectionVoteTally: vi.fn() }));
vi.mock("@/lib/elections/engine/tallyManagement", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/elections/engine/tallyManagement")>()),
  accumulateVoteTurn: vi.fn(),
}));
vi.mock("@/lib/elections/presidential/presidentialElectionEngine", () => ({
  initPresidentVoteTally: vi.fn(),
  accumulatePresidentVoteTurn: vi.fn(),
}));
vi.mock("@/lib/primaryScore", () => {
  const calcPrimaryScore = vi.fn();
  const calcPresidentPrimaryScore = vi.fn();
  return {
    PRIMARY_SHARE_SOFTMAX_TEMPERATURE: 15,
    calcPrimaryScore,
    calcPresidentPrimaryScore,
    scorePrimaryCandidate: vi.fn(
      (input: { isPresidential: boolean; isNPP: boolean; hasPlayerInParty: boolean }) => {
        const score = input.isPresidential ? calcPresidentPrimaryScore() : calcPrimaryScore();
        return input.isNPP && input.hasPlayerInParty ? score * 0.75 : score;
      }
    ),
    // Deterministic even split keeps snapshot-shape assertions stable regardless
    // of the (mocked) raw scores; the softmax curve itself is unit-tested directly.
    primarySharePctSoftmax: (scores: number[]) =>
      scores.map(() => (scores.length ? Math.round(10000 / scores.length) / 100 : 0)),
    // Chair-map helpers used by the presidential primary path (#3004/#3019). The
    // chair boost is inert, so effective party influence is a passthrough.
    buildPartyChairMaps: () => ({
      nationalChairIds: new Set<string>(),
      stateChairStatesByCharacterId: new Map<string, string[]>(),
    }),
    resolvePartyChairPrimaryRole: () => null,
    effectivePartyInfluenceForPresidentialPrimary: (v: number) => Math.max(0, v),
  };
});
vi.mock("@/lib/demographics/granularElectorate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/demographics/granularElectorate")>();
  return {
    ...actual,
    buildGranularElectorateSubstrate: vi.fn(actual.buildGranularElectorateSubstrate),
  };
});
vi.mock("@/lib/utils/getStateApprovalForElection", () => ({
  getAllStateApprovalsForElection: vi.fn().mockResolvedValue(new Map()),
}));
vi.mock("@/lib/utils/electionLabels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/utils/electionLabels")>()),
  formatElectionTypeLabel: vi.fn().mockReturnValue("Senate"),
}));

const NOW = new Date("2025-06-15T12:00:00Z");

function makeCursor(docs: unknown[]) {
  return {
    toArray: vi.fn().mockResolvedValue(docs),
    sort: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    skip: vi.fn().mockReturnThis(),
    project: vi.fn().mockReturnThis(),
  };
}

describe("resolvePrimariesIfNeeded", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it("does nothing when no elections have passed primaryEndTime", async () => {
    // Pre-init collections we want to assert on
    db.collection("electionCandidates");
    await resolvePrimariesIfNeeded(NOW, 100);

    expect(db.collectionMocks["electionCandidates"]!.updateMany).not.toHaveBeenCalled();
  });

  it.each([1, 3])(
    "hands the ruleset %s presidential winner to the withdrawal transaction",
    async (rulesetVersion) => {
      const electionId = new ObjectId();
      const election = {
        _id: electionId,
        electionType: "president",
        countryId: "US",
        state: "US",
        status: "active",
        rulesetVersion,
        primaryEndTurn: 99,
        endTurn: 110,
        usDualNominationPending: true,
      };
      const candidates = [0, 1, 2].map((i) => ({
        _id: new ObjectId(),
        electionId,
        party: "1",
        characterName: `Candidate ${i}`,
        characterId: new ObjectId(),
        status: "active",
        isNPP: false,
        candidacyException: "us_presidential_primary",
      }));
      db.collection("elections");
      db.collectionMocks.elections.find.mockReturnValue(makeCursor([election]));
      db.collection("politicalParties");
      db.collectionMocks.politicalParties.find.mockReturnValue(
        makeCursor([{ countryId: "US", sequentialId: 1, economicPosition: 0 }])
      );
      db.collection("electionCandidates");
      db.collectionMocks.electionCandidates.find.mockImplementation(
        (query?: { _id?: { $in?: ObjectId[] } }) => {
          const selected = query?._id?.$in;
          return makeCursor(
            selected
              ? candidates.filter((candidate) => selected.some((id) => id.equals(candidate._id)))
              : candidates
          );
        }
      );
      db.collection("characters");
      db.collectionMocks.characters.find.mockReturnValue(
        makeCursor(
          candidates.map((candidate) => ({ _id: candidate.characterId, userId: new ObjectId() }))
        )
      );
      db.collection("electionVoteTallies");
      db.collectionMocks.electionVoteTallies.find.mockReturnValue(
        makeCursor([
          {
            electionId,
            primaryDelegates: {
              "1": Object.fromEntries(
                candidates.map((candidate, i) => [candidate._id.toString(), 900 - i * 50])
              ),
            },
            primaryStaggerWavesRun: 100,
          },
        ])
      );
      const { fetchEnrichedCandidates } =
        await import("@/lib/elections/engine/candidateEnrichment");
      vi.mocked(fetchEnrichedCandidates).mockResolvedValue(
        candidates.map((candidate, i) => ({
          candidateId: candidate._id.toString(),
          charEP: i ? -5 : 5,
          charSP: i ? -5 : 5,
          party: "1",
          favorability: 50,
          politicalInfluence: 50,
        })) as never
      );
      await resolvePrimariesIfNeeded(NOW, 100);
      const { finalizeUsPresidentialNominees } =
        await import("@/lib/countries/us/usPresidentialNomination");
      expect(finalizeUsPresidentialNominees).toHaveBeenCalledOnce();
      expect(db.collectionMocks.elections.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ usDualNominationPending: true }),
        { $unset: { usDualNominationPending: "" } }
      );
      expect(db.collectionMocks.elections.updateMany).toHaveBeenCalledWith(
        { _id: { $in: [electionId] } },
        { $set: { manifestosFinalizedAt: NOW } }
      );
      const [, , nomineeIds, winnerIds, , resolutions] = vi.mocked(finalizeUsPresidentialNominees)
        .mock.calls[0];
      expect(nomineeIds.map((id) => id.toString())).toEqual(winnerIds);
      if (rulesetVersion === 3) expect(resolutions["1"]?.winnerCandidateId).toBe(winnerIds[0]);
      Object.assign(election, {
        usPrimaryNomination: { boundary: "turn:99", winnerIds, resolutionByParty: resolutions },
      });
      const alternate = candidates.find((candidate) => candidate._id.toString() !== winnerIds[0])!;
      db.collectionMocks.electionVoteTallies.find.mockReturnValue(
        makeCursor([
          {
            electionId,
            primaryDelegates: { "1": { [alternate._id.toString()]: 5000 } },
            primaryStaggerWavesRun: 100,
          },
        ])
      );
      await resolvePrimariesIfNeeded(NOW, 100);
      const retried = vi.mocked(finalizeUsPresidentialNominees).mock.calls[1];
      expect(retried[3]).toEqual(winnerIds);
      expect(retried[5]).toEqual(resolutions);
      candidates.splice(
        candidates.findIndex((candidate) => candidate._id.toString() === winnerIds[0]),
        1
      );
      await resolvePrimariesIfNeeded(NOW, 100);
      const { initPresidentVoteTally } =
        await import("@/lib/elections/presidential/presidentialElectionEngine");
      const results = vi.mocked(initPresidentVoteTally).mock.calls.at(-1)?.[2];
      expect(results?.byParty["1"].every((candidate) => !candidate.won)).toBe(true);
    }
  );

  it("finalizes a legacy uncontested presidential nominee without resetting general votes", async () => {
    const electionId = new ObjectId(),
      candidateId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "president",
      countryId: "US",
      state: "US",
      status: "active",
      primaryEndTurn: 99,
      endTurn: 110,
      usDualNominationPending: true,
    };
    const candidate = {
      _id: candidateId,
      electionId,
      party: "1",
      characterId: new ObjectId(),
      characterName: "Candidate",
      status: "active",
      isNPP: false,
      candidacyException: "us_presidential_primary",
    };
    db.collection("elections");
    db.collectionMocks.elections.find.mockReturnValue(makeCursor([election]));
    db.collection("politicalParties");
    db.collectionMocks.politicalParties.find.mockReturnValue(makeCursor([]));
    db.collection("electionCandidates");
    db.collectionMocks.electionCandidates.find.mockReturnValue(makeCursor([candidate]));
    db.collection("electionVoteTallies");
    db.collectionMocks.electionVoteTallies.find.mockReturnValue(
      makeCursor([{ electionId, totalVotes: { [candidateId.toString()]: 100 } }])
    );
    await resolvePrimariesIfNeeded(NOW, 100);
    const { finalizeUsPresidentialNominees } =
      await import("@/lib/countries/us/usPresidentialNomination");
    expect(finalizeUsPresidentialNominees).toHaveBeenCalledWith(
      db,
      electionId,
      [candidateId],
      [candidateId.toString()],
      "turn:99",
      {},
      NOW,
      100
    );
    const { initPresidentVoteTally } =
      await import("@/lib/elections/presidential/presidentialElectionEngine");
    expect(initPresidentVoteTally).not.toHaveBeenCalled();
  });

  it("clears a pending marker after a previously finalized legacy nomination", async () => {
    const electionId = new ObjectId(),
      candidateId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "president",
      countryId: "US",
      state: "US",
      status: "active",
      primaryEndTurn: 99,
      endTurn: 110,
      usDualNominationPending: true,
      usPrimaryNomination: {
        boundary: "turn:99",
        winnerIds: [candidateId.toString()],
        resolutionByParty: {},
      },
    };
    const candidate = {
      _id: candidateId,
      electionId,
      party: "1",
      characterId: new ObjectId(),
      characterName: "Candidate",
      status: "active",
      isNPP: false,
      presidentialNomineeAt: NOW,
    };
    db.collection("elections");
    db.collectionMocks.elections.find.mockReturnValue(makeCursor([election]));
    db.collection("politicalParties");
    db.collectionMocks.politicalParties.find.mockReturnValue(makeCursor([]));
    db.collection("electionCandidates");
    db.collectionMocks.electionCandidates.find.mockReturnValue(makeCursor([candidate]));
    db.collection("electionVoteTallies");
    db.collectionMocks.electionVoteTallies.find.mockReturnValue(
      makeCursor([{ electionId, totalVotes: { [candidateId.toString()]: 100 } }])
    );
    await resolvePrimariesIfNeeded(NOW, 100);
    expect(db.collectionMocks.elections.updateMany).toHaveBeenCalledWith(
      {
        $or: [{ _id: electionId, primaryEndTurn: 99, primaryEndTime: null }],
        usDualNominationPending: true,
      },
      { $unset: { usDualNominationPending: "" } }
    );
  });

  it("finalizes an empty ballot when every pinned nominee withdrew", async () => {
    const electionId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "president",
      countryId: "US",
      state: "US",
      status: "active",
      primaryEndTurn: 99,
      endTurn: 110,
      usPrimaryNomination: {
        boundary: "turn:99",
        winnerIds: [new ObjectId().toString()],
        resolutionByParty: {},
      },
    };
    db.collection("elections");
    db.collectionMocks.elections.find.mockReturnValue(makeCursor([election]));
    db.collection("politicalParties");
    db.collectionMocks.politicalParties.find.mockReturnValue(makeCursor([]));
    db.collection("electionCandidates");
    db.collectionMocks.electionCandidates.find.mockReturnValue(makeCursor([]));
    db.collection("electionVoteTallies");
    db.collectionMocks.electionVoteTallies.find.mockReturnValue(makeCursor([]));
    await resolvePrimariesIfNeeded(NOW, 100);
    const { initPresidentVoteTally } =
      await import("@/lib/elections/presidential/presidentialElectionEngine");
    expect(initPresidentVoteTally).toHaveBeenCalledWith(electionId, [], {
      byParty: {},
      recordedAt: NOW,
    });
  });

  it.each(["regional", "Russian presidency", "Duma list", "Council subject", "Bulgarian founding"])(
    "records uncontested %s primary results without US delegates",
    async (kind) => {
      const electionId = new ObjectId();
      const election = {
        _id: electionId,
        electionType:
          kind === "Bulgarian founding"
            ? "nationalAssembly"
            : kind === "regional"
              ? "senate"
              : kind === "Duma list"
                ? "dumaDeputy"
                : kind === "Council subject"
                  ? "federationCouncilMember"
                  : "president",
        status: "active",
        countryId: kind === "Bulgarian founding" ? "BG" : kind === "regional" ? "US" : "RU",
        state:
          kind === "Bulgarian founding"
            ? "BG_SOF"
            : kind === "regional"
              ? "CA"
              : kind === "Council subject"
                ? "CEN"
                : "RU",
        ...(kind === "Bulgarian founding"
          ? {
              bulgarianFoundingRound: {
                ruleVersion: "parallel-1990-v1",
                receiptId: "BG:founding1990:0",
                round: 1,
                registeredVoters: 1000,
                rootElectionId: electionId.toHexString(),
              },
            }
          : {}),
        ...(kind === "Duma list"
          ? {
              seatId: "RU-duma-national-list",
              totalSeats: 225,
              russianDumaRound: {
                cohortId: new ObjectId(),
                mandateSinceTurn: 72,
                tier: "list",
                registeredVoters: 1000,
              },
            }
          : {}),
        ...(kind === "Council subject"
          ? {
              seatId: "RU-council-77",
              totalSeats: 2,
              russianCouncilRound: {
                cohortId: new ObjectId(),
                mandateSinceTurn: 72,
                registeredVoters: 1000,
                districtNumber: 77,
              },
            }
          : {}),
        primaryEndTime: new Date(NOW.getTime() - 1000),
        endTime: new Date(NOW.getTime() + 100000),
      };

      const candidate1 = {
        _id: new ObjectId(),
        electionId,
        party: "DEM",
        characterName: "Alice",
        characterId: new ObjectId(),
        isNPP: false,
        status: "active",
      };
      const secondOwner = new ObjectId();
      const candidate2 = {
        _id: new ObjectId(),
        electionId,
        party:
          kind === "Duma list" || kind === "Council subject" || kind === "Bulgarian founding"
            ? "DEM"
            : "GOP",
        characterName: "Bob",
        characterId: secondOwner,
        isNPP: kind === "Duma list",
        ...(kind === "Duma list"
          ? {
              nppId: secondOwner,
              russianDumaNomination: {
                registrationOrder: 10,
                nominationOrder: Number.MAX_SAFE_INTEGER,
                capacity: 225,
              },
            }
          : {}),
        status: "active",
      };

      // elections.find returns our election
      db.collectionMocks["elections"] = db.collection("elections");
      db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));

      // parties
      db.collectionMocks["politicalParties"] = db.collection("politicalParties");
      db.collectionMocks["politicalParties"].find.mockReturnValue(makeCursor([]));

      // candidates — one per party
      db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
      db.collectionMocks["electionCandidates"].find.mockReturnValue(
        makeCursor([candidate1, candidate2])
      );

      const { fetchEnrichedCandidates } =
        await import("@/lib/elections/engine/candidateEnrichment");
      vi.mocked(fetchEnrichedCandidates).mockResolvedValue(
        [candidate1, candidate2].map((c) => ({
          candidateId: c._id.toString(),
          charEP: 0,
          charSP: 0,
          favorability: 50,
          politicalInfluence: 100,
        })) as never
      );
      const { calcPrimaryScore } = await import("@/lib/primaryScore");
      vi.mocked(calcPrimaryScore).mockReturnValue(50);

      db.collectionMocks["characters"] = db.collection("characters");
      db.collectionMocks["characters"].find.mockReturnValue(
        makeCursor(
          [candidate1, candidate2].map((c) => ({ _id: c.characterId, userId: new ObjectId() }))
        )
      );
      db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
      db.collectionMocks["electionVoteTallies"].find.mockReturnValue(makeCursor([]));

      await resolvePrimariesIfNeeded(NOW, 100);

      // No withdrawals — each party already at/under the advance cap
      expect(db.collectionMocks["electionCandidates"].updateMany).not.toHaveBeenCalled();
      // But still stamp primaryResults so districted house (and similar) can split
      // seats by primary share rather than falling back to general-vote share.
      const { initElectionVoteTally } = await import("@/lib/elections/engine/tallyInitialization");
      expect(initElectionVoteTally).toHaveBeenCalled();
      const { initPresidentVoteTally } =
        await import("@/lib/elections/presidential/presidentialElectionEngine");
      expect(initPresidentVoteTally).not.toHaveBeenCalled();
      const primaryResults = vi.mocked(initElectionVoteTally).mock.calls[0][3];
      expect(primaryResults?.byParty?.DEM?.[0]?.won).toBe(true);
      if (kind === "Duma list" || kind === "Council subject" || kind === "Bulgarian founding") {
        expect(primaryResults?.byParty?.DEM).toHaveLength(2);
        expect(primaryResults?.byParty?.DEM?.every((row) => row.won)).toBe(true);
      } else expect(primaryResults?.byParty?.GOP?.[0]?.won).toBe(true);
    }
  );

  it("eliminates lowest-scoring candidates in a contested primary", async () => {
    const electionId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "senate",
      status: "active",
      countryId: "US",
      state: "CA",
      primaryEndTime: new Date(NOW.getTime() - 1000),
      endTime: new Date(NOW.getTime() + 100000),
    };

    const winnerId = new ObjectId();
    const loserId = new ObjectId();
    const candidates = [
      {
        _id: winnerId,
        electionId,
        party: "DEM",
        characterName: "Winner",
        characterId: new ObjectId(),
        isNPP: false,
        status: "active",
      },
      {
        _id: loserId,
        electionId,
        party: "DEM",
        characterName: "Loser",
        characterId: new ObjectId(),
        isNPP: false,
        status: "active",
      },
    ];

    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["politicalParties"] = db.collection("politicalParties");
    db.collectionMocks["politicalParties"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");

    // First call: all active candidates for election; second call: post-primary active candidates.
    // An `_id.$in` lookup (the loser-cleanup fetch) is answered by matching the
    // requested ids so the archive step sees the real loser doc.
    let candidateFindCall = 0;
    db.collectionMocks["electionCandidates"].find.mockImplementation((query?: unknown) => {
      const idFilter = (query as { _id?: { $in?: ObjectId[] } })?._id?.$in;
      if (idFilter) {
        const ids = idFilter.map((id) => id.toString());
        return makeCursor(candidates.filter((c) => ids.includes(c._id.toString())));
      }
      candidateFindCall++;
      if (candidateFindCall === 1) return makeCursor(candidates);
      // After elimination, only winner remains
      return makeCursor([candidates[0]]);
    });

    // fetchEnrichedCandidates returns enriched data
    const { fetchEnrichedCandidates } = await import("@/lib/elections/engine/candidateEnrichment");
    vi.mocked(fetchEnrichedCandidates).mockResolvedValue(
      candidates.map((c) => ({
        candidateId: c._id.toString(),
        charEP: 0,
        charSP: 0,
        favorability: 50,
        politicalInfluence: 100,
      })) as never
    );

    // calcPrimaryScore returns different scores so winner > loser
    const { calcPrimaryScore } = await import("@/lib/primaryScore");
    vi.mocked(calcPrimaryScore)
      .mockReturnValueOnce(80) // Winner
      .mockReturnValueOnce(40); // Loser

    // Characters for notifications
    db.collectionMocks["characters"] = db.collection("characters");
    db.collectionMocks["characters"].find.mockReturnValue(
      makeCursor(
        candidates.map((c) => ({
          _id: c.characterId,
          userId: new ObjectId(),
        }))
      )
    );

    // No existing tally
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    db.collectionMocks["electionVoteTallies"].findOne.mockResolvedValue(null);

    await resolvePrimariesIfNeeded(NOW, 100);

    // Should withdraw the loser
    expect(db.collectionMocks["electionCandidates"].updateMany).toHaveBeenCalled();
    const withdrawCall = db.collectionMocks["electionCandidates"].updateMany.mock.calls[0];
    const withdrawnIds = withdrawCall[0]._id.$in.map((id: ObjectId) => id.toString());
    expect(withdrawnIds).toContain(loserId.toString());
    expect(withdrawnIds).not.toContain(winnerId.toString());

    // Loser's campaign should be ARCHIVED (soft), never hard-deleted — so a
    // re-entry or a backup gap can't strand the candidate without a campaign.
    expect(db.collectionMocks["campaigns"]?.deleteMany).not.toHaveBeenCalled();
    const archiveCall = db.collectionMocks["campaigns"]!.updateMany.mock.calls.find(
      (c: unknown[]) => (c[1] as { $set?: { status?: string } })?.$set?.status === "archived"
    );
    expect(archiveCall).toBeDefined();
    const archivedCandidateIds = (
      archiveCall![0] as { candidateId: { $in: ObjectId[] } }
    ).candidateId.$in.map((id) => id.toString());
    expect(archivedCandidateIds).toContain(candidates[1].characterId.toString());

    // Should initialize vote tally for general election
    const { initElectionVoteTally } = await import("@/lib/elections/engine/tallyInitialization");
    expect(initElectionVoteTally).toHaveBeenCalled();

    // Ticket #826 item 11: eliminating a primary loser must void any debate
    // session still pending for this election, rather than leaving it live
    // for up to its own 12h real-time deadline.
    const debateVoidCall = db.collectionMocks["debateSessions"]?.updateMany.mock.calls.find(
      (c: unknown[]) => (c[1] as { $set?: { status?: string } })?.$set?.status === "expired"
    );
    expect(debateVoidCall).toBeDefined();
    expect(debateVoidCall![0]).toMatchObject({ electionId, status: "awaitingStrategies" });
    expect((debateVoidCall![1] as { $set: { resolveReason?: string } }).$set.resolveReason).toBe(
      "election_ended"
    );
  });

  it("picks the nominee from accrued primary ballots, not the ideology score", async () => {
    const electionId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "senate",
      status: "active",
      countryId: "US",
      state: "CA",
      primaryEndTime: new Date(NOW.getTime() - 1000),
      endTime: new Date(NOW.getTime() + 100000),
    };

    // Listed first, so a score tie (or the legacy score path at all) would
    // advance them. Their opponent leads the accrued ballot count.
    const scoreFavouriteId = new ObjectId();
    const ballotLeaderId = new ObjectId();
    const candidates = [
      {
        _id: scoreFavouriteId,
        electionId,
        party: "DEM",
        characterName: "Score Favourite",
        characterId: new ObjectId(),
        isNPP: false,
        status: "active",
      },
      {
        _id: ballotLeaderId,
        electionId,
        party: "DEM",
        characterName: "Ballot Leader",
        characterId: new ObjectId(),
        isNPP: false,
        status: "active",
      },
    ];

    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["politicalParties"] = db.collection("politicalParties");
    db.collectionMocks["politicalParties"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    let candidateFindCall = 0;
    db.collectionMocks["electionCandidates"].find.mockImplementation((query?: unknown) => {
      const idFilter = (query as { _id?: { $in?: ObjectId[] } })?._id?.$in;
      if (idFilter) {
        const ids = idFilter.map((id) => id.toString());
        return makeCursor(candidates.filter((c) => ids.includes(c._id.toString())));
      }
      candidateFindCall++;
      if (candidateFindCall === 1) return makeCursor(candidates);
      return makeCursor([candidates[1]]);
    });

    const { fetchEnrichedCandidates } = await import("@/lib/elections/engine/candidateEnrichment");
    vi.mocked(fetchEnrichedCandidates).mockResolvedValue(
      candidates.map((c) => ({
        candidateId: c._id.toString(),
        charEP: 0,
        charSP: 0,
        favorability: 50,
        politicalInfluence: 100,
      })) as never
    );

    // If the score path ran anyway, the score favourite would win outright.
    const { calcPrimaryScore } = await import("@/lib/primaryScore");
    vi.mocked(calcPrimaryScore).mockImplementation(() => 999);

    db.collectionMocks["characters"] = db.collection("characters");
    db.collectionMocks["characters"].find.mockReturnValue(
      makeCursor(candidates.map((c) => ({ _id: c.characterId, userId: new ObjectId() })))
    );

    // The tally carries cumulative primary ballots accrued during the window,
    // with the ballot leader ahead.
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    db.collectionMocks["electionVoteTallies"].find.mockReturnValue(
      makeCursor([
        {
          electionId,
          primaryVotes: {
            [scoreFavouriteId.toString()]: 41_000,
            [ballotLeaderId.toString()]: 59_000,
          },
        },
      ])
    );
    db.collectionMocks["electionVoteTallies"].findOne.mockResolvedValue(null);

    await resolvePrimariesIfNeeded(NOW, 100);

    // The score favourite is the one eliminated.
    const withdrawCall = db.collectionMocks["electionCandidates"].updateMany.mock.calls[0];
    const withdrawnIds = withdrawCall[0]._id.$in.map((id: ObjectId) => id.toString());
    expect(withdrawnIds).toContain(scoreFavouriteId.toString());
    expect(withdrawnIds).not.toContain(ballotLeaderId.toString());

    // primaryResults record the ballot counts with PROPORTIONAL shares — the
    // score softmax would collapse counts in the tens of thousands to 100/0.
    const { initElectionVoteTally } = await import("@/lib/elections/engine/tallyInitialization");
    const initCall = vi.mocked(initElectionVoteTally).mock.calls.at(-1);
    expect(initCall).toBeDefined();
    const primaryResults = initCall![3] as {
      byParty: Record<
        string,
        Array<{ candidateId: string; sharePct: number; won: boolean; primaryScore: number }>
      >;
    };
    const dem = primaryResults.byParty["DEM"];
    expect(dem[0]).toMatchObject({
      candidateId: ballotLeaderId.toString(),
      won: true,
      primaryScore: 59_000,
      sharePct: 59,
    });
    expect(dem[1]).toMatchObject({
      candidateId: scoreFavouriteId.toString(),
      won: false,
      sharePct: 41,
    });
  });

  it("applies 0.75x NPP penalty when player is in same party", async () => {
    const electionId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "senate",
      status: "active",
      countryId: "US",
      state: "CA",
      primaryEndTime: new Date(NOW.getTime() - 1000),
      endTime: new Date(NOW.getTime() + 100000),
    };

    const playerCandidate = {
      _id: new ObjectId(),
      electionId,
      party: "DEM",
      characterName: "Player",
      characterId: new ObjectId(),
      isNPP: false,
      status: "active",
    };
    const nppCandidate = {
      _id: new ObjectId(),
      electionId,
      party: "DEM",
      characterName: "NPC",
      characterId: new ObjectId(),
      nppId: new ObjectId(),
      isNPP: true,
      status: "active",
    };

    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["politicalParties"] = db.collection("politicalParties");
    db.collectionMocks["politicalParties"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    let candidateFindCall = 0;
    db.collectionMocks["electionCandidates"].find.mockImplementation(() => {
      candidateFindCall++;
      if (candidateFindCall === 1) return makeCursor([playerCandidate, nppCandidate]);
      return makeCursor([playerCandidate]);
    });

    const { fetchEnrichedCandidates } = await import("@/lib/elections/engine/candidateEnrichment");
    vi.mocked(fetchEnrichedCandidates).mockResolvedValue(
      [playerCandidate, nppCandidate].map((c) => ({
        candidateId: c._id.toString(),
        charEP: 0,
        charSP: 0,
        favorability: 50,
        politicalInfluence: 100,
      })) as never
    );

    // Both get same base score of 60 — but NPP gets 0.75x = 45
    const { calcPrimaryScore } = await import("@/lib/primaryScore");
    vi.mocked(calcPrimaryScore).mockReturnValue(60);

    db.collectionMocks["characters"] = db.collection("characters");
    db.collectionMocks["characters"].find.mockReturnValue(
      makeCursor([{ _id: playerCandidate.characterId, userId: new ObjectId() }])
    );
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    db.collectionMocks["electionVoteTallies"].findOne.mockResolvedValue(null);

    await resolvePrimariesIfNeeded(NOW, 100);

    // NPP should be eliminated (60*0.75=45 < 60)
    expect(db.collectionMocks["electionCandidates"].updateMany).toHaveBeenCalled();
    const withdrawCall = db.collectionMocks["electionCandidates"].updateMany.mock.calls[0];
    const withdrawnIds = withdrawCall[0]._id.$in.map((id: ObjectId) => id.toString());
    expect(withdrawnIds).toContain(nppCandidate._id.toString());
    expect(withdrawnIds).not.toContain(playerCandidate._id.toString());
  });

  // Regression: for countries where the primary-winners cap > 1 (parliamentary
  // → 3, onePartyState → 7), after the primary resolves each party still has
  // up to maxAdvancing active candidates AND the tally already carries
  // primaryResults. The gate must skip these on subsequent turns, otherwise the
  // general-phase vote tally is wiped via initElectionVoteTally every turn.
  it("does not reinitialize tally when UK parties already have only maxAdvancing candidates", async () => {
    const electionId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "commons",
      status: "active",
      countryId: "UK",
      state: "SWE",
      primaryEndTime: new Date(NOW.getTime() - 3600_000),
      endTime: new Date(NOW.getTime() + 3600_000),
    };

    // Post-primary state: a single party with 3 active candidates (UK advances 3).
    const candidates = [1, 2, 3].map((i) => ({
      _id: new ObjectId(),
      electionId,
      party: "uk_labour",
      characterName: `Cand${i}`,
      characterId: new ObjectId(),
      isNPP: false,
      status: "active",
    }));

    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["politicalParties"] = db.collection("politicalParties");
    db.collectionMocks["politicalParties"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor(candidates));
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    db.collectionMocks["electionVoteTallies"].find.mockReturnValue(
      makeCursor([
        {
          electionId,
          primaryResults: {
            byParty: {
              uk_labour: candidates.map((c) => ({ candidateId: c._id.toString(), won: true })),
            },
            recordedAt: NOW,
          },
        },
      ])
    );

    await resolvePrimariesIfNeeded(NOW, 100);

    const { initElectionVoteTally } = await import("@/lib/elections/engine/tallyInitialization");
    expect(initElectionVoteTally).not.toHaveBeenCalled();
    expect(db.collectionMocks["electionCandidates"].updateMany).not.toHaveBeenCalled();
  });

  it("does not reinitialize tally when JP parties already have only maxAdvancing candidates", async () => {
    const electionId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "shugiin",
      status: "active",
      countryId: "JP",
      state: "JP_TK",
      primaryEndTime: new Date(NOW.getTime() - 3600_000),
      endTime: new Date(NOW.getTime() + 3600_000),
    };

    const candidates = [1, 2, 3].map((i) => ({
      _id: new ObjectId(),
      electionId,
      party: "jp_ldp",
      characterName: `Cand${i}`,
      characterId: new ObjectId(),
      isNPP: false,
      status: "active",
    }));

    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["politicalParties"] = db.collection("politicalParties");
    db.collectionMocks["politicalParties"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor(candidates));
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    db.collectionMocks["electionVoteTallies"].find.mockReturnValue(
      makeCursor([
        {
          electionId,
          primaryResults: {
            byParty: {
              jp_ldp: candidates.map((c) => ({ candidateId: c._id.toString(), won: true })),
            },
            recordedAt: NOW,
          },
        },
      ])
    );

    await resolvePrimariesIfNeeded(NOW, 100);

    const { initElectionVoteTally } = await import("@/lib/elections/engine/tallyInitialization");
    expect(initElectionVoteTally).not.toHaveBeenCalled();
    expect(db.collectionMocks["electionCandidates"].updateMany).not.toHaveBeenCalled();
  });

  // Ticket #1043: with redistricting on, US House advances top-3. A 2-candidate
  // Democratic primary must still stamp primaryResults (both won:true) so the
  // districted resolver can split the party's district wins by primary share —
  // and must NOT eliminate either nominee.
  // US House advances one nominee per party. The party's own filler NPP used to
  // survive the primary alongside the player who beat it, then took a
  // proportional slice of the state's delegation in the general — so the
  // primary decided nothing. The NPP must be eliminated here.
  it("advances one US House nominee per party, eliminating the party's NPP co-runner", async () => {
    const electionId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "house",
      status: "active",
      countryId: "US",
      state: "NC",
      primaryEndTime: new Date(NOW.getTime() - 1000),
      endTime: new Date(NOW.getTime() + 100000),
    };
    const playerId = new ObjectId();
    const nppId = new ObjectId();
    const candidates = [
      {
        _id: playerId,
        electionId,
        party: "1",
        characterName: "Player",
        characterId: new ObjectId(),
        isNPP: false,
        status: "active",
      },
      {
        _id: nppId,
        electionId,
        party: "1",
        characterName: "NPP Co-nominee",
        characterId: new ObjectId(),
        nppId: new ObjectId(),
        isNPP: true,
        status: "active",
      },
      {
        _id: new ObjectId(),
        electionId,
        party: "2",
        characterName: "GOP",
        characterId: new ObjectId(),
        isNPP: true,
        nppId: new ObjectId(),
        status: "active",
      },
    ];

    db.collectionMocks["gameState"] = db.collection("gameState");
    db.collectionMocks["gameState"].findOne.mockResolvedValue({
      _id: "current",
    });
    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["politicalParties"] = db.collection("politicalParties");
    db.collectionMocks["politicalParties"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor(candidates));
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    db.collectionMocks["electionVoteTallies"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["characters"] = db.collection("characters");
    db.collectionMocks["characters"].find.mockReturnValue(
      makeCursor([{ _id: candidates[0].characterId, userId: new ObjectId() }])
    );

    const { fetchEnrichedCandidates } = await import("@/lib/elections/engine/candidateEnrichment");
    vi.mocked(fetchEnrichedCandidates).mockResolvedValue(
      candidates.map((c) => ({
        candidateId: c._id.toString(),
        charEP: 0,
        charSP: 0,
        favorability: 50,
        politicalInfluence: 100,
      })) as never
    );
    const { calcPrimaryScore } = await import("@/lib/primaryScore");
    vi.mocked(calcPrimaryScore)
      .mockReturnValueOnce(80)
      .mockReturnValueOnce(40)
      .mockReturnValueOnce(50);

    await resolvePrimariesIfNeeded(NOW, 100);

    // The NPP loses the primary and is withdrawn, so it cannot take districts.
    expect(db.collectionMocks["electionCandidates"].updateMany).toHaveBeenCalled();
    const withdrawnFilter = db.collectionMocks["electionCandidates"].updateMany.mock.calls[0][0];
    expect(withdrawnFilter._id.$in.map(String)).toContain(nppId.toString());
    expect(withdrawnFilter._id.$in.map(String)).not.toContain(playerId.toString());

    const { initElectionVoteTally } = await import("@/lib/elections/engine/tallyInitialization");
    expect(initElectionVoteTally).toHaveBeenCalled();
    const primaryResults = vi.mocked(initElectionVoteTally).mock.calls[0][3];
    const dem = primaryResults?.byParty?.["1"] ?? [];
    expect(dem).toHaveLength(2);
    expect(dem[0].candidateId).toBe(playerId.toString());
    expect(dem[0].won).toBe(true);
    expect(dem[1].won).toBe(false);
  });

  it("stamps primaryResults for a within-cap race whose tally holds only primary ballots", async () => {
    // recordPrimarySnapshots upserts a tally during the primary (ballots, no
    // general votes). That tally used to trip the mid-general legacy guard,
    // so every race whose parties already sat within the advance cap went
    // through the general with no primaryResults record at all.
    const electionId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "commons",
      status: "active",
      countryId: "UK",
      state: "SWE",
      primaryEndTime: new Date(NOW.getTime() - 3600_000),
      endTime: new Date(NOW.getTime() + 3600_000),
    };
    const candidates = [1, 2, 3].map((i) => ({
      _id: new ObjectId(),
      electionId,
      party: "uk_labour",
      characterName: `Cand${i}`,
      characterId: new ObjectId(),
      isNPP: false,
      status: "active",
    }));
    const primaryVotes = Object.fromEntries(
      candidates.map((c, i) => [c._id.toString(), 30_000 - i * 5_000])
    );

    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["politicalParties"] = db.collection("politicalParties");
    db.collectionMocks["politicalParties"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor(candidates));
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    db.collectionMocks["electionVoteTallies"].find.mockReturnValue(
      makeCursor([{ electionId, totalVotes: {}, turnSnapshots: [], primaryVotes }])
    );
    db.collectionMocks["electionVoteTallies"].findOne.mockResolvedValue(null);
    db.collectionMocks["characters"] = db.collection("characters");
    db.collectionMocks["characters"].find.mockReturnValue(
      makeCursor(candidates.map((c) => ({ _id: c.characterId, userId: new ObjectId() })))
    );
    const { fetchEnrichedCandidates } = await import("@/lib/elections/engine/candidateEnrichment");
    vi.mocked(fetchEnrichedCandidates).mockResolvedValue(
      candidates.map((c) => ({
        candidateId: c._id.toString(),
        charEP: 0,
        charSP: 0,
        favorability: 50,
        politicalInfluence: 100,
      })) as never
    );
    const { calcPrimaryScore } = await import("@/lib/primaryScore");
    vi.mocked(calcPrimaryScore).mockReturnValue(50);

    await resolvePrimariesIfNeeded(NOW, 100);

    const { initElectionVoteTally } = await import("@/lib/elections/engine/tallyInitialization");
    expect(initElectionVoteTally).toHaveBeenCalledTimes(1);
    const primaryResults = vi.mocked(initElectionVoteTally).mock.calls[0][3];
    const labour = primaryResults?.byParty?.["uk_labour"] ?? [];
    expect(labour).toHaveLength(3);
    expect(labour.every((r) => r.won)).toBe(true);
    // Ranked by ballots, not the ideology score (all three scored 50).
    expect(labour[0].candidateId).toBe(candidates[0]._id.toString());
  });

  it("still eliminates losers when a UK party has more candidates than maxAdvancing", async () => {
    const electionId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "commons",
      status: "active",
      countryId: "UK",
      state: "SWE",
      primaryEndTime: new Date(NOW.getTime() - 3600_000),
      endTime: new Date(NOW.getTime() + 3600_000),
    };

    // 4 candidates in one party — UK advances 3, so exactly 1 loser expected.
    const candidates = [1, 2, 3, 4].map((i) => ({
      _id: new ObjectId(),
      electionId,
      party: "uk_labour",
      characterName: `Cand${i}`,
      characterId: new ObjectId(),
      isNPP: false,
      status: "active",
    }));

    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["politicalParties"] = db.collection("politicalParties");
    db.collectionMocks["politicalParties"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    let findCall = 0;
    db.collectionMocks["electionCandidates"].find.mockImplementation(() => {
      findCall++;
      if (findCall === 1) return makeCursor(candidates);
      return makeCursor(candidates.slice(0, 3));
    });

    const { fetchEnrichedCandidates } = await import("@/lib/elections/engine/candidateEnrichment");
    vi.mocked(fetchEnrichedCandidates).mockResolvedValue(
      candidates.map((c) => ({
        candidateId: c._id.toString(),
        charEP: 0,
        charSP: 0,
        favorability: 50,
        politicalInfluence: 100,
      })) as never
    );

    const { calcPrimaryScore } = await import("@/lib/primaryScore");
    vi.mocked(calcPrimaryScore)
      .mockReturnValueOnce(90)
      .mockReturnValueOnce(80)
      .mockReturnValueOnce(70)
      .mockReturnValueOnce(10);

    db.collectionMocks["characters"] = db.collection("characters");
    db.collectionMocks["characters"].find.mockReturnValue(
      makeCursor(candidates.map((c) => ({ _id: c.characterId, userId: new ObjectId() })))
    );
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    db.collectionMocks["electionVoteTallies"].findOne.mockResolvedValue(null);

    await resolvePrimariesIfNeeded(NOW, 100);

    expect(db.collectionMocks["electionCandidates"].updateMany).toHaveBeenCalled();
    const withdrawCall = db.collectionMocks["electionCandidates"].updateMany.mock.calls[0];
    const withdrawnIds = withdrawCall[0]._id.$in.map((id: ObjectId) => id.toString());
    expect(withdrawnIds).toHaveLength(1);
    expect(withdrawnIds).toContain(candidates[3]._id.toString());
  });
});

describe("recordPrimarySnapshots", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it("returns 0 when no elections in primary phase", async () => {
    const count = await recordPrimarySnapshots(NOW, 100);
    expect(count).toBe(0);
  });

  it("skips an election already snapshotted for this turn (stalled-turn re-run)", async () => {
    const electionId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "senate",
      status: "active",
      countryId: "US",
      state: "CA",
      primaryEndTime: new Date(NOW.getTime() + 100000),
    };
    const candidate = {
      _id: new ObjectId(),
      electionId,
      party: "DEM",
      characterName: "Alice",
      characterId: new ObjectId(),
      isNPP: false,
      status: "active",
    };
    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["politicalParties"] = db.collection("politicalParties");
    db.collectionMocks["politicalParties"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor([candidate]));
    db.collectionMocks["characters"] = db.collection("characters");
    db.collectionMocks["characters"].find.mockReturnValue(
      makeCursor([
        {
          _id: candidate.characterId,
          policies: { economic: 3, social: -2 },
          favorability: 60,
          politicalInfluence: 100,
        },
      ])
    );
    db.collectionMocks["npps"] = db.collection("npps");
    db.collectionMocks["npps"].find.mockReturnValue(makeCursor([]));
    // Turn 100 was already recorded by the first attempt at this turn.
    db.collectionMocks["primarySnapshots"] = db.collection("primarySnapshots");
    db.collectionMocks["primarySnapshots"].find.mockReturnValue(
      makeCursor([{ _id: new ObjectId(), electionId, turn: 100, byParty: {} }])
    );

    const count = await recordPrimarySnapshots(NOW, 100);

    expect(count).toBe(0);
    expect(db.collectionMocks["primarySnapshots"].insertMany).not.toHaveBeenCalled();
  });

  it("creates snapshots for elections with active primaries", async () => {
    const electionId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "senate",
      status: "active",
      countryId: "US",
      state: "CA",
      primaryEndTime: new Date(NOW.getTime() + 100000), // still in primary
    };

    const candidate = {
      _id: new ObjectId(),
      electionId,
      party: "DEM",
      characterName: "Alice",
      characterId: new ObjectId(),
      isNPP: false,
      status: "active",
    };

    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["politicalParties"] = db.collection("politicalParties");
    db.collectionMocks["politicalParties"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor([candidate]));
    db.collectionMocks["characters"] = db.collection("characters");
    db.collectionMocks["characters"].find.mockReturnValue(
      makeCursor([
        {
          _id: candidate.characterId,
          policies: { economic: 3, social: -2 },
          favorability: 60,
          politicalInfluence: 100,
        },
      ])
    );
    db.collectionMocks["npps"] = db.collection("npps");
    db.collectionMocks["npps"].find.mockReturnValue(makeCursor([]));

    // Mock calcPrimaryScore to return a known value
    const { calcPrimaryScore } = await import("@/lib/primaryScore");
    vi.mocked(calcPrimaryScore).mockReturnValue(55);

    const count = await recordPrimarySnapshots(NOW, 100);

    expect(count).toBe(1);
    expect(db.collectionMocks["primarySnapshots"]!.insertMany).toHaveBeenCalled();
    const inserted = db.collectionMocks["primarySnapshots"]!.insertMany.mock.calls[0][0];
    expect(inserted).toHaveLength(1);
    expect(inserted[0].electionId).toEqual(electionId);
    // Stamped with the turn so a re-run of this turn is recognised and skipped.
    expect(inserted[0].turn).toBe(100);
    expect(inserted[0].byParty.DEM).toBeDefined();
    expect(inserted[0].byParty.DEM[0].characterName).toBe("Alice");
  });

  it.each([0, 1])(
    "scores standing ads in a regional primary without a seat id at version %s",
    async (campaignRulesVersion) => {
      const electionId = new ObjectId();
      const characterId = new ObjectId();
      const candidateId = new ObjectId();
      db.collection("elections").find.mockReturnValue(
        makeCursor([
          {
            _id: electionId,
            countryId: "US",
            state: "CA",
            electionType: "senate",
            status: "active",
            campaignRulesVersion,
            primaryEndTime: new Date(NOW.getTime() + 100000),
          },
        ])
      );
      db.collection("electionCandidates").find.mockReturnValue(
        makeCursor([
          {
            _id: candidateId,
            electionId,
            characterId,
            party: "DEM",
            characterName: "Synthetic",
            isNPP: false,
            status: "active",
          },
        ])
      );
      db.collection("characters").find.mockReturnValue(
        makeCursor([
          {
            _id: characterId,
            targetedAds: [
              {
                stateId: "CA",
                dimension: "race",
                bucket: "white",
                exposure: 1,
                lastPurchaseTurn: 100,
                throughTurn: 100,
              },
            ],
            policies: { economic: 0, social: 0 },
            favorability: 50,
            politicalInfluence: 50,
          },
        ])
      );
      db.collection("states").find.mockReturnValue(
        makeCursor([{ _id: "CA", countryId: "US", population: 1_000_000 }])
      );
      db.collection("stateDemographics").find.mockReturnValue(
        makeCursor([
          { _id: "CA", countryId: "US", categoryWeights: {}, groups: {}, lastUpdated: new Date(0) },
        ])
      );
      const { calcPrimaryScore } = await import("@/lib/primaryScore");
      vi.mocked(calcPrimaryScore).mockReturnValue(50);
      expect(await recordPrimarySnapshots(NOW, 100)).toBe(1);
      const inserted = db.collection("primarySnapshots").insertMany.mock.calls[0][0];
      expect(inserted[0].byParty.DEM[0].primaryScore).toBeGreaterThan(50);
      expect(db.collection("demographicDefaults").find).toHaveBeenCalledTimes(1);
    }
  );
  it.each([0, 1])(
    "scores regional standing ads in a nationwide Irish primary at version %s",
    async (campaignRulesVersion) => {
      const { buildGranularElectorateSubstrate } =
        await import("@/lib/demographics/granularElectorate");
      const cells = buildGranularElectorateSubstrate({
        countryId: "IE",
        stateId: "DUB",
        campaignRulesVersion: 1,
        currentTurn: 100,
        statePopulation: 1_000_000,
        demographics: {
          _id: "DUB",
          countryId: "IE",
          categoryWeights: {},
          lastUpdated: new Date(0),
        },
        enriched: [],
      })!.campaignCells!;
      const [dimension, bucket] = Object.entries(cells[0].buckets)[0];
      const electionId = new ObjectId();
      const characterId = new ObjectId();
      const candidateId = new ObjectId();
      db.collection("elections").find.mockReturnValue(
        makeCursor([
          {
            _id: electionId,
            countryId: "IE",
            state: "IE",
            electionType: "uachtaran",
            status: "active",
            campaignRulesVersion,
            primaryEndTime: new Date(NOW.getTime() + 100000),
          },
        ])
      );
      db.collection("electionCandidates").find.mockReturnValue(
        makeCursor([
          {
            _id: candidateId,
            electionId,
            characterId,
            party: "DEM",
            characterName: "Synthetic",
            isNPP: false,
            status: "active",
          },
        ])
      );
      db.collection("characters").find.mockReturnValue(
        makeCursor([
          {
            _id: characterId,
            targetedAds: [
              {
                stateId: "DUB",
                dimension,
                bucket,
                exposure: 1,
                lastPurchaseTurn: 100,
                throughTurn: 100,
              },
            ],
            policies: { economic: 0, social: 0 },
            favorability: 50,
            politicalInfluence: 50,
          },
        ])
      );
      db.collection("states").find.mockReturnValue(
        makeCursor([{ _id: "DUB", countryId: "IE", population: 1_000_000 }])
      );
      db.collection("stateDemographics").find.mockReturnValue(
        makeCursor([
          {
            _id: "DUB",
            countryId: "IE",
            categoryWeights: {},
            groups: {},
            lastUpdated: new Date(0),
          },
        ])
      );
      const { calcPrimaryScore } = await import("@/lib/primaryScore");
      vi.mocked(calcPrimaryScore).mockReturnValue(50);
      expect(await recordPrimarySnapshots(NOW, 100)).toBe(1);
      const inserted = db.collection("primarySnapshots").insertMany.mock.calls[0][0];
      expect(inserted[0].byParty.DEM[0].primaryScore).toBeGreaterThan(50);
      expect(db.collection("demographicDefaults").find).toHaveBeenCalledTimes(2);
    }
  );
});

describe("recordPrimarySnapshots: half-hour split turns", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    const { buildGranularElectorateSubstrate } =
      await import("@/lib/demographics/granularElectorate");
    vi.mocked(buildGranularElectorateSubstrate).mockReturnValue({ totalPool: 1_000_000 } as never);
    const { calcPrimaryScore } = await import("@/lib/primaryScore");
    vi.mocked(calcPrimaryScore).mockReturnValue(50);
  });

  const a = new ObjectId();
  const b = new ObjectId();

  async function run(
    recorded: { turn: number; slicePart?: "early" | "rest" }[],
    slice?: "early",
    electionOverride: Record<string, unknown> = {}
  ) {
    const electionId = new ObjectId();
    db.collection("elections").find.mockReturnValue(
      makeCursor([
        {
          _id: electionId,
          electionType: "senate",
          status: "active",
          countryId: "US",
          state: "CA",
          seatId: "US-senate-CA-1",
          startTurn: 80,
          primaryEndTurn: 110,
          endTurn: 140,
          ...electionOverride,
        },
      ])
    );
    const candidates = [a, b].map((id, i) => ({
      _id: id,
      electionId,
      party: "DEM",
      characterName: `C${i}`,
      characterId: new ObjectId(),
      isNPP: true,
      status: "active",
    }));
    db.collection("electionCandidates").find.mockReturnValue(makeCursor(candidates));
    db.collection("states").find.mockReturnValue(
      makeCursor([{ _id: "CA", countryId: "US", population: 2_000_000 }])
    );
    db.collection("stateDemographics").find.mockReturnValue(
      makeCursor([{ _id: "CA", countryId: "US", groups: {}, categoryWeights: {} }])
    );
    db.collection("demographicCategories").find.mockReturnValue(makeCursor([{ _id: "age" }]));
    db.collection("statePartyOrg").find.mockReturnValue(
      makeCursor([{ stateId: "CA", countryId: "US", partyId: "DEM", registration: 40 }])
    );
    db.collection("primarySnapshots").find.mockReturnValue(
      makeCursor(recorded.map((r) => ({ _id: new ObjectId(), electionId, byParty: {}, ...r })))
    );
    const count = await recordPrimarySnapshots(NOW, 100, undefined, slice ? { slice } : {});
    const inserted = db.collection("primarySnapshots").insertMany.mock.calls[0]?.[0];
    const op = db.collection("electionVoteTallies").bulkWrite.mock.calls[0]?.[0]?.[0];
    const votes = op?.updateOne.update.$set.primaryVotes as Record<string, number> | undefined;
    return { count, snapshot: inserted?.[0], votes };
  }
  const sum = (votes?: Record<string, number>) =>
    Object.values(votes ?? {}).reduce((total, v) => total + v, 0);

  it("banks half the turn's ballots early and the rest on the turn", async () => {
    const whole = await run([]);
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    const early = await run([], "early");
    db = createMockDb();
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
    const rest = await run([{ turn: 100, slicePart: "early" }]);

    expect(whole.snapshot.slicePart).toBeUndefined();
    expect(early.snapshot).toMatchObject({ turn: 100, slicePart: "early" });
    expect(rest.snapshot).toMatchObject({ turn: 100, slicePart: "rest" });
    expect(sum(whole.votes)).toBeGreaterThan(0);
    // Same shares, half the pool each; per-candidate rounding is the only gap.
    expect(Math.abs(sum(early.votes) * 2 - sum(whole.votes))).toBeLessThanOrEqual(2);
    expect(sum(early.votes)).toBe(sum(rest.votes));
  });

  it.each<[string, { turn: number; slicePart?: "early" | "rest" }[], "early" | undefined]>([
    ["a second early tick", [{ turn: 100, slicePart: "early" }], "early"],
    ["an early tick after the whole turn", [{ turn: 100 }], "early"],
    ["the turn after it was counted whole", [{ turn: 100 }], undefined],
    [
      "the turn after both halves",
      [
        { turn: 100, slicePart: "early" },
        { turn: 100, slicePart: "rest" },
      ],
      undefined,
    ],
  ])("counts nothing on %s", async (_label, recorded, slice) => {
    const { count } = await run(recorded, slice);
    expect(count).toBe(0);
    expect(db.collection("electionVoteTallies").bulkWrite).not.toHaveBeenCalled();
  });

  it.each([
    ["a score-only race", { seatId: undefined }],
    ["a race whose ballot window has not opened", { startTurn: 60, primaryEndTurn: 140 }],
    ["a race without turn bounds", { startTurn: undefined, primaryEndTurn: undefined }],
    ["a presidential primary", { electionType: "president", seatId: "US-president" }],
  ])("leaves %s to the turn", async (_label, override) => {
    const { count } = await run([], "early", override);
    expect(count).toBe(0);
    expect(db.collection("primarySnapshots").insertMany).not.toHaveBeenCalled();
    expect(db.collection("electionVoteTallies").bulkWrite).not.toHaveBeenCalled();
  });
});

describe("accumulateGeneralElectionVotes", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  it("does nothing when no general-phase elections exist", async () => {
    await accumulateGeneralElectionVotes(NOW, 10);

    const { accumulateVoteTurn } = await import("@/lib/elections/engine/tallyManagement");
    expect(accumulateVoteTurn).not.toHaveBeenCalled();
  });

  it("accumulates votes for state elections past primary phase", async () => {
    const electionId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "senate",
      status: "active",
      countryId: "US",
      state: "CA",
      primaryEndTime: new Date(NOW.getTime() - 10000),
      endTime: new Date(NOW.getTime() + 100000),
    };

    const candidate = {
      _id: new ObjectId(),
      electionId,
      party: "DEM",
      characterName: "Alice",
      characterId: new ObjectId(),
      isNPP: false,
      status: "active",
    };

    // elections.find
    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));

    // Preload collections for state elections
    db.collectionMocks["demographicCategories"] = db.collection("demographicCategories");
    db.collectionMocks["demographicCategories"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["states"] = db.collection("states");
    db.collectionMocks["states"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["stateDemographics"] = db.collection("stateDemographics");
    db.collectionMocks["stateDemographics"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["statePartyOrg"] = db.collection("statePartyOrg");
    db.collectionMocks["statePartyOrg"].find.mockReturnValue(makeCursor([]));

    // Existing tallies and candidates
    const tally = { _id: new ObjectId(), electionId };
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    db.collectionMocks["electionVoteTallies"].find.mockReturnValue(makeCursor([tally]));
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor([candidate]));

    await accumulateGeneralElectionVotes(NOW, 10);

    const { accumulateVoteTurn } = await import("@/lib/elections/engine/tallyManagement");
    expect(accumulateVoteTurn).toHaveBeenCalledWith(electionId, 10, NOW, expect.anything());
  });

  it("preloads a population-weighted national electorate for uachtaran", async () => {
    const electionId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "uachtaran",
      status: "active",
      countryId: "IE",
      state: "IE",
      primaryEndTime: new Date(NOW.getTime() - 10_000),
      endTime: new Date(NOW.getTime() + 100_000),
    };
    const candidate = {
      _id: new ObjectId(),
      electionId,
      party: "1",
      characterName: "Ronan",
      characterId: new ObjectId(),
      isNPP: false,
      status: "active",
    };
    const states = [
      {
        _id: "DUB",
        countryId: "IE",
        name: "Dublin",
        population: 100,
        votingEligiblePopulation: 80,
        gdp: 10,
        houseDistricts: 1,
        stateSenateSeats: 1,
        region: "Leinster",
      },
      {
        _id: "COR",
        countryId: "IE",
        name: "Cork",
        population: 300,
        votingEligiblePopulation: 240,
        gdp: 20,
        houseDistricts: 1,
        stateSenateSeats: 1,
        region: "Munster",
      },
    ];
    const demographics = [
      {
        _id: "DUB",
        countryId: "IE",
        categoryWeights: { ie_voterGroups: 100 },
        groups: {
          urban: { population: 70, economicLean: -2, socialLean: -1, turnout: 60 },
          rural: { population: 30, economicLean: 2, socialLean: 1, turnout: 80 },
        },
        lastUpdated: NOW,
      },
      {
        _id: "COR",
        countryId: "IE",
        categoryWeights: { ie_voterGroups: 100 },
        groups: {
          urban: { population: 30, economicLean: -1, socialLean: 0, turnout: 50 },
          rural: { population: 70, economicLean: 1, socialLean: 2, turnout: 70 },
        },
        lastUpdated: NOW,
      },
    ];
    const turnout = states.map((state, index) => ({
      _id: state._id,
      countryId: "IE",
      modifiers: { ie_voterGroups: { urban: index === 0 ? 4 : 0, rural: 0 } },
      lastDecayApplied: NOW,
      lastUpdated: NOW,
    }));
    const partyOrgs = states.map((state, index) => ({
      _id: `${state._id}_1`,
      countryId: "IE",
      stateId: state._id,
      partyId: "1",
      organization: index === 0 ? 20 : 80,
      chairId: null,
      viceChairId: null,
      treasurerId: null,
      treasury: 0,
      stateTaxRate: 0,
      politicalStrength: 0,
      updatedAt: NOW,
      hasPresence: true,
    }));

    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["demographicCategories"] = db.collection("demographicCategories");
    db.collectionMocks["demographicCategories"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["states"] = db.collection("states");
    db.collectionMocks["states"].find.mockReturnValue(makeCursor(states));
    db.collectionMocks["stateDemographics"] = db.collection("stateDemographics");
    db.collectionMocks["stateDemographics"].find.mockReturnValue(makeCursor(demographics));
    db.collectionMocks["statePartyOrg"] = db.collection("statePartyOrg");
    db.collectionMocks["statePartyOrg"].find.mockReturnValue(makeCursor(partyOrgs));
    db.collectionMocks["stateDemographicTurnout"] = db.collection("stateDemographicTurnout");
    db.collectionMocks["stateDemographicTurnout"].find.mockReturnValue(makeCursor(turnout));
    db.collectionMocks["demographicDefaults"] = db.collection("demographicDefaults");
    db.collectionMocks["demographicDefaults"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    db.collectionMocks["electionVoteTallies"].find.mockReturnValue(
      makeCursor([{ _id: new ObjectId(), electionId }])
    );
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor([candidate]));

    await accumulateGeneralElectionVotes(NOW, 10);

    const { accumulateVoteTurn } = await import("@/lib/elections/engine/tallyManagement");
    const options = vi.mocked(accumulateVoteTurn).mock.calls[0]?.[3];
    expect(options?.preload?.stateMap.get("IE")).toMatchObject({
      _id: "IE",
      countryId: "IE",
      population: 400,
      votingEligiblePopulation: 320,
      votingSystem: "fptp",
    });
    expect(options?.preload?.demographicsMap.get("IE")).not.toHaveProperty("groups");
    expect(options?.preload?.statePartyOrgsByState.get("IE")?.[0]?.organization).toBeCloseTo(65);
    expect(options?.preload?.turnoutByState.get("IE")?.modifiers.ie_voterGroups.urban).toBeCloseTo(
      1
    );
  });

  it("preloads a frozen Duma national electorate from batched regional reads", async () => {
    const electionId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "dumaDeputy",
      seatId: "RU-duma-national-list",
      totalSeats: 225,
      russianDumaRound: {
        cohortId: new ObjectId(),
        tier: "list",
        mandateSinceTurn: 72,
        registeredVoters: 250,
      },
      status: "active",
      countryId: "RU",
      state: "RU",
      primaryEndTime: new Date(NOW.getTime() - 10_000),
      endTime: new Date(NOW.getTime() + 100_000),
    };
    const candidate = {
      _id: new ObjectId(),
      electionId,
      party: "1",
      characterName: "Ronan",
      characterId: new ObjectId(),
      isNPP: false,
      status: "active",
    };
    const states = [
      {
        _id: "DUB",
        countryId: "RU",
        name: "Dublin",
        population: 100,
        votingEligiblePopulation: 80,
        gdp: 10,
        houseDistricts: 1,
        stateSenateSeats: 1,
        region: "Leinster",
      },
      {
        _id: "COR",
        countryId: "RU",
        name: "Cork",
        population: 300,
        votingEligiblePopulation: 240,
        gdp: 20,
        houseDistricts: 1,
        stateSenateSeats: 1,
        region: "Munster",
      },
    ];
    const demographics = [
      {
        _id: "DUB",
        countryId: "RU",
        categoryWeights: { ie_voterGroups: 100 },
        groups: {
          urban: { population: 70, economicLean: -2, socialLean: -1, turnout: 60 },
          rural: { population: 30, economicLean: 2, socialLean: 1, turnout: 80 },
        },
        lastUpdated: NOW,
      },
      {
        _id: "COR",
        countryId: "RU",
        categoryWeights: { ie_voterGroups: 100 },
        groups: {
          urban: { population: 30, economicLean: -1, socialLean: 0, turnout: 50 },
          rural: { population: 70, economicLean: 1, socialLean: 2, turnout: 70 },
        },
        lastUpdated: NOW,
      },
    ];
    const turnout = states.map((state, index) => ({
      _id: state._id,
      countryId: "RU",
      modifiers: { ie_voterGroups: { urban: index === 0 ? 4 : 0, rural: 0 } },
      lastDecayApplied: NOW,
      lastUpdated: NOW,
    }));
    const partyOrgs = states.map((state, index) => ({
      _id: `${state._id}_1`,
      countryId: "RU",
      stateId: state._id,
      partyId: "1",
      organization: index === 0 ? 20 : 80,
      chairId: null,
      viceChairId: null,
      treasurerId: null,
      treasury: 0,
      stateTaxRate: 0,
      politicalStrength: 0,
      updatedAt: NOW,
      hasPresence: true,
    }));

    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["demographicCategories"] = db.collection("demographicCategories");
    db.collectionMocks["demographicCategories"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["states"] = db.collection("states");
    db.collectionMocks["states"].find.mockReturnValue(makeCursor(states));
    db.collectionMocks["stateDemographics"] = db.collection("stateDemographics");
    db.collectionMocks["stateDemographics"].find.mockReturnValue(makeCursor(demographics));
    db.collectionMocks["statePartyOrg"] = db.collection("statePartyOrg");
    db.collectionMocks["statePartyOrg"].find.mockReturnValue(makeCursor(partyOrgs));
    db.collectionMocks["stateDemographicTurnout"] = db.collection("stateDemographicTurnout");
    db.collectionMocks["stateDemographicTurnout"].find.mockReturnValue(makeCursor(turnout));
    db.collectionMocks["demographicDefaults"] = db.collection("demographicDefaults");
    db.collectionMocks["demographicDefaults"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    db.collectionMocks["electionVoteTallies"].find.mockReturnValue(
      makeCursor([{ _id: new ObjectId(), electionId }])
    );
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor([candidate]));

    await accumulateGeneralElectionVotes(NOW, 10);

    const { accumulateVoteTurn } = await import("@/lib/elections/engine/tallyManagement");
    const options = vi.mocked(accumulateVoteTurn).mock.calls[0]?.[3];
    expect(options?.preload?.stateMap.get("RU")).toMatchObject({
      _id: "RU",
      countryId: "RU",
      population: 400,
      votingEligiblePopulation: 250,
      votingSystem: "fptp",
    });
    expect(options?.preload?.demographicsMap.get("RU")).not.toHaveProperty("groups");
    expect(options?.preload?.statePartyOrgsByState.get("RU")?.[0]?.organization).toBeCloseTo(65);
    expect(options?.preload?.turnoutByState.get("RU")?.modifiers.ie_voterGroups.urban).toBeCloseTo(
      1
    );
    expect(options?.preload?.registrationPoolByState?.get("RU")?.unregistered).toBe(0);
    expect(db.collectionMocks.states.find).toHaveBeenCalledTimes(1);
    expect(db.collectionMocks.states.find.mock.calls[0][0]).toEqual({
      $or: [{ _id: { $in: ["RU"] } }, { countryId: { $in: ["RU"] } }],
    });
  });

  it("uses presidential engine for president elections", async () => {
    const electionId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "president",
      status: "active",
      countryId: "US",
      state: "US",
      primaryEndTime: new Date(NOW.getTime() - 10000),
      endTime: new Date(NOW.getTime() + 100000),
    };

    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));

    const tally = { _id: new ObjectId(), electionId };
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    db.collectionMocks["electionVoteTallies"].find.mockReturnValue(makeCursor([tally]));
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor([]));

    await accumulateGeneralElectionVotes(NOW, 10);

    const { accumulatePresidentVoteTurn } =
      await import("@/lib/elections/presidential/presidentialElectionEngine");
    expect(accumulatePresidentVoteTurn).toHaveBeenCalledWith(
      electionId,
      10,
      NOW,
      undefined,
      undefined
    );
  });

  it.each(["deferred", "pinned"])(
    "does not start presidential general voting while nomination is %s",
    async (phase) => {
      const electionId = new ObjectId();
      db.collection("elections");
      db.collectionMocks.elections.find.mockReturnValue(
        makeCursor([
          {
            _id: electionId,
            electionType: "president",
            countryId: "US",
            state: "US",
            status: "active",
            ...(phase === "deferred" ? { usDualNominationPending: true } : {}),
            ...(phase === "pinned"
              ? {
                  usPrimaryNomination: { boundary: "turn:9", winnerIds: [], resolutionByParty: {} },
                }
              : {}),
          },
        ])
      );
      db.collection("electionVoteTallies");
      db.collectionMocks.electionVoteTallies.find.mockReturnValue(makeCursor([]));
      db.collection("electionCandidates");
      db.collectionMocks.electionCandidates.find.mockReturnValue(
        makeCursor([
          {
            _id: new ObjectId(),
            electionId,
            characterId: new ObjectId(),
            status: "active",
            ...(phase === "deferred" ? { candidacyException: "us_presidential_primary" } : {}),
          },
        ])
      );
      await accumulateGeneralElectionVotes(NOW, 10);
      const { accumulatePresidentVoteTurn, initPresidentVoteTally } =
        await import("@/lib/elections/presidential/presidentialElectionEngine");
      expect(initPresidentVoteTally).not.toHaveBeenCalled();
      expect(accumulatePresidentVoteTurn).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["does not bank an early half before the general has a turn", [], false],
    ["banks the early presidential half once the general is counting", [{ turn: 9 }], true],
  ])("%s", async (_label, turnSnapshots, expected) => {
    const electionId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "president",
      status: "active",
      countryId: "US",
      state: "US",
      primaryEndTurn: 10,
      endTime: new Date(NOW.getTime() + 100000),
    };
    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    db.collectionMocks["electionVoteTallies"].find.mockReturnValue(
      makeCursor([{ _id: new ObjectId(), electionId, turnSnapshots, primaryDelegates: {} }])
    );
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor([]));

    await accumulateGeneralElectionVotes(NOW, 10, undefined, { slice: "early" });

    const { accumulatePresidentVoteTurn, initPresidentVoteTally } =
      await import("@/lib/elections/presidential/presidentialElectionEngine");
    expect(initPresidentVoteTally).not.toHaveBeenCalled();
    if (expected) {
      expect(accumulatePresidentVoteTurn).toHaveBeenCalledWith(electionId, 10, NOW, undefined, {
        slice: "early",
      });
    } else {
      expect(accumulatePresidentVoteTurn).not.toHaveBeenCalled();
    }
  });

  it("bootstraps and catches up all due presidential waves in one turn", async () => {
    const electionId = new ObjectId();
    const candidateId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "president",
      status: "active",
      countryId: "US",
      state: "US",
      primaryEndTime: new Date(NOW.getTime() + 3 * 3_600_000),
      endTime: new Date(NOW.getTime() + 24 * 3_600_000),
    };
    const candidate = {
      _id: candidateId,
      electionId,
      party: "1",
      characterName: "Alice",
      characterId: new ObjectId(),
      isNPP: false,
      status: "active",
    };

    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockImplementation((query?: Record<string, unknown>) => {
      // processPrimaryStaggerWaves now scans active presidential primaries
      // without a primaryEndTime range (the turn-based due-check gates the
      // window in-memory), so match on type/status only.
      if (query?.electionType === "president") {
        return makeCursor([election]);
      }
      return makeCursor([]);
    });

    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor([candidate]));

    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    let tallyFindOneCalls = 0;
    db.collectionMocks["electionVoteTallies"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionVoteTallies"].findOne.mockImplementation(async () => {
      tallyFindOneCalls += 1;
      if (tallyFindOneCalls === 1) return null;
      const wavesRun = Math.min(tallyFindOneCalls - 2, 3);
      return {
        _id: electionId,
        electionId,
        state: "US",
        totalVotes: {},
        candidateNames: { [candidateId.toString()]: "Alice" },
        candidateParties: { [candidateId.toString()]: "1" },
        turnSnapshots: [],
        finalized: false,
        totalVotesByUnit: {},
        primaryWaveHistory: Array.from({ length: wavesRun }, (_, wave) => ({
          wave,
          turnsRemaining: [5, 4, 3][wave] ?? 0,
          statesVoted: wave === 0 ? ["IA"] : wave === 1 ? ["NH"] : wave === 2 ? ["NV", "SC"] : [],
          recordedAt: NOW,
        })),
        createdAt: NOW,
        updatedAt: NOW,
      };
    });

    db.collectionMocks["politicalParties"] = db.collection("politicalParties");
    db.collectionMocks["politicalParties"].find.mockReturnValue(
      makeCursor([
        {
          _id: "democrats",
          sequentialId: 1,
          countryId: "US",
          economicPosition: -2,
          socialPosition: -2,
          primaryCalendar: "dem",
        },
      ])
    );
    db.collectionMocks["demographicCategories"] = db.collection("demographicCategories");
    db.collectionMocks["demographicCategories"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["states"] = db.collection("states");
    db.collectionMocks["states"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["stateDemographics"] = db.collection("stateDemographics");
    db.collectionMocks["stateDemographics"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["statePartyOrg"] = db.collection("statePartyOrg");
    db.collectionMocks["statePartyOrg"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["stateDemographicTurnout"] = db.collection("stateDemographicTurnout");
    db.collectionMocks["stateDemographicTurnout"].find.mockReturnValue(makeCursor([]));

    const { fetchEnrichedCandidates } = await import("@/lib/elections/engine/candidateEnrichment");
    vi.mocked(fetchEnrichedCandidates).mockResolvedValue([
      {
        candidateId: candidateId.toString(),
        party: "1",
        isNPP: false,
        charEP: 0,
        charSP: 0,
        favorability: 55,
        politicalInfluence: 100,
      },
    ] as never);

    await accumulateGeneralElectionVotes(NOW, 10);

    const { initPresidentVoteTally } =
      await import("@/lib/elections/presidential/presidentialElectionEngine");
    expect(initPresidentVoteTally).toHaveBeenCalledWith(
      electionId,
      [candidate],
      undefined,
      expect.anything()
    );
    expect(db.collectionMocks["electionVoteTallies"].updateOne).toHaveBeenCalledTimes(3);
    expect(
      db.collectionMocks["electionVoteTallies"].updateOne.mock.calls.map(
        (call) => call[1].$push.primaryWaveHistory.statesVoted
      )
    ).toEqual([["IA"], ["NH"], ["NV", "SC"]]);
  });

  it("auto-creates missing tally for state elections", async () => {
    const electionId = new ObjectId();
    const election = {
      _id: electionId,
      electionType: "senate",
      status: "active",
      countryId: "US",
      state: "CA",
      primaryEndTime: new Date(NOW.getTime() - 10000),
      endTime: new Date(NOW.getTime() + 100000),
    };

    const candidate = {
      _id: new ObjectId(),
      electionId,
      characterName: "Alice",
      status: "active",
    };

    db.collectionMocks["elections"] = db.collection("elections");
    db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
    db.collectionMocks["demographicCategories"] = db.collection("demographicCategories");
    db.collectionMocks["demographicCategories"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["states"] = db.collection("states");
    db.collectionMocks["states"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["stateDemographics"] = db.collection("stateDemographics");
    db.collectionMocks["stateDemographics"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["statePartyOrg"] = db.collection("statePartyOrg");
    db.collectionMocks["statePartyOrg"].find.mockReturnValue(makeCursor([]));

    // No existing tally
    db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
    db.collectionMocks["electionVoteTallies"].find.mockReturnValue(makeCursor([]));
    db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
    db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor([candidate]));

    await accumulateGeneralElectionVotes(NOW, 10);

    const { initElectionVoteTally } = await import("@/lib/elections/engine/tallyInitialization");
    expect(initElectionVoteTally).toHaveBeenCalledWith(electionId, [candidate], "CA");
  });

  describe("half-hour results tick", () => {
    async function runEarly(tally: Record<string, unknown> | null) {
      const electionId = new ObjectId();
      const election = {
        _id: electionId,
        electionType: "senate",
        status: "active",
        countryId: "US",
        state: "CA",
        primaryEndTurn: 10,
        endTurn: 40,
        endTime: new Date(NOW.getTime() + 100000),
      };
      const candidate = { _id: new ObjectId(), electionId, characterName: "A", status: "active" };
      for (const name of [
        "demographicCategories",
        "states",
        "stateDemographics",
        "statePartyOrg",
      ]) {
        db.collectionMocks[name] = db.collection(name);
        db.collectionMocks[name].find.mockReturnValue(makeCursor([]));
      }
      db.collectionMocks["elections"] = db.collection("elections");
      db.collectionMocks["elections"].find.mockReturnValue(makeCursor([election]));
      db.collectionMocks["electionVoteTallies"] = db.collection("electionVoteTallies");
      db.collectionMocks["electionVoteTallies"].find.mockReturnValue(
        makeCursor(tally ? [{ _id: new ObjectId(), electionId, ...tally }] : [])
      );
      db.collectionMocks["electionCandidates"] = db.collection("electionCandidates");
      db.collectionMocks["electionCandidates"].find.mockReturnValue(makeCursor([candidate]));
      await accumulateGeneralElectionVotes(NOW, 10, undefined, { slice: "early" });
      const { accumulateVoteTurn } = await import("@/lib/elections/engine/tallyManagement");
      const { initElectionVoteTally } = await import("@/lib/elections/engine/tallyInitialization");
      return { electionId, accumulateVoteTurn, initElectionVoteTally };
    }

    it.each([
      ["no tally yet", null],
      [
        "a tally holding only primary ballots",
        { totalVotes: {}, turnSnapshots: [], primaryVotes: { a: 10 } },
      ],
    ])("leaves a race with %s to the turn", async (_label, tally) => {
      const { accumulateVoteTurn, initElectionVoteTally } = await runEarly(tally);
      expect(accumulateVoteTurn).not.toHaveBeenCalled();
      expect(initElectionVoteTally).not.toHaveBeenCalled();
    });

    it("banks the early half once the race has counted a general turn", async () => {
      const { electionId, accumulateVoteTurn } = await runEarly({
        totalVotes: { a: 5 },
        turnSnapshots: [{ turn: 9 }],
      });
      expect(accumulateVoteTurn).toHaveBeenCalledWith(
        electionId,
        10,
        NOW,
        expect.objectContaining({ slice: "early" })
      );
    });
  });
});
