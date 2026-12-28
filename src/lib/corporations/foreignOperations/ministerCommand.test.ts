import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { TRADE_MINISTER_POSITION_BY_COUNTRY } from "@/lib/constants/internationalOrganizations";
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporationsClient";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";
import { spendMinisterialAction } from "@/lib/cabinet/ministerialActionPool";
import {
  listForeignOperationPolicies,
  setForeignOperationPolicyByMinister,
} from "./ministerCommand";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuthWithCharacter: vi.fn() }));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: () => ({ ok: true }),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/cabinet/ministerialActionPool", () => ({ spendMinisterialAction: vi.fn() }));
const actor = new ObjectId();
const company = new ObjectId();
const seat = TRADE_MINISTER_POSITION_BY_COUNTRY.US!;
const request = (enabled = true, extra: Record<string, unknown> = {}) =>
  new Request("http://localhost/policy", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      hostCountryId: "US",
      corporationId: company.toString(),
      sectorType: "energy",
      enabled,
      ...extra,
    }),
  });
let world: ReturnType<typeof createTransactionalMemoryDb>;
beforeEach(() => {
  vi.clearAllMocks();
  world = createTransactionalMemoryDb();
  world.memory.seed("gameState", [{ _id: "current", currentTurn: 10 }]);
  world.memory.seed("corporations", [{ _id: company, countryId: "UK" }]);
  world.memory.seed("cabinetMembers", [
    {
      _id: new ObjectId(),
      countryId: "US",
      positionId: seat,
      characterId: actor,
      updatedAt: new Date(0),
    },
  ]);
  vi.mocked(getDb).mockResolvedValue(world.db);
  vi.mocked(requireAuthWithCharacter).mockResolvedValue({
    ok: true,
    user: { character: { _id: actor, name: "Minister" } },
  } as never);
  vi.mocked(spendMinisterialAction).mockResolvedValue({ ok: true, remaining: 1, spentDay: "day" });
});

describe("minister policy command", () => {
  it("charges once for a new policy and not for retries or lifting", async () => {
    expect((await setForeignOperationPolicyByMinister(request())).status).toBe(200);
    expect((await setForeignOperationPolicyByMinister(request())).status).toBe(200);
    expect(spendMinisterialAction).toHaveBeenCalledOnce();
    expect(world.memory.collection("foreignOperationsRestrictions").docs).toHaveLength(1);
    expect(world.memory.collection("foreignOperationsRestrictions").docs[0]).not.toHaveProperty(
      "expiresTurn"
    );
    expect((await setForeignOperationPolicyByMinister(request(false))).status).toBe(200);
    expect(spendMinisterialAction).toHaveBeenCalledOnce();
    expect(world.memory.collection("foreignOperationsRestrictions").docs).toHaveLength(0);
  });
  it("lists standing policies for the requested host", async () => {
    expect((await setForeignOperationPolicyByMinister(request())).status).toBe(200);
    const response = await listForeignOperationPolicies(
      new Request("http://localhost/policy?country=US")
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      results: [{ corporationId: company.toString(), sectorType: "energy" }],
    });
    const other = await listForeignOperationPolicies(
      new Request("http://localhost/policy?country=UK")
    );
    expect(await other.json()).toEqual({ results: [] });
  });

  it("rolls back the policy when the minister has no action remaining", async () => {
    vi.mocked(spendMinisterialAction).mockResolvedValue({ ok: false, remaining: 0 });
    expect((await setForeignOperationPolicyByMinister(request())).status).toBe(400);
    expect(world.memory.collection("foreignOperationsRestrictions").docs).toHaveLength(0);
  });
  it("rejects a character who does not hold the trade seat", async () => {
    await world.db
      .collection("cabinetMembers")
      .updateOne({ countryId: "US", positionId: seat }, { $set: { characterId: new ObjectId() } });
    expect((await setForeignOperationPolicyByMinister(request())).status).toBe(403);
    expect(world.memory.collection("foreignOperationsRestrictions").docs).toHaveLength(0);
  });

  describe("licence orders", () => {
    const orders = () => world.memory.collection("foreignOperationsRestrictions").docs;
    beforeEach(() => {
      world.memory.seed("characters", [{ _id: actor, infamy: 10 }]);
    });
    const infamy = () => world.memory.collection("characters").docs[0].infamy;

    it("suspends a licence and judges an unsupported reason as commercial", async () => {
      const response = await setForeignOperationPolicyByMinister(
        request(true, { action: "suspend", justification: "national_security" })
      );
      expect(await response.json()).toMatchObject({
        changed: true,
        infamy: 6,
        justification: "commercial",
      });
      expect(infamy()).toBe(16);
      expect(orders()[0]).toMatchObject({ action: "suspend", createdTurn: 10, expiresTurn: 35 });
      expect(world.memory.collection("newsPosts").docs).toHaveLength(1);
    });

    it("bans every industry in one order when the countries are at war", async () => {
      world.memory.seed("conflicts", [
        {
          _id: "war",
          status: "active",
          sideA: { countries: ["US"] },
          sideB: { countries: ["UK"] },
        },
      ]);
      const response = await setForeignOperationPolicyByMinister(
        request(true, {
          action: "revoke",
          justification: "national_security",
          sectorType: "all",
        })
      );
      expect(await response.json()).toMatchObject({
        infamy: 1,
        justification: "national_security",
      });
      expect(orders()).toHaveLength(OPERATING_SECTOR_TYPES.length);
      expect(spendMinisterialAction).toHaveBeenCalledOnce();
      expect(infamy()).toBe(11);
    });

    it("does not let a weaker order replace a standing one", async () => {
      await setForeignOperationPolicyByMinister(
        request(true, { action: "revoke", justification: "commercial" })
      );
      const weaker = await setForeignOperationPolicyByMinister(request());
      expect(await weaker.json()).toMatchObject({ changed: false, infamy: 0 });
      expect(orders()[0]).toMatchObject({ action: "revoke" });
    });

    it("needs a reason to touch running sites", async () => {
      const response = await setForeignOperationPolicyByMinister(
        request(true, { action: "suspend" })
      );
      expect(response.status).toBe(400);
      expect(orders()).toHaveLength(0);
    });
  });
});
