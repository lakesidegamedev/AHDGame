import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { POST } from "./route";
import { getDb } from "@/lib/mongodb";
import { requireAuthWithCharacter } from "@/lib/api/requireAuth";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuthWithCharacter: vi.fn() }));

const characterId = new ObjectId();
let fixture: ReturnType<typeof createTransactionalMemoryDb>;

function call(taxRate: number) {
  return POST(
    new Request("http://localhost/api/tax", { method: "POST", body: JSON.stringify({ taxRate }) }),
    { params: Promise.resolve({ code: "BR", id: "BR_ALL", partyId: "1" }) }
  );
}

beforeEach(async () => {
  vi.clearAllMocks();
  fixture = createTransactionalMemoryDb();
  vi.mocked(getDb).mockResolvedValue(fixture.db);
  vi.mocked(requireAuthWithCharacter).mockResolvedValue({
    ok: true,
    user: {
      userId: "tax-route-test",
      username: "chair",
      isAdmin: false,
      character: { _id: characterId, name: "Chair" },
      hasCharacter: true,
    },
  } as never);
  await fixture.memory
    .collection("states")
    .insertOne({ _id: "BR_ALL", countryId: "BR", name: "Brazil" });
  await fixture.memory
    .collection("politicalParties")
    .insertOne({ countryId: "BR", sequentialId: 1, name: "Party" });
});

describe("state party tax route", () => {
  it("updates a chapter stored under an older key instead of creating a second one", async () => {
    const chapters = fixture.memory.collection("statePartyOrg");
    await chapters.insertOne({
      _id: "legacy-key",
      countryId: "BR",
      stateId: "BR_ALL",
      partyId: "1",
      chairId: characterId,
      stateTaxRate: 0,
    });
    expect((await call(5)).status).toBe(200);
    const rows = await chapters.find({}).toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ _id: "legacy-key", stateTaxRate: 5 });
  });

  it("creates one chapter when none exists", async () => {
    await fixture.memory
      .collection("politicalParties")
      .updateOne({ countryId: "BR" }, { $set: { chairId: characterId } });
    expect((await call(5)).status).toBe(200);
    expect((await call(6)).status).toBe(200);
    const rows = await fixture.memory.collection("statePartyOrg").find({}).toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ _id: "BR_ALL_1", stateTaxRate: 6 });
  });
});
