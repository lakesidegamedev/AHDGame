import { describe, it, expect, vi } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { attemptUnionBusting } from "./attemptUnionBusting";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import type { CountryId } from "@/lib/constants/countries";

// Standalone-Mongo simulation, matching src/lib/indexFunds/fundCron.test.ts's
// precedent — runs the sequential (non-transaction) fallback branch directly.
vi.mock("@/lib/db/runWithOptionalTransaction", () => ({
  runWithOptionalTransaction: vi
    .fn()
    .mockImplementation(async (_withSession: unknown, withoutSession: () => Promise<void>) => {
      return withoutSession();
    }),
}));

vi.mock("@/lib/corporations/sentimentEvents", () => ({
  fireUnionBustingSuccessPulse: vi.fn().mockResolvedValue(undefined),
  fireUnionBustingBackfirePulse: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/unions/unionBustingNotice", () => ({
  notifyUnionOfBustingAttempt: vi.fn().mockResolvedValue(0),
}));

vi.mock("@/lib/financialTxLog/emit", () => ({
  emitTx: vi.fn().mockResolvedValue("applied"),
}));

vi.mock("@/lib/labour/unionBusting", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/labour/unionBusting")>();
  return { ...actual, rollD100: vi.fn() };
});

vi.mock("@/lib/currency/corporationCapital", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/currency/corporationCapital")>()),
  loadValuationFxRates: vi.fn().mockResolvedValue(
    new Map([
      ["USD", 1],
      ["CAD", 2],
      ["JPY", 100],
      ["GBP", 1],
      ["PLZ", 1],
    ])
  ),
}));

function makeCorp(overrides: Partial<Corporation> = {}): Corporation {
  return {
    _id: new ObjectId(),
    type: "manufacturing",
    liquidCapital: 1_000_000,
    userId: new ObjectId(),
    ceoId: new ObjectId(),
    name: "TestCorp",
    countryId: "US",
    ...overrides,
  } as unknown as Corporation;
}

function makeSector(corpId: ObjectId, overrides: Partial<CorporateSector> = {}): CorporateSector {
  return {
    _id: new ObjectId(),
    corporationId: corpId,
    countryId: "US",
    sectorType: "manufacturing",
    revenue: 24_000, // daily gross 24k -> BUSTING_COST_REVENUE_FRACTION(0.5) * 24000 = 12000
    unionization: 0,
    bustingCooldownUntilTurn: null,
    ...overrides,
  } as unknown as CorporateSector;
}

/** Mock db: corporateSectors.findOne/updateOne, corporations.updateOne, gameState.findOne (not processing by default). */
function mockDb({
  sector,
  sectorUpdateModifiedCount = 1,
  corpUpdateModifiedCount = 1,
  isProcessing = false,
  stateCountryId,
}: {
  sector: CorporateSector;
  sectorUpdateModifiedCount?: number;
  corpUpdateModifiedCount?: number;
  isProcessing?: boolean;
  /** The country the sector's STATE is in, when it differs from the stored one. */
  stateCountryId?: string;
}) {
  const sectorUpdateOne = vi.fn().mockResolvedValue({ modifiedCount: sectorUpdateModifiedCount });
  const corpUpdateOne = vi.fn().mockResolvedValue({ modifiedCount: corpUpdateModifiedCount });
  const db = {
    collection: (name: string) => {
      if (name === "corporateSectors") {
        return {
          findOne: vi.fn().mockResolvedValue(sector),
          updateOne: sectorUpdateOne,
        };
      }
      if (name === "corporations") {
        return { updateOne: corpUpdateOne };
      }
      // Union-ban gate: no ban in these scenarios.
      if (name === "federalBudget") {
        return { findOne: vi.fn().mockResolvedValue({ unionsBanned: false }) };
      }
      if (name === "gameState") {
        return {
          findOne: vi
            .fn()
            .mockResolvedValue(
              isProcessing
                ? { isProcessing: true, processingHeartbeatAt: new Date() }
                : { isProcessing: false }
            ),
        };
      }
      // The cash cost now resolves the market tier: below plants the base is
      // `sector.revenue` exactly as before, at/above plants it is
      // max(revenue, capacity nameplate) so a MOTHBALLED sector (revenue 0)
      // cannot be busted for free. Null ⇒ default mode ⇒ legacy basis, which is
      // what every assertion in this file is written against.
      if (name === "gameConfig") {
        return { findOne: vi.fn().mockResolvedValue(null) };
      }
      // The pulse and the union notice fire at the country the WORKFORCE is in,
      // which is the state's. These fixtures keep the sector and
      // its state in the same country, so every existing expectation is
      // unchanged.
      if (name === "states") {
        return {
          findOne: vi.fn().mockResolvedValue({
            _id: sector.stateId,
            countryId: stateCountryId ?? sector.countryId,
          }),
        };
      }
      throw new Error(`unexpected collection ${name}`);
    },
  } as unknown as Db;
  return { db, sectorUpdateOne, corpUpdateOne };
}

