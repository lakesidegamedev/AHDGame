import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { setParentAutoFund, type SetParentAutoFundInput } from "./setParentAutoFund";
import { canActOnCorporationAsParent } from "../authorization";

vi.mock("../authorization", () => ({
  canActOnCorporationAsParent: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/lib/corporations/reservedCorporateHoldings", () => ({
  resolveControllingCorporateParent: vi.fn(async () => ({
    corporationId: new ObjectId("000000000000000000000001"),
  })),
}));

const subId = new ObjectId("000000000000000000000002");
const userId = new ObjectId();

function world() {
  const memory = createInMemoryDb();
  memory.seed("corporations", [{ _id: subId, name: "Subsidiary" }]);
  return memory;
}

const input = (over: Record<string, unknown> = {}) =>
  ({
    sub: { _id: subId } as never,
    callerUserId: userId,
    enabled: true,
    mode: "fixed",
    fixedAmount: 500,
    now: new Date("2027-01-02"),
    ...over,
  }) as unknown as SetParentAutoFundInput;

const stored = (memory: ReturnType<typeof world>) =>
  memory.collection("corporations").docs[0].parentAutoFund;

beforeEach(() => {
  vi.mocked(canActOnCorporationAsParent).mockResolvedValue(true);
});

describe("setParentAutoFund", () => {
  it("stores a valid fixed rule from the controlling parent", async () => {
    const memory = world();
    const result = await setParentAutoFund(memory as unknown as Db, input());
    expect(result.ok).toBe(true);
    expect(stored(memory)).toMatchObject({
      setByCorpId: new ObjectId("000000000000000000000001"),
      enabled: true,
      mode: "fixed",
      fixedAmount: 500,
    });
  });

  it("clamps a profit share into 0-100 and stores keep-out-of-debt", async () => {
    const memory = world();
    const result = await setParentAutoFund(
      memory as unknown as Db,
      input({
        mode: "profitShare",
        fixedAmount: undefined,
        profitSharePct: 150,
        keepOutOfDebt: true,
      })
    );
    expect(result.ok).toBe(true);
    expect(stored(memory)).toMatchObject({
      mode: "profitShare",
      profitSharePct: 100,
      keepOutOfDebt: true,
    });
  });

  it.each([0, -5, 0.5, NaN, Infinity])("rejects invalid fixed amount %s", async (amount) => {
    const memory = world();
    const result = await setParentAutoFund(memory as unknown as Db, input({ fixedAmount: amount }));
    expect(result.ok).toBe(false);
    expect(stored(memory)).toBeUndefined();
  });

  it("rejects an enabled profit share without a percentage", async () => {
    const memory = world();
    const result = await setParentAutoFund(
      memory as unknown as Db,
      input({ mode: "profitShare", fixedAmount: undefined, profitSharePct: undefined })
    );
    expect(result.ok).toBe(false);
    expect(stored(memory)).toBeUndefined();
  });

  it("stores a disabled rule without requiring an amount", async () => {
    const memory = world();
    const result = await setParentAutoFund(
      memory as unknown as Db,
      input({ enabled: false, fixedAmount: undefined })
    );
    expect(result.ok).toBe(true);
    expect(stored(memory)).toMatchObject({ enabled: false, mode: "fixed" });
  });

  it("refuses callers who are not the controlling parent's CEO", async () => {
    vi.mocked(canActOnCorporationAsParent).mockResolvedValueOnce(false);
    const memory = world();
    const result = await setParentAutoFund(memory as unknown as Db, input());
    expect(result.ok).toBe(false);
    expect((result as { status?: number }).status).toBe(403);
    expect(stored(memory)).toBeUndefined();
  });
});
