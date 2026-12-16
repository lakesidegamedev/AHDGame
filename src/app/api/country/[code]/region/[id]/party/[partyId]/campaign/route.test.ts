import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { POST } from "./route";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { DEFAULT_MAX_BODY_BYTES } from "@/lib/api/validate";
import { campaignCanadianRiding } from "@/lib/countries/ca/campaignRiding";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuthWithCharacter: vi.fn() }));
vi.mock("@/lib/countries/ca/campaignRiding", async (original) => ({
  ...(await original<typeof import("@/lib/countries/ca/campaignRiding")>()),
  campaignCanadianRiding: vi.fn(),
}));

function call(body: unknown, country = "CA", region = "CA_ON") {
  return POST(
    new Request("http://localhost/api/campaign", { method: "POST", body: JSON.stringify(body) }),
    { params: Promise.resolve({ code: country, id: region, partyId: "1" }) }
  );
}
const body = {
  electionId: new ObjectId().toHexString(),
  districtIndex: 35001,
  ridingId: "CA-FED-2023-35001",
  planVersion: "2023",
};
const characterId = new ObjectId();
const electionId = new ObjectId();
const stateOrgId = "TX_1";
let fixture: ReturnType<typeof createTransactionalMemoryDb>;

beforeEach(() => {
  vi.clearAllMocks();
  fixture = createTransactionalMemoryDb();
  vi.mocked(getDb).mockResolvedValue(fixture.db);
  vi.mocked(requireAuthWithCharacter).mockResolvedValue({
    ok: true,
    user: { character: { _id: characterId }, hasCharacter: true },
  } as never);
});

describe("Canadian riding Campaign Here route", () => {
  beforeEach(async () => {
    await fixture.memory.collection("politicalParties").insertOne({
      countryId: "CA",
      sequentialId: 1,
      chairId: characterId,
    });
    vi.mocked(campaignCanadianRiding).mockResolvedValue({
      ok: true,
      boost: 2.5,
      psCost: 2,
      efficiency: 1,
    });
  });
  it("uses the Canadian command with a country-qualified province and versioned target", async () => {
    expect((await call(body)).status).toBe(200);
    expect(campaignCanadianRiding).toHaveBeenCalledWith(
      fixture.db,
      expect.objectContaining({
        stateId: "CA_ON",
        partyId: "1",
        districtIndex: 35001,
        ridingId: body.ridingId,
        planVersion: "2023",
      })
    );
  });
  it("requires versioned target data and never lets an ordinary member spend party strength", async () => {
    expect((await call({ districtIndex: 35001 })).status).toBe(400);
    await fixture.memory
      .collection("politicalParties")
      .updateOne({ countryId: "CA" }, { $unset: { chairId: "" } });
    expect((await call(body)).status).toBe(403);
    expect(campaignCanadianRiding).not.toHaveBeenCalled();
  });
  it("rejects invalid request bodies before running the command", async () => {
    const response = await call({ ...body, districtIndex: -1 });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "Invalid body" });
    expect(campaignCanadianRiding).not.toHaveBeenCalled();
  });

  it("rejects a campaign body above the byte cap before accessing the database", async () => {
    const response = await call({ ...body, padding: "é".repeat(DEFAULT_MAX_BODY_BYTES / 2) });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: "Request body too large" });
    expect(getDb).not.toHaveBeenCalled();
  });
});

describe("district campaign transaction", () => {
  beforeEach(async () => {
    const { memory } = fixture;
    await memory.collection("politicalParties").insertOne({
      countryId: "US",
      sequentialId: 1,
    });
    await memory.collection("statePartyOrg").insertOne({
      _id: stateOrgId,
      countryId: "US",
      stateId: "TX",
      partyId: "1",
      campaignerId: characterId,
      politicalStrength: 20,
    });
    await memory.collection("elections").insertOne({
      _id: electionId,
      countryId: "US",
      state: "TX",
      electionType: "house",
      status: "upcoming",
      districtCampaignBoosts: { "1": { "1": 6 } },
    });
    await memory.collection("congressionalDistricts").insertOne({
      _id: "US_TX_1",
      countryId: "US",
      stateId: "TX",
      index: 1,
    });
    await memory.collection("gameState").insertOne({ _id: "current", currentTurn: 25 });
  });

  function campaign() {
    return call({ districtIndex: 1 }, "US", "TX");
  }

  async function expectSpendRolledBack() {
    const { memory } = fixture;
    expect(await memory.collection("statePartyOrg").findOne({ _id: stateOrgId })).toMatchObject({
      politicalStrength: 20,
    });
    expect(await memory.collection("partyStrengthPressure").countDocuments({})).toBe(0);
    expect(await memory.collection("partyPoliticalStrengthLedger").countDocuments({})).toBe(0);
    expect(await memory.collection("elections").findOne({ _id: electionId })).toMatchObject({
      districtCampaignBoosts: { "1": { "1": 6 } },
    });
  }

  it("commits an active candidate's capped boost with the debit, pressure and ledger", async () => {
    const { memory } = fixture;
    await memory.collection("electionCandidates").insertOne({
      electionId,
      characterId,
      status: "active",
    });
    const response = await campaign();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, boost: 7.5, psCost: 2, efficiency: 1 });
    expect(await memory.collection("elections").findOne({ _id: electionId })).toMatchObject({
      districtCampaignBoosts: { "1": { "1": 7.5 } },
    });
    expect(await memory.collection("statePartyOrg").findOne({ _id: stateOrgId })).toMatchObject({
      politicalStrength: 18,
    });
    expect(await memory.collection("partyStrengthPressure").findOne({})).toMatchObject({
      lastUpdatedTurn: 25,
      value: expect.any(Number),
    });
    expect(await memory.collection("partyPoliticalStrengthLedger").findOne({})).toMatchObject({
      turn: 25,
      delta: -2,
      value: 18,
      action: "campaign-here",
    });
  });

  it("rolls back the debit, pressure and ledger when the boost write fails", async () => {
    const { memory } = fixture;
    vi.spyOn(memory.collection("elections"), "updateOne").mockRejectedValueOnce(
      new Error("Boost write failed")
    );
    expect((await campaign()).status).toBe(500);
    await expectSpendRolledBack();
  });

  it("returns a conflict and rolls back when the race no longer matches the open filter", async () => {
    const elections = fixture.memory.collection("elections");
    const updateOne = elections.updateOne.bind(elections);
    vi.spyOn(elections, "updateOne").mockImplementationOnce(async (filter, update, options) => {
      await updateOne({ _id: electionId }, { $set: { status: "completed" } });
      return updateOne(filter, update, options);
    });

    const response = await campaign();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "Race is no longer open" });
    await expectSpendRolledBack();
  });
});