describe("attemptUnionBusting", () => {
  it("charges a US owner for a Japanese site's host revenue in dollars", async () => {
    const corp = makeCorp({ liquidCurrencyCode: "USD" });
    const sector = makeSector(corp._id, { countryId: "JP", revenue: 2_400_000 });
    const { db, corpUpdateOne } = mockDb({ sector });
    const result = await attemptUnionBusting(db, corp, sector._id.toString(), 10);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.cashSpent).toBe(12_000);
    expect(corpUpdateOne.mock.calls[0][1].$inc.liquidCapital).toBe(-12_000);
  });
  it("returns 404 for a nonexistent sector", async () => {
    const corp = makeCorp();
    const db = {
      collection: (name: string) => {
        if (name === "corporateSectors") return { findOne: vi.fn().mockResolvedValue(null) };
        if (name === "gameState")
          return { findOne: vi.fn().mockResolvedValue({ isProcessing: false }) };
        return { updateOne: vi.fn() };
      },
    } as unknown as Db;

    const result = await attemptUnionBusting(db, corp, new ObjectId().toString(), 10);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(404);
  });

  it("returns 409 when the sector is still in a busting cooldown", async () => {
    const corp = makeCorp();
    const sector = makeSector(corp._id, { bustingCooldownUntilTurn: 20 });
    const { db } = mockDb({ sector });

    const result = await attemptUnionBusting(db, corp, sector._id.toString(), 10);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(409);
  });

  it("returns 402 when the corp cannot afford the attempt", async () => {
    const corp = makeCorp({ liquidCapital: 100 }); // well below the 12,000 cost
    const sector = makeSector(corp._id);
    const { db } = mockDb({ sector });

    const result = await attemptUnionBusting(db, corp, sector._id.toString(), 10);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(402);
  });

  it("on success: drops unionization, deducts cash, sets cooldown", async () => {
    const { rollD100 } = await import("@/lib/labour/unionBusting");
    vi.mocked(rollD100).mockReturnValue(1); // guaranteed success (finalChance >= 20)

    const corp = makeCorp();
    const sector = makeSector(corp._id, { unionization: 50 });
    const { db, sectorUpdateOne, corpUpdateOne } = mockDb({ sector });

    const result = await attemptUnionBusting(db, corp, sector._id.toString(), 10);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.success).toBe(true);
    expect(result.unionization).toBeLessThan(50);

    const [sectorFilter, sectorUpdate] = sectorUpdateOne.mock.calls[0];
    expect(sectorFilter._id).toStrictEqual(sector._id);
    expect(sectorUpdate.$set.bustingCooldownUntilTurn).toBe(10 + 12); // BUSTING_COOLDOWN_TURNS
    expect(corpUpdateOne).toHaveBeenCalledTimes(1);
    const [corpFilter, corpUpdate] = corpUpdateOne.mock.calls[0];
    expect(corpFilter._id).toStrictEqual(corp._id);
    expect(corpUpdate.$inc.liquidCapital).toBeLessThan(0);
  });

  it("records the cash spent in the corporation's finance history (ticket #1689)", async () => {
    const { rollD100 } = await import("@/lib/labour/unionBusting");
    const { emitTx } = await import("@/lib/financialTxLog/emit");
    vi.mocked(emitTx).mockClear();
    vi.mocked(rollD100).mockReturnValue(100); // backfire still costs the cash

    const corp = makeCorp({ name: "Pfizer" });
    const sector = makeSector(corp._id, { unionization: 50 });
    const { db, corpUpdateOne } = mockDb({ sector });

    const result = await attemptUnionBusting(db, corp, sector._id.toString(), 10);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(emitTx).toHaveBeenCalledOnce();
    const entry = vi.mocked(emitTx).mock.calls[0][1];
    expect(entry).toMatchObject({
      type: "corp_union_busting_cost",
      turn: 10,
      subjectType: "corporation",
      subjectId: corp._id,
      subjectName: "Pfizer",
      amount: -result.cashSpent,
      currencyCode: "USD",
      meta: { success: false, unionizationBefore: 50 },
    });
    expect(corpUpdateOne.mock.calls[0][1].$inc.liquidCapital).toBe(-result.cashSpent);
  });

  it("does not record a finance row when the attempt is rejected", async () => {
    const { emitTx } = await import("@/lib/financialTxLog/emit");
    vi.mocked(emitTx).mockClear();
    const corp = makeCorp({ liquidCapital: 0 });
    const sector = makeSector(corp._id, { unionization: 50 });
    const { db } = mockDb({ sector });

    const result = await attemptUnionBusting(db, corp, sector._id.toString(), 10);
    expect(result.ok).toBe(false);
    expect(emitTx).not.toHaveBeenCalled();
  });

  it("tells the union which employer attempted the bust, and how it went", async () => {
    const { rollD100 } = await import("@/lib/labour/unionBusting");
    const { notifyUnionOfBustingAttempt } = await import("@/lib/unions/unionBustingNotice");
    vi.mocked(notifyUnionOfBustingAttempt).mockClear();
    vi.mocked(rollD100).mockReturnValue(1);

    const corp = makeCorp({ name: "Amalgamated Steel" });
    const sector = makeSector(corp._id, { unionization: 50 });
    const { db } = mockDb({ sector });

    await attemptUnionBusting(db, corp, sector._id.toString(), 10);

    expect(notifyUnionOfBustingAttempt).toHaveBeenCalledOnce();
    expect(vi.mocked(notifyUnionOfBustingAttempt).mock.calls[0][1]).toMatchObject({
      countryId: "US",
      sectorType: "manufacturing",
      employerName: "Amalgamated Steel",
      success: true,
      unionizationBefore: 50,
      unionizationAfter: 30,
    });
  });

  it("does not notify the union when the attempt never resolves", async () => {
    const { notifyUnionOfBustingAttempt } = await import("@/lib/unions/unionBustingNotice");
    vi.mocked(notifyUnionOfBustingAttempt).mockClear();

    const corp = makeCorp({ liquidCapital: 100 });
    const sector = makeSector(corp._id);
    const { db } = mockDb({ sector });

    await attemptUnionBusting(db, corp, sector._id.toString(), 10);
    expect(notifyUnionOfBustingAttempt).not.toHaveBeenCalled();
  });

  it("on backfire: raises unionization instead of dropping it", async () => {
    const { rollD100 } = await import("@/lib/labour/unionBusting");
    vi.mocked(rollD100).mockReturnValue(100); // guaranteed failure

    const corp = makeCorp();
    const sector = makeSector(corp._id, { unionization: 50 });
    const { db } = mockDb({ sector });

    const result = await attemptUnionBusting(db, corp, sector._id.toString(), 10);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.success).toBe(false);
    expect(result.unionization).toBeGreaterThan(50);
  });

  it("compensates the corp debit when the sector write races (cooldown set concurrently)", async () => {
    const { rollD100 } = await import("@/lib/labour/unionBusting");
    vi.mocked(rollD100).mockReturnValue(1);

    const corp = makeCorp();
    const sector = makeSector(corp._id);
    const { db, sectorUpdateOne } = mockDb({ sector, sectorUpdateModifiedCount: 0 });

    const result = await attemptUnionBusting(db, corp, sector._id.toString(), 10);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(409);
    // Only the guarded (failed) update should have run — no compensation needed
    // since the sector write is attempted before the cash debit.
    expect(sectorUpdateOne).toHaveBeenCalledTimes(1);
  });

  it("rejects while a turn is actively processing (avoids the clobber race with the corp turn's bulk write)", async () => {
    const corp = makeCorp();
    const sector = makeSector(corp._id);
    const { db, sectorUpdateOne, corpUpdateOne } = mockDb({ sector, isProcessing: true });

    const result = await attemptUnionBusting(db, corp, sector._id.toString(), 10);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(409);
    expect(sectorUpdateOne).not.toHaveBeenCalled();
    expect(corpUpdateOne).not.toHaveBeenCalled();
  });

  it("a successful bust also ends an active strike (clears strikeStartedAtTurn, sets strikeCooldownUntilTurn)", async () => {
    const { rollD100 } = await import("@/lib/labour/unionBusting");
    vi.mocked(rollD100).mockReturnValue(1); // guaranteed success

    const corp = makeCorp();
    const sector = makeSector(corp._id, {
      unionization: 50,
      strikeStartedAtTurn: 8,
      strikeCooldownUntilTurn: null,
    });
    const { db, sectorUpdateOne } = mockDb({ sector });

    const result = await attemptUnionBusting(db, corp, sector._id.toString(), 10);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.success).toBe(true);

    const [, sectorUpdate] = sectorUpdateOne.mock.calls[0];
    expect(sectorUpdate.$set.strikeStartedAtTurn).toBeNull();
    expect(sectorUpdate.$set.strikeCooldownUntilTurn).toBe(10 + 12); // STRIKE_COOLDOWN_TURNS
  });

  it("a backfired bust leaves an active strike untouched", async () => {
    const { rollD100 } = await import("@/lib/labour/unionBusting");
    vi.mocked(rollD100).mockReturnValue(100); // guaranteed failure

    const corp = makeCorp();
    const sector = makeSector(corp._id, {
      unionization: 50,
      strikeStartedAtTurn: 8,
      strikeCooldownUntilTurn: null,
    });
    const { db, sectorUpdateOne } = mockDb({ sector });

    const result = await attemptUnionBusting(db, corp, sector._id.toString(), 10);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.success).toBe(false);

    const [, sectorUpdate] = sectorUpdateOne.mock.calls[0];
    expect(sectorUpdate.$set.strikeStartedAtTurn).toBeUndefined();
    expect(sectorUpdate.$set.strikeCooldownUntilTurn).toBeUndefined();
  });
});

