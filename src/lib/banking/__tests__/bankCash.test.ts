import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb, type InMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { BankCharter } from "@/lib/db/types/bank";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn(), recordAuditBulk: vi.fn() }));
import {
  getCashReserves,
  injectBankCapital,
  maybeAutoUpstreamBankProfit,
  requiredReserves,
  upstreamBankCash,
  upstreamCapacity,
} from "../bankCash";

function charter(over: Partial<BankCharter> = {}): BankCharter {
  return {
    type: "retail",
    status: "active",
    currency: "USD",
    charteredTurn: 1,
    postedCapital: 100_000,
    cashReserves: 500_000,
    depositOffset: 0,
    lendingOffset: 0,
    totalDeposits: 1_000_000,
    // Cash-backed household book. Player pointer deposits live in totalDeposits
    // but never credited cashReserves; equity and the reserve floor key off this.
    npcDeposits: 1_000_000,
    // 500k cash + 800k loans - 1M cash-backed deposits = 200k equity: enough that
    // the reserve requirement, not equity, is the binding ceiling on the default
    // fixture. Equity-bound cases set their own numbers.
    totalLoans: 800_000,
    capitalStanding: "adequate",
    ...over,
  } as BankCharter;
}

describe("reserve arithmetic", () => {
  it("treats a charter written before the ring-fence as holding nothing", () => {
    expect(getCashReserves(charter({ cashReserves: undefined }))).toBe(0);
    expect(getCashReserves(undefined)).toBe(0);
    expect(getCashReserves(charter({ cashReserves: Number.NaN }))).toBe(0);
  });

  it("requires the ratio against cash-backed deposits", () => {
    expect(requiredReserves(charter(), 0.2)).toBe(200_000);
    expect(requiredReserves(charter({ npcDeposits: 0, totalDeposits: 0 }), 0.2)).toBe(0);
  });

  it("offers only the surplus over the requirement", () => {
    // 500k held, 200k required; 2M of loans leaves equity far above the capital kept.
    expect(upstreamCapacity(charter({ totalLoans: 2_000_000 }), 0.2)).toBe(300_000);
  });

  it("offers nothing when the whole balance is required", () => {
    expect(upstreamCapacity(charter({ cashReserves: 150_000 }), 0.2)).toBe(0);
  });

  it("offers nothing from a bank the supervisor has not cleared", () => {
    // The same rule the prop desk answers to. A bank that cannot survive the
    // published shock does not get to pay its owner in the meantime.
    expect(upstreamCapacity(charter({ capitalStanding: "stressed" }), 0.2)).toBe(0);
    expect(upstreamCapacity(charter({ capitalStanding: "undercapitalized" }), 0.2)).toBe(0);
  });

  it("caps the payout at book equity, not just the reserve surplus", () => {
    // Reserves sit well above the 20% requirement, but the deposits they back
    // are not the owner's money. Equity = 500k cash + 100k loans - 1M deposits
    // = -400k, so nothing may be upstreamed even though 300k looks 'surplus'.
    expect(upstreamCapacity(charter({ totalLoans: 100_000 }), 0.2)).toBe(0);
    // With loans covering more of the deposit liability the owner has real
    // equity: 500k + 850k - 1M = 350k. The bank keeps the capital that clears the
    // stress test on its 850k of loans (127.5k loss + 6% of 722.5k = 170.85k), so
    // 179.15k may leave, inside the 300k reserve surplus.
    expect(upstreamCapacity(charter({ totalLoans: 850_000 }), 0.2)).toBe(179_150);
    // 500k + 700k - 1M = 200k of equity, 140.7k of it kept: 59.3k.
    expect(upstreamCapacity(charter({ totalLoans: 700_000 }), 0.2)).toBeCloseTo(59_300, 6);
    // Equity with ample loans: the reserve surplus binds again.
    expect(upstreamCapacity(charter({ totalLoans: 2_000_000 }), 0.2)).toBe(300_000);
  });

  it("counts borrowed cash as a liability, not distributable capital", () => {
    // A bank that drew emergency liquidity holds the cash but owes it back;
    // upstreaming it would hand the owner the central bank's money. 500k cash +
    // 800k loans - (1M deposits + 300k window) = 0 equity.
    expect(upstreamCapacity(charter({ discountWindowDebt: 300_000 }), 0.2)).toBe(0);
    expect(upstreamCapacity(charter({ interbankDebt: 300_000 }), 0.2)).toBe(0);
    expect(upstreamCapacity(charter({ cbMarginDebt: 300_000 }), 0.2)).toBe(0);
  });

  it("blocks extraction from an NPC-deposit-inflated reserve base (ticket #1088)", () => {
    // The Hagemeyer case: a days-old retail bank handed a ~1.3B NPC deposit
    // base, ~1.02B reserves, 124M loans. Reserve surplus looks like hundreds of
    // millions, but book equity is negative, so none of it is the owner's.
    const hagemeyer = charter({
      cashReserves: 1_020_159_685,
      npcDeposits: 1_303_882_142,
      totalDeposits: 1_303_882_142,
      totalLoans: 124_295_401,
    });
    expect(upstreamCapacity(hagemeyer, 0.1)).toBe(0);
  });

  it("does not treat player pointer deposits as cash liabilities (ticket #1111)", () => {
    // Hunt Oil: $20M vault, ~$27k NPC deposits, ~$55M player savings pointers,
    // almost no loans. Pointers never credited cashReserves, so they must not
    // inflate the reserve floor or wipe book equity. Live console showed
    // "Held vs deposits $11.01M" / "Free to withdraw $0" / ceiling $0 while
    // run-risk required only $5,475 against the cash-backed book.
    const hunt = charter({
      cashReserves: 20_000_000,
      npcDeposits: 27_375,
      totalDeposits: 55_050_000,
      totalLoans: 17_100,
    });
    expect(requiredReserves(hunt, 0.2)).toBeCloseTo(5_475, 5);
    expect(upstreamCapacity(hunt, 0.2)).toBeGreaterThan(19_000_000);
  });
});

