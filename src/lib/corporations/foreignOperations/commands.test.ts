import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { boundSession } from "@/lib/db/sessionDb";
import { fenceEconomicTurn } from "@/lib/api/withAtomicEconomicCommand";
import { setForeignOperationPolicy } from "./commands";

vi.mock("@/lib/db/sessionDb", () => ({ boundSession: vi.fn() }));
vi.mock("@/lib/api/withAtomicEconomicCommand", () => ({ fenceEconomicTurn: vi.fn() }));
const company = new ObjectId();
const actor = new ObjectId();
let db: ReturnType<typeof createInMemoryDb>;
const input = {
  hostCountryId: "US" as const,
  sectorType: "energy" as const,
  corporationId: company,
  actorId: actor,
  enabled: true,
};
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(boundSession).mockReturnValue({} as never);
  vi.mocked(fenceEconomicTurn).mockResolvedValue(null);
  db = createInMemoryDb();
  db.seed("gameState", [{ _id: "current", currentTurn: 10 }]);
  db.seed("corporations", [{ _id: company, countryId: "UK" }]);
});
const run = (overrides: Partial<typeof input> & { durationTurns?: number } = {}) =>
  setForeignOperationPolicy(db as unknown as Db, { ...input, ...overrides });

describe("foreign operation policy mutation", () => {
  it("creates, deduplicates and removes a policy under the economic fence", async () => {
    expect(await run({ durationTurns: 4 })).toMatchObject({ ok: true, changed: true });
    expect(db.collection("foreignOperationsRestrictions").docs[0]).toMatchObject({
      createdTurn: 10,
      expiresTurn: 14,
      corporationId: company,
    });
    expect(await run({ durationTurns: 4 })).toEqual({ ok: true, changed: false });
    expect(await run({ enabled: false })).toEqual({ ok: true, changed: true });
    expect(await run({ enabled: false })).toEqual({ ok: true, changed: false });
    expect(fenceEconomicTurn).toHaveBeenCalledTimes(4);
  });
  it("allows an expired policy to be created again", async () => {
    expect(await run({ durationTurns: 4 })).toMatchObject({ ok: true, changed: true });
    await db.collection("gameState").updateOne({ _id: "current" }, { $set: { currentTurn: 14 } });
    expect(await run({ durationTurns: 2 })).toMatchObject({ ok: true, changed: true });
    expect(db.collection("foreignOperationsRestrictions").docs).toHaveLength(1);
    expect(db.collection("foreignOperationsRestrictions").docs[0]).toMatchObject({
      createdTurn: 14,
      expiresTurn: 16,
    });
  });

  it("refuses domestic or missing targets and invalid durations", async () => {
    await db.collection("corporations").updateOne({ _id: company }, { $set: { countryId: "US" } });
    expect(await run()).toMatchObject({ ok: false, status: 400 });
    expect(await run({ corporationId: new ObjectId() })).toMatchObject({ ok: false, status: 404 });
    await db.collection("corporations").updateOne({ _id: company }, { $set: { countryId: "UK" } });
    expect(await run({ durationTurns: 0 })).toMatchObject({ ok: false, status: 400 });
    expect(db.collection("foreignOperationsRestrictions").docs).toHaveLength(0);
  });
  it("refuses to mutate when the turn fence is unavailable", async () => {
    vi.mocked(fenceEconomicTurn).mockResolvedValue({ ok: false, status: 409, error: "busy" });
    expect(await run()).toMatchObject({ ok: false, status: 409 });
    expect(db.collection("foreignOperationsRestrictions").docs).toHaveLength(0);
  });
});
