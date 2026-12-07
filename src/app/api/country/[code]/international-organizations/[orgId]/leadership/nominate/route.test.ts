import { expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { getDb } from "@/lib/mongodb";
import { getHeadOfGovernmentCharacterIds } from "@/lib/api/headOfGovernment";
import { FOREIGN_AFFAIRS_POSITION_BY_COUNTRY } from "@/lib/constants/internationalOrganizations";
import { POST } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireAuthWithCharacter: vi.fn(async () => ({
    ok: true,
    user: { character: { _id: new ObjectId(), name: "Nominator" } },
  })),
}));
vi.mock("@/lib/api/requireForeignMinister", () => ({
  requireForeignMinister: vi.fn(async () => ({
    ok: true,
    auth: { characterId: new ObjectId(), characterName: "Nominator" },
  })),
}));
vi.mock("@/lib/api/rateLimit", () => ({ checkRateLimit: vi.fn(() => ({ ok: true })) }));
vi.mock("@/lib/api/headOfGovernment", () => ({ getHeadOfGovernmentCharacterIds: vi.fn() }));
vi.mock("@/lib/internationalOrganizations/orgMembership", () => ({
  isVotingMember: vi.fn(async () => true),
  votingMembers: vi.fn(async () => ["US", "UK"]),
}));
vi.mock("@/lib/internationalOrganizations/service", () => ({
  loadOrganizationDef: vi.fn(async () => ({})),
  recordOrgHistoryEvent: vi.fn(),
}));
vi.mock("@/lib/turn/currentTurn", () => ({ getCurrentTurn: vi.fn(async () => 10) }));
vi.mock("@/lib/internationalOrganizations/diplomaticActions", () => ({
  getDiplomaticActionsRemaining: vi.fn(async () => 1),
  spendDiplomaticAction: vi.fn(),
}));

it("batches both eligibility lookups and keeps voting member order", async () => {
  const db = createMockDb();
  vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  const candidateId = new ObjectId();
  db.collection("characters").findOne.mockResolvedValue({ name: "Candidate" });
  vi.mocked(getHeadOfGovernmentCharacterIds).mockResolvedValue(new Map([["US", candidateId]]));
  const cabinet = db.collection("cabinetMembers");
  cabinet.find.mockReturnValue({
    toArray: async () => [{ countryId: "UK", characterId: candidateId }],
  });

  const response = await POST(
    new Request("https://example.com/api/nominate", {
      method: "POST",
      body: JSON.stringify({ candidateCharacterId: candidateId.toHexString() }),
    }),
    { params: Promise.resolve({ code: "us", orgId: "test-org" }) }
  );

  expect(response.status).toBe(200);
  expect(cabinet.find).toHaveBeenCalledExactlyOnceWith(
    {
      $or: [
        { countryId: "US", positionId: FOREIGN_AFFAIRS_POSITION_BY_COUNTRY.US },
        { countryId: "UK", positionId: FOREIGN_AFFAIRS_POSITION_BY_COUNTRY.UK },
      ],
    },
    { projection: { countryId: 1, characterId: 1 } }
  );
  expect(cabinet.findOne).not.toHaveBeenCalled();
  expect(getHeadOfGovernmentCharacterIds).toHaveBeenCalledExactlyOnceWith(db, ["US", "UK"]);
  expect(
    db.collection("organizationLeadershipElections").insertOne
  ).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ candidateCharacterId: candidateId, candidateCountryId: "US" })
  );
});