describe("attemptUnionBusting — union ban gate (player suggestion #93)", () => {
  /** The gate's db, with the state's country separable from the sector's. */
  function banGateDb(
    sector: CorporateSector,
    { bannedIn, stateCountryId }: { bannedIn: string; stateCountryId?: string }
  ) {
    const sectorUpdateOne = vi.fn().mockResolvedValue({ modifiedCount: 1 });
    const db = {
      collection: (name: string) => {
        if (name === "corporateSectors")
          return { findOne: vi.fn().mockResolvedValue(sector), updateOne: sectorUpdateOne };
        if (name === "federalBudget")
          return {
            // `isUnionsBanned` reads by the national budget id, so the fixture
            // answers per country the same way.
            findOne: vi.fn().mockImplementation(async (filter: { _id?: string }) => ({
              unionsBanned: filter?._id === getNationalBudgetId(bannedIn as CountryId),
            })),
          };
        if (name === "gameState")
          return { findOne: vi.fn().mockResolvedValue({ isProcessing: false }) };
        if (name === "states")
          return {
            findOne: vi.fn().mockResolvedValue({
              _id: sector.stateId,
              countryId: stateCountryId ?? sector.countryId,
            }),
          };
        if (name === "gameConfig") return { findOne: vi.fn().mockResolvedValue(null) };
        if (name === "corporations")
          return { updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }) };
        throw new Error(`unexpected collection ${name}`);
      },
    } as unknown as Db;
    return { db, sectorUpdateOne };
  }

  it("returns 403 while the sector's country has unionsBanned (busting is moot)", async () => {
    const corp = makeCorp();
    const sector = makeSector(corp._id, { unionization: 60 });
    const { db, sectorUpdateOne } = banGateDb(sector, { bannedIn: "US" });

    const result = await attemptUnionBusting(db, corp, sector._id.toString(), 10);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(403);
      expect(result.error).toMatch(/banned under current law/i);
    }
    expect(sectorUpdateOne).not.toHaveBeenCalled();
  });

  it("asks the law of the country the bust will actually land in", async () => {
    // The gate and the backlash must answer to the same country.
    // A plant whose stored country went stale when its region changed hands
    // would otherwise be cleared under the OLD country's law and then have its
    // backlash fired at the new one: the CEO pays for a bust that is moot where
    // it lands.
    const corp = makeCorp({ countryId: "US" });
    const sector = makeSector(corp._id, { unionization: 60, countryId: "US" });
    const { db, sectorUpdateOne } = banGateDb(sector, { bannedIn: "PL", stateCountryId: "PL" });

    const result = await attemptUnionBusting(db, corp, sector._id.toString(), 10);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(403);
    expect(sectorUpdateOne).not.toHaveBeenCalled();
  });

  it("does not refuse a bust that is legal where it lands", async () => {
    // The mirror case: the stale stored country bans unions, the country the
    // plant is actually in does not.
    const corp = makeCorp({ countryId: "US" });
    const sector = makeSector(corp._id, { unionization: 60, countryId: "US" });
    const { db } = banGateDb(sector, { bannedIn: "US", stateCountryId: "PL" });

    const result = await attemptUnionBusting(db, corp, sector._id.toString(), 10);
    expect(result.ok).toBe(true);
  });

  // The backlash belongs to the country the WORKFORCE is in. Busting
  // a union in a foreign plant used to fire the pulse and the union notice at the
  // corporation's own domicile, hitting the wrong country's labour movement.
  it("fires the pulse and the union notice at the HOST country, not the corp's", async () => {
    const corp = makeCorp({ countryId: "US", name: "Amalgamated Steel" });
    const sector = makeSector(corp._id, { unionization: 50, countryId: "US" });
    const { db } = mockDb({ sector, stateCountryId: "PL" });
    const { rollD100 } = await import("@/lib/labour/unionBusting");
    const { fireUnionBustingSuccessPulse } = await import("@/lib/corporations/sentimentEvents");
    const { notifyUnionOfBustingAttempt } = await import("@/lib/unions/unionBustingNotice");
    vi.mocked(rollD100).mockReturnValue(1);
    vi.mocked(fireUnionBustingSuccessPulse).mockClear();
    vi.mocked(notifyUnionOfBustingAttempt).mockClear();

    await attemptUnionBusting(db, corp, sector._id.toString(), 10);

    expect(vi.mocked(fireUnionBustingSuccessPulse).mock.calls[0][2]).toBe("PL");
    expect(vi.mocked(notifyUnionOfBustingAttempt).mock.calls[0][1]).toMatchObject({
      countryId: "PL",
    });
  });
});
