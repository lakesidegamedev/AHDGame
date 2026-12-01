import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { TRADE_MINISTER_POSITION_BY_COUNTRY } from "@/lib/constants/internationalOrganizations";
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
const request = (enabled = true) =>
  new Request("http://localhost/policy", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      hostCountryId: "US",
      corporationId: company.toString(),
      sectorType: "energy",
      enabled,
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
});
