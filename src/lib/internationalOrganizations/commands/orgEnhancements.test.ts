import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";

const {
  createSystemNewsPostMock,
  logWireEventMock,
  isMemberMock,
  budgetMock,
  spendMock,
  proposeMock,
} = vi.hoisted(() => ({
  isMemberMock: vi.fn(),
  budgetMock: vi.fn(),
  spendMock: vi.fn(),
  proposeMock: vi.fn(),
  createSystemNewsPostMock: vi.fn(),
  logWireEventMock: vi.fn(),
}));

vi.mock("@/lib/news", () => ({
  createSystemNewsPost: (...args: unknown[]) => createSystemNewsPostMock(...args),
}));
vi.mock("@/lib/wireEvent", () => ({
  logWireEvent: (...args: unknown[]) => logWireEventMock(...args),
}));

vi.mock("../service", () => ({ isMember: isMemberMock }));
vi.mock("../orgHeadAgenda", () => ({
  resolveOrgProposalBudget: budgetMock,
  spendOrgProposalBudget: spendMock,
}));
vi.mock("./proposeLegislation", () => ({ proposeOrganizationLegislation: proposeMock }));

import {
  enactOrgEnforcementAction,
  hostOrgSummit,
  proposeOrgAmendment,
  recordOrgVoteSpeech,
  tableOrgVotedAction,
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

  it("records amendments and summit communiques", async () => {
    db.collection("orgAmendments").insertOne.mockResolvedValue({ insertedId: new ObjectId() });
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

  const action = {
    organizationId: "NATO",
    proposedByCountry: "US" as const,
    targetCountryId: "DE" as const,
    title: "Joint exercise Northern Shield",
    rationale: "Members train together in the north.",
    actorId: new ObjectId().toString(),
    actorName: "Washington Head",
    currentTurn: 15,
  };

  it("refuses a statement from a country outside the organisation", async () => {
    isMemberMock.mockResolvedValue(false);
    const res = await enactOrgEnforcementAction(db as unknown as Db, {
      ...action,
      kind: "joint_exercise",
    });
    expect(res.ok).toBe(false);
    expect(db.collection("orgActionRecords").insertOne).not.toHaveBeenCalled();
  });

  it("puts sanctions to the members and charges one proposal action", async () => {
    budgetMock.mockResolvedValue({ source: "country" });
    spendMock.mockResolvedValue({ ok: true, remaining: 0 });
    proposeMock.mockResolvedValue({ ok: true, legislationId: "vote-1" });
    const res = await tableOrgVotedAction(db as unknown as Db, {
      ...action,
      kind: "financial_sanctions",
    });
    expect(res).toEqual({ ok: true, legislationId: "vote-1" });
    expect(proposeMock.mock.calls[0][0].input).toMatchObject({
      type: "sanctions",
      targetCountryId: "DE",
      commodity: "all",
    });
    expect(spendMock).toHaveBeenCalledTimes(1);
  });

  it("tables nothing once the proposal actions are used up", async () => {
    budgetMock.mockResolvedValue({ source: null });
    const res = await tableOrgVotedAction(db as unknown as Db, { ...action, kind: "arms_embargo" });
    expect(res.ok).toBe(false);
    expect(proposeMock).not.toHaveBeenCalled();
  });
});