describe("injectBankCapital and upstreamBankCash through the journal", () => {
  const corpId = new ObjectId();

  function world(over: Partial<BankCharter> = {}, liquidCapital = 1_000_000): InMemoryDb {
    const memory = createInMemoryDb();
    memory.seed("gameConfig", [{ _id: "default", privateBankingEnabled: true }]);
    memory.seed("gameState", [{ _id: "current", currentTurn: 12, preset: "2019-default" }]);
    memory.seed("centralBanks", [
      { _id: "US", countryId: "US", primeRate: 4, bankReserveRequirement: 0.2 },
    ]);
    memory.seed("corporations", [
      {
        _id: corpId,
        name: "Bank",
        countryId: "US",
        liquidCapital,
        liquidCurrencyCode: "USD",
        bankCharter: charter(over),
      },
    ]);
    return memory;
  }

  function corp(memory: InMemoryDb) {
    return memory.collection("corporations").docs[0] as {
      liquidCapital: number;
      bankCharter: BankCharter;
    };
  }

  beforeEach(async () => {
    vi.clearAllMocks();
  });

  it("loads the capital snapshot once for automatic upstreaming and keeps the receipt key", async () => {
    const memory = world({ totalLoans: 2_000_000 });
    const readBank = vi.spyOn(memory.collection("corporations"), "findOne");
    const snapshotReads = () => readBank.mock.calls.filter((args) => args.length === 1);
    expect(await maybeAutoUpstreamBankProfit(memory as unknown as Db, corpId, 13, 20_000, 50)).toBe(
      10_000
    );
    expect(snapshotReads()).toHaveLength(1);
    expect(corp(memory).bankCharter.lastAutoUpstreamTurn).toBe(13);
    expect(memory.collection("bankMoneyMoves").docs[0]._id).toBe(
      `bank_cash_upstream:${corpId.toHexString()}:12:auto-upstream`
    );
  });

  it("moves cash across and books the memo, exactly once", async () => {
    const memory = world();
    const result = await injectBankCapital(memory as unknown as Db, corpId, 100_000, "cmd-a");
    expect(result).toEqual({
      ok: true,
      amount: 100_000,
      cashReserves: 600_000,
      liquidCapital: 900_000,
    });
    expect(corp(memory).bankCharter.postedCapital).toBe(200_000);
    // The same command id is the same command: a retry moves nothing more.
    const again = await injectBankCapital(memory as unknown as Db, corpId, 100_000, "cmd-a");
    expect(again.ok).toBe(true);
    expect(corp(memory).bankCharter.cashReserves).toBe(600_000);
    expect(corp(memory).bankCharter.postedCapital).toBe(200_000);
  });

  it("is capped only by the corporation's cash, with no supervisory gate inbound", async () => {
    // An undercapitalized bank is exactly the one that most needs capital, so
    // the inbound direction must not refuse it.
    const memory = world({ capitalStanding: "undercapitalized" }, 500_000);
    const result = await injectBankCapital(memory as unknown as Db, corpId, 500_000);
    expect(result.ok).toBe(true);
    expect(corp(memory).liquidCapital).toBe(0);
    const tooMuch = await injectBankCapital(memory as unknown as Db, corpId, 1);
    expect(tooMuch).toEqual({ ok: false, error: "The corporation does not hold that much cash." });
  });

  it("rejects a non-positive amount without touching the database", async () => {
    const memory = world();
    for (const bad of [0, -1, Number.NaN]) {
      const result = await injectBankCapital(memory as unknown as Db, corpId, bad);
      expect(result.ok).toBe(false);
    }
    expect(corp(memory).bankCharter.cashReserves).toBe(500_000);
    expect(memory.collection("bankMoneyMoves").docs).toHaveLength(0);
  });

  it("pays out the surplus and re-gates the requirement inside the write", async () => {
    const memory = world({ totalLoans: 2_000_000 });
    // 500k held, 200k required at 20%, equity 1.5M: the 300k surplus binds.
    const result = await upstreamBankCash(memory as unknown as Db, corpId, 300_000, 0.2);
    expect(result).toEqual({
      ok: true,
      amount: 300_000,
      cashReserves: 200_000,
      liquidCapital: 1_300_000,
    });
    // The guarded debit carried the requirement: a second identical payout
    // finds no surplus and is refused before any write.
    const second = await upstreamBankCash(memory as unknown as Db, corpId, 300_000, 0.2);
    expect(second.ok).toBe(false);
    expect(corp(memory).bankCharter.cashReserves).toBe(200_000);
  });

  it("clamps to the surplus rather than paying what was asked", async () => {
    const memory = world({ totalLoans: 2_000_000 });
    const result = await upstreamBankCash(memory as unknown as Db, corpId, 999_999_999, 0.2);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.amount).toBe(300_000);
  });

  it("refuses a bank that failed its stress test", async () => {
    const memory = world({ capitalStanding: "stressed" });
    const result = await upstreamBankCash(memory as unknown as Db, corpId, 1_000, 0.2);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/stress test/i);
    expect(corp(memory).bankCharter.cashReserves).toBe(500_000);
  });

  it("tells an undercapitalized bank to post capital rather than take it", async () => {
    const memory = world({ capitalStanding: "undercapitalized" });
    const result = await upstreamBankCash(memory as unknown as Db, corpId, 1_000, 0.2);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/undercapitalized/i);
  });

  it("refuses when every penny is required against deposits", async () => {
    const memory = world({ cashReserves: 200_000 });
    const result = await upstreamBankCash(memory as unknown as Db, corpId, 1_000, 0.2);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/no distributable capital/i);
  });

  it("refuses to pay the owner out of an NPC-deposit-inflated reserve base", async () => {
    // Negative book equity despite reserves far above the requirement: the
    // exploit path from ticket #1088 must not reach the write.
    const memory = world({
      cashReserves: 1_020_159_685,
      npcDeposits: 1_303_882_142,
      totalDeposits: 1_303_882_142,
      totalLoans: 124_295_401,
    });
    memory.collection("centralBanks").docs[0].bankReserveRequirement = 0.1;
    const result = await upstreamBankCash(memory as unknown as Db, corpId, 100_000_000, 0.1);
    expect(result.ok).toBe(false);
    expect(corp(memory).bankCharter.cashReserves).toBe(1_020_159_685);
  });

  it("never books negative contributed capital when paying out earnings", async () => {
    // 500k held against 100k ever posted: the bank earned the rest, and paying
    // it out must not drive the memo below zero.
    const memory = world({ postedCapital: 100_000, totalLoans: 2_000_000 });
    await upstreamBankCash(memory as unknown as Db, corpId, 300_000, 0.2);
    expect(corp(memory).bankCharter.postedCapital).toBe(0);
    expect(corp(memory).bankCharter.cashReserves).toBe(200_000);
  });
});
