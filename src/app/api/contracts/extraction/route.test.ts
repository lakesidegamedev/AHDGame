import { beforeEach, expect, it, vi } from "vitest";
import { requireAdmin } from "@/lib/api/requireAdmin";
import { getDb } from "@/lib/mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { POST } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAdmin", () => ({ requireAdmin: vi.fn() }));

beforeEach(() => {
  vi.mocked(requireAdmin).mockResolvedValue({ ok: true } as never);
});

function setup() {
  const f = createTransactionalMemoryDb();
  f.memory.seed("gameState", [{ _id: "current", currentTurn: 10 }]);
  vi.mocked(getDb).mockResolvedValue(f.db);
  const grant = (countryId: "CN" | "DE", share: number) =>
    POST(
      new Request("http://localhost/api/contracts/extraction", {
        method: "POST",
        body: JSON.stringify({
          stateId: "HB",
          countryId,
          corporationId: "a".repeat(24),
          resource: "coal",
          share,
          grantedBy: countryId,
          grantedByLevel: "national",
        }),
      })
    );
  return { ...f, grant };
}

it("tracks allocations separately for matching state codes in different countries", async () => {
  const f = setup();
  expect((await f.grant("CN", 0.8)).status).toBe(200);
  expect((await f.grant("DE", 0.8)).status).toBe(200);
  expect((await f.grant("CN", 0.3)).status).toBe(409);
  expect(f.memory.collection("extractionContracts").docs).toHaveLength(2);
});

it("serializes concurrent grants through the economic fence before allocating capacity", async () => {
  const f = setup();
  const results = await Promise.all([f.grant("CN", 0.6), f.grant("CN", 0.6)]);
  expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
  expect(await results.find((result) => result.status === 409)?.json()).toMatchObject({
    overAllocated: true,
    needsConfirmation: true,
  });
  const contracts = f.memory.collection("extractionContracts").docs;
  expect(contracts).toHaveLength(1);
  expect(contracts[0]).toMatchObject({
    share: 0.6,
    countryId: "CN",
    stateId: "HB",
    resource: "coal",
  });
  expect(f.memory.collection("gameState").docs[0].economicCommandRevision).toBe(1);
});
