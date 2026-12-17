import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import {
  getRegionalExecutiveOfficeKey,
  getSubNationalLegislatureKey,
} from "@/lib/constants/countries";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { getDb } from "@/lib/mongodb";
import { DEFAULT_MAX_BODY_BYTES } from "@/lib/api/validate";
import { REDISTRICT_AUTHORITY_LAW, REDISTRICT_FAIRNESS_LAW } from "@/lib/redistricting/caps";
import { processStateBillTimers } from "@/lib/turn/billLifecycle/regionalEngine";
import { POST } from "./route";

const { userId, characterId } = vi.hoisted(() => ({
  userId: "700000000000000000000001",
  characterId: "700000000000000000000002",
}));
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireHumanSessionWithCharacter: vi.fn(async () => ({
    ok: true,
    user: { userId, character: { _id: new ObjectId(characterId), name: "Governor" } },
  })),
}));

describe("redistrict writes", () => {
  let memory: ReturnType<typeof createTransactionalMemoryDb>["memory"];
  const ids = ["US_CA_1", "US_CA_2"];
  const before = [
    { left: 7, right: 7, grey: 2 },
    { left: 6, right: 8, grey: 2 },
  ];
  const proposed = [...before].reverse();
  const updatedAt = new Date("2000-01-01T00:00:00Z");
  const originalMap = ids.map((_id, index) => ({
    _id,
    index: index + 1,
    countryId: "US",
    stateId: "CA",
    squares: before[index],
    lastRedrawnCensus: null,
    updatedAt,
  }));

  beforeEach(async () => {
    vi.clearAllMocks();
    const fixture = createTransactionalMemoryDb();
    memory = fixture.memory;
    vi.mocked(getDb).mockResolvedValue(fixture.db);
    await memory.collection("users").insertOne({ _id: new ObjectId(userId), role: "admin" });
    await memory.collection("gameState").insertOne({
      _id: "current",
      currentYear: 2000,
      lastCensusYear: 1990,
      currentTurn: 10,
      preset: "1991-default",
    });
    await memory.collection("congressionalDistricts").insertMany(originalMap);
    await memory.collection("statePolicies").insertMany([
      { stateId: "CA", legislationTypeId: REDISTRICT_AUTHORITY_LAW, policyOptionIndex: 2 },
      { stateId: "CA", legislationTypeId: REDISTRICT_FAIRNESS_LAW, policyOptionIndex: 2 },
    ]);
  });

  function redraw(districts = proposed) {
    return POST(
      new Request("https://example.com/api/redistrict", {
        method: "POST",
        body: JSON.stringify({ districts }),
      }),
      { params: Promise.resolve({ code: "us", id: "ca" }) }
    );
  }

  it("claims each district in order before recording the admin override", async () => {
    const districts = memory.collection("congressionalDistricts");
    const ledger = memory.collection("redistrictLedger");
    const claim = vi.spyOn(districts, "bulkWrite");
    const insert = vi.spyOn(ledger, "insertOne");

    expect((await redraw()).status).toBe(200);
    expect(claim).toHaveBeenCalledExactlyOnceWith(
      originalMap.map((district) => ({
        updateOne: {
          filter: {
            _id: district._id,
            countryId: "US",
            stateId: "CA",
            index: district.index,
            "squares.left": district.squares.left,
            "squares.right": district.squares.right,
            "squares.grey": district.squares.grey,
            lastRedrawnCensus: null,
            updatedAt,
          },
          update: {
            $set: {
              squares: proposed[district.index - 1],
              netLean: proposed[district.index - 1].right - proposed[district.index - 1].left,
              greyShare: proposed[district.index - 1].grey / 16,
              source: "redraw",
              lastRedrawnCensus: 2000,
              updatedAt: expect.any(Date),
            },
            $unset: { pendingRedistrictBillId: "" },
          },
        },
      })),
      { ordered: true, session: expect.anything() }
    );
    expect(insert).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        before,
        after: proposed,
        censusYear: 2000,
        actorCharacterId: new ObjectId(characterId),
        actorParty: "admin",
      }),
      { session: expect.anything() }
    );
    expect(claim).toHaveBeenCalledBefore(insert);
  });

  async function allowGovernorSubmission() {
    await memory
      .collection("users")
      .updateOne({ _id: new ObjectId(userId) }, { $set: { role: "player" } });
    await memory
      .collection("gameState")
      .updateOne({ _id: "current" }, { $set: { lastCensusYear: 2000 } });
    await memory.collection("electedOfficials").insertMany([
      {
        officeType: getRegionalExecutiveOfficeKey("US"),
        countryId: "US",
        state: "CA",
        party: "1",
        characterId: new ObjectId(characterId),
      },
      {
        officeType: getSubNationalLegislatureKey("US"),
        countryId: "US",
        state: "CA",
        party: "2",
      },
    ]);
  }

  it("allows a minority governor to submit once and adopts the map only after a majority vote", async () => {
    await allowGovernorSubmission();
    const results = await Promise.all([redraw(), redraw()]);
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    const bills = memory.collection("stateBills");
    const { billId } = await results.find((result) => result.status === 201)!.json();
    const _id = new ObjectId(billId);
    expect(await bills.findOne({ _id })).toMatchObject({
      status: "active",
      votingEndsOnTurn: 34,
      sponsorParty: "1",
      redistricting: { proposed, before, censusYear: 2000 },
    });
    const ledger = memory.collection("redistrictLedger");
    expect(await ledger.countDocuments({})).toBe(0);
    expect(
      memory.collection("congressionalDistricts").docs.map((district) => district.squares)
    ).toEqual(before);

    await bills.updateOne({ _id }, { $set: { votesFor: 4, votesAgainst: 3 } });
    await memory
      .collection("gameState")
      .updateOne({ _id: "current" }, { $set: { currentTurn: 34 } });
    await processStateBillTimers(new Date());

    expect(await bills.findOne({ _id })).toMatchObject({
      status: "enacted",
      redistricting: { outcome: "enacted" },
    });
    expect(await ledger.countDocuments({})).toBe(1);
    expect(await ledger.findOne({})).toMatchObject({ censusYear: 2000, actorParty: "1" });
    expect(
      memory.collection("congressionalDistricts").docs.map((district) => district.squares)
    ).toEqual(proposed);
    expect((await redraw()).status).toBe(409);
  });

  it.each(["rejected", "map_illegal"] as const)(
    "releases the map after an unsuccessful vote: %s",
    async (outcome) => {
      await allowGovernorSubmission();
      const { billId } = await (await redraw()).json();
      const _id = new ObjectId(billId);
      const bills = memory.collection("stateBills");
      await bills.updateOne(
        { _id },
        { $set: { votesFor: 2, votesAgainst: outcome === "rejected" ? 2 : 1 } }
      );
      await memory
        .collection("gameState")
        .updateOne({ _id: "current" }, { $set: { currentTurn: 34 } });
      if (outcome === "map_illegal") {
        await memory
          .collection("statePolicies")
          .updateOne(
            { legislationTypeId: REDISTRICT_AUTHORITY_LAW },
            { $set: { policyOptionIndex: 1 } }
          );
      }
      await processStateBillTimers(new Date());
      expect(await bills.findOne({ _id })).toMatchObject({
        status: "failed",
        redistricting: { outcome },
      });
      expect(memory.collection("congressionalDistricts").docs).toEqual(originalMap);
      expect(await memory.collection("redistrictLedger").countDocuments({})).toBe(0);
      if (outcome === "rejected") expect((await redraw()).status).toBe(201);
    }
  );

  it.each([{ lastRedrawnCensus: 2000 }, { squares: { left: 8, right: 6, grey: 2 } }])(
    "returns a conflict and aborts a partial claim when the map changes",
    async (change) => {
      const districts = memory.collection("congressionalDistricts");
      const bulkWrite = districts.bulkWrite.bind(districts);
      vi.spyOn(districts, "bulkWrite").mockImplementationOnce(async (ops) => {
        await districts.updateOne({ _id: ids[1] }, { $set: change });
        return bulkWrite(ops);
      });

      expect((await redraw()).status).toBe(409);
      expect(districts.docs).toEqual(originalMap);
      expect(await memory.collection("redistrictLedger").countDocuments({})).toBe(0);
    }
  );

  it("rolls back the updated map when the ledger insert fails", async () => {
    const districts = memory.collection("congressionalDistricts");
    vi.spyOn(memory.collection("redistrictLedger"), "insertOne").mockImplementationOnce(
      async () => {
        expect(districts.docs.map((district) => district.squares)).toEqual(proposed);
        throw new Error("Ledger write failed");
      }
    );
    expect((await redraw()).status).toBe(500);
    expect(districts.docs).toEqual(originalMap);
    expect(await memory.collection("redistrictLedger").countDocuments({})).toBe(0);
  });

  it("rejects a map that changes the statewide square totals", async () => {
    const response = await redraw([before[0], before[0]]);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "Illegal map",
      violations: expect.arrayContaining([expect.stringContaining("does not conserve")]),
    });
    expect(memory.collection("congressionalDistricts").docs).toEqual(originalMap);
  });

  it("rejects a redraw body above the byte cap before accessing the database", async () => {
    const response = await POST(
      new Request("https://example.com/api/redistrict", {
        method: "POST",
        body: JSON.stringify({
          districts: proposed,
          padding: "é".repeat(DEFAULT_MAX_BODY_BYTES / 2),
        }),
      }),
      { params: Promise.resolve({ code: "us", id: "ca" }) }
    );
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ error: "Request body too large" });
    expect(getDb).not.toHaveBeenCalled();
  });
});
