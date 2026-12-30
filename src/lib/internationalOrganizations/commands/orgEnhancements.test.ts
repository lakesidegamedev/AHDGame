import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

const { createSystemNewsPostMock, logWireEventMock } = vi.hoisted(() => ({
  createSystemNewsPostMock: vi.fn(),
  logWireEventMock: vi.fn(),
}));

vi.mock("@/lib/news", () => ({
  createSystemNewsPost: (...args: unknown[]) => createSystemNewsPostMock(...args),
}));
vi.mock("@/lib/wireEvent", () => ({
  logWireEvent: (...args: unknown[]) => logWireEventMock(...args),
}));

import {
  enactOrgEnforcementAction,
  hostOrgSummit,
  proposeOrgAmendment,
  recordOrgVoteSpeech,
} from "./orgEnhancements";

describe("orgEnhancements commands", () => {
  let db: MockDb;

  beforeEach(() => {
    vi.clearAllMocks();
    db = createMockDb();
  });

  it("flags an AI/NPP P5 UN 'no' speech as a hard binding veto and posts shaming bulletin", async () => {
    db.collection("orgVoteSpeeches").insertOne.mockResolvedValue({ insertedId: new ObjectId() });

    const res = await recordOrgVoteSpeech(db as unknown as Db, {
      organizationId: "UN",
      ballotId: "ballot-1",
      countryId: "RU",
      actorId: new ObjectId().toString(),
      actorName: "Moscow Head",
      stance: "no",
      speech: "This resolution violates sovereign security guarantees.",
      currentTurn: 14,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.record.isHardVeto).toBe(true);
      expect(res.record.stance).toBe("veto");
    }
    expect(createSystemNewsPostMock).toHaveBeenCalledTimes(1);
    expect(logWireEventMock).toHaveBeenCalledTimes(1);
  });

  it("records amendments, member suspensions, and summit communiques", async () => {
    db.collection("orgAmendments").insertOne.mockResolvedValue({ insertedId: new ObjectId() });
    db.collection("orgActionRecords").insertOne.mockResolvedValue({ insertedId: new ObjectId() });
    db.collection("orgCompliance").updateOne.mockResolvedValue({ modifiedCount: 1 });
    db.collection("orgSummits").insertOne.mockResolvedValue({ insertedId: new ObjectId() });

    const amend = await proposeOrgAmendment(db as unknown as Db, {
      organizationId: "UN",
      parentBallotId: "ballot-2",
      countryId: "BR",
      actorId: new ObjectId().toString(),
      actorName: "Brasilia Head",
      changeKind: "soften_to_talks",
      summary: "Replace sanctions language with a 24-turn ceasefire talk window.",
      currentTurn: 15,
    });
    expect(amend.ok).toBe(true);

    const suspend = await enactOrgEnforcementAction(db as unknown as Db, {
      organizationId: "NATO",
      kind: "suspend_member",
      proposedByCountry: "US",
      targetCountryId: "DE",
      title: "Dues & pledge non-compliance",
      rationale: "Repeatedly missed obligations.",
      actorId: new ObjectId().toString(),
      actorName: "Washington Head",
      currentTurn: 15,
    });
    expect(suspend.ok).toBe(true);
    expect(db.collection("orgCompliance").updateOne).toHaveBeenCalled();

    const summit = await hostOrgSummit(db as unknown as Db, {
      organizationId: "EU",
      hostCountry: "FR",
      theme: "security",
      title: "Paris Strategic Autonomy Summit",
      communique: "Members reaffirmed joint defense procurement and deterrence.",
      attendees: ["FR", "DE"],
      actorId: new ObjectId().toString(),
      actorName: "Paris Head",
      currentTurn: 16,
    });
    expect(summit.ok).toBe(true);
  });
});
