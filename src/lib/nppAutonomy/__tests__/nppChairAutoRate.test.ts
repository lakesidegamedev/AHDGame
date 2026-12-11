import { describe, it, expect, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  computeNppChairRateTarget,
  computeNppChairRateStep,
  processNppChairAutoRate,
  processNppCurrencyDefence,
  isStandingAdviceDue,
  type NppChairTurnInputs,
} from "../nppChairAutoRate";
import { NPP_CHAIR_RATE_FLOOR, RATE_HISTORY_MAX } from "@/lib/db/types/centralBank";
import { computeNppChairActivityTarget } from "@/lib/nppAutonomy/rules/chairRateTarget";
import { SYSTEM_RATE_ACTOR } from "@/lib/centralBank/rateHistory";

describe("computeNppChairRateTarget", () => {
  it("hikes above neutral when inflation is hot", () => {
    const target = computeNppChairRateTarget({
      neutralRate: 4.0,
      inflationRate: 5.0,
      targetInflation: 2.0,
      gdpGrowth: 2.0,
    });
    // 4.0 + 1.0*(5-2) + 0.5*(2-2) = 7.0
    expect(target).toBeCloseTo(7.0, 6);
  });

  it("cuts below neutral when growth is below target", () => {
    const target = computeNppChairRateTarget({
      neutralRate: 4.0,
      inflationRate: 2.0,
      targetInflation: 2.0,
      gdpGrowth: -1.0,
    });
    // 4.0 + 0 + 0.5*(-1-2) = 2.5
    expect(target).toBeCloseTo(2.5, 6);
  });

  it("stagflation resolves by the larger gap", () => {
    const target = computeNppChairRateTarget({
      neutralRate: 4.0,
      inflationRate: 4.0, // +2.0 inflation term (gap 4-2 = 2)
      targetInflation: 2.0,
      gdpGrowth: 0.0, // -1.0 growth term
    });
    // 4.0 + 2.0 - 1.0 = 5.0 (net hike because inflation gap dominates)
    expect(target).toBeCloseTo(5.0, 6);
  });
});

describe("computeNppChairActivityTarget", () => {
  it("cuts for unemployment above NAIRU and ignores raw GDP growth", () => {
    // 4.0 + 0 (inflation on target) + 0.5*0 (no gap) - 0.5*clamp(12-5, -2, 4) = 2.0
    const target = computeNppChairActivityTarget({
      neutralRate: 4.0,
      inflationRate: 2.0,
      targetInflation: 2.0,
      activity: { outputGap: 0, unemploymentRate: 12 },
    });
    expect(target).toBeCloseTo(2.0, 6);
  });

  it("hikes for a positive output gap and tight labour", () => {
    // 4.0 + 0 + 0.5*2 - 0.5*(3-5) = 6.0
    const target = computeNppChairActivityTarget({
      neutralRate: 4.0,
      inflationRate: 2.0,
      targetInflation: 2.0,
      activity: { outputGap: 2, unemploymentRate: 3 },
    });
    expect(target).toBeCloseTo(6.0, 6);
  });

  it("clamps the gap terms and floors the target", () => {
    const target = computeNppChairActivityTarget({
      neutralRate: 1.0,
      inflationRate: -2.0,
      targetInflation: 2.0,
      activity: { outputGap: -20, unemploymentRate: 40 },
    });
    expect(target).toBe(NPP_CHAIR_RATE_FLOOR);
  });

  it("missing activity inputs leave only the inflation term", () => {
    const target = computeNppChairActivityTarget({
      neutralRate: 4.0,
      inflationRate: 5.0,
      targetInflation: 2.0,
      activity: { outputGap: null, unemploymentRate: Number.NaN },
    });
    expect(target).toBeCloseTo(7.0, 6);
  });

  it("dove alignment weighs slack harder than hawk", () => {
    const base = {
      neutralRate: 6.0,
      inflationRate: 2.0,
      targetInflation: 2.0,
      activity: { outputGap: -1, unemploymentRate: 11 },
    };
    expect(computeNppChairActivityTarget({ ...base, alignment: "dove" })).toBeLessThan(
      computeNppChairActivityTarget({ ...base, alignment: "hawk" })
    );
  });
});

describe("computeNppChairRateStep", () => {
  it("moves a fraction of the gap, clamped to hike cap", () => {
    // gap = 10 - 2 = 8; 0.5*8 = 4 -> clamp to +0.75
    expect(computeNppChairRateStep({ currentRate: 2.0, targetRate: 10.0 })).toBeCloseTo(0.75, 6);
  });

  it("clamps to the cut cap", () => {
    // gap = 2 - 10 = -8; 0.5*-8 = -4 -> clamp to -1.75
    expect(computeNppChairRateStep({ currentRate: 10.0, targetRate: 2.0 })).toBeCloseTo(-1.75, 6);
  });

  it("returns ~0 when already at target", () => {
    expect(computeNppChairRateStep({ currentRate: 4.0, targetRate: 4.0 })).toBeCloseTo(0, 6);
  });

  it("keeps the ordinary hike cap while inflation is near target", () => {
    expect(
      computeNppChairRateStep({ currentRate: 2.0, targetRate: 10.0, inflationGap: 4.5 })
    ).toBeCloseTo(0.75, 6);
  });

  it("widens the hike clamp once inflation is far over target", () => {
    // 0.5 * 8 = 4 -> clamp to +3.0
    expect(
      computeNppChairRateStep({ currentRate: 2.0, targetRate: 10.0, inflationGap: 8 })
    ).toBeCloseTo(3.0, 6);
    // still proportional below the wide clamp: 0.5 * 4 = 2
    expect(
      computeNppChairRateStep({ currentRate: 2.0, targetRate: 6.0, inflationGap: 8 })
    ).toBeCloseTo(2.0, 6);
  });

  it("leaves cuts alone when inflation is far over target", () => {
    expect(
      computeNppChairRateStep({ currentRate: 10.0, targetRate: 2.0, inflationGap: 8 })
    ).toBeCloseTo(-1.75, 6);
  });

  it("widens cuts during deep deflation and restrictive crisis unwinds", () => {
    // Deep deflation from an ordinary rate: 0.75 * (0.25 - 6) = -4.3125, capped at -6.0.
    expect(
      computeNppChairRateStep({
        currentRate: 6,
        targetRate: 0.25,
        inflationGap: -6,
        actualInflationGap: -6,
        neutralRate: 3,
      })
    ).toBeCloseTo(-4.3125, 6);

    // Deep realized deflation from a 29% Volcker peak with lagging positive expectations: -12pp cap.
    expect(
      computeNppChairRateStep({
        currentRate: 29,
        targetRate: 0.25,
        inflationGap: -2.87,
        actualInflationGap: -7.88,
        neutralRate: 2.75,
      })
    ).toBeCloseTo(-12, 6);
  });

  it("never hikes past the policy-rate ceiling", () => {
    expect(
      computeNppChairRateStep({ currentRate: 24, targetRate: 80, inflationGap: 70 })
    ).toBeCloseTo(12, 6);
    expect(
      computeNppChairRateStep({ currentRate: 99, targetRate: 120, inflationGap: 70 })
    ).toBeCloseTo(1, 6);
    expect(computeNppChairRateStep({ currentRate: 100, targetRate: 120, inflationGap: 70 })).toBe(
      0
    );
  });

  it("closes a 16% and a 64% inflation gap in a handful of moves, not years", () => {
    const movesToTarget = (inflation: number, neutral: number) => {
      const target = Math.min(neutral + (inflation - 2), 25);
      let rate = 9.5;
      let moves = 0;
      while (Math.abs(target - rate) > 0.5 && moves < 200) {
        const step = computeNppChairRateStep({
          currentRate: rate,
          targetRate: target,
          inflationGap: inflation - 2,
        });
        rate = Math.round((rate + step) / 0.25) * 0.25;
        moves++;
      }
      return moves;
    };
    // Each move waits RATE_CHANGE_COOLDOWN_TURNS (6) turns.
    expect(movesToTarget(16, 4)).toBeLessThanOrEqual(4);
    expect(movesToTarget(64, 4)).toBeLessThanOrEqual(8);
  });
});

function mockRateDb(budget: any, nationalMetrics: any, npp: any = null, states: any[] = []) {
  const updateOne = vi.fn(async () => ({ matchedCount: 1 }));
  const db = {
    collection: (name: string) => ({
      updateOne,
      find: () => ({ toArray: async () => (name === "states" ? states : []) }),
      findOne: async (_q: any) => {
        if (name === "federalBudget") return budget;
        if (name === "stateMetrics" || name === "macroMetrics") return nationalMetrics;
        if (name === "npps") return npp;
        return null;
      },
    }),
  } as any;
  return { db, updateOne };
}

/** The $push half of the single update the setter issues. */
function pushedRecord(updateOne: ReturnType<typeof vi.fn>) {
  const op = updateOne.mock.calls[0] as unknown as [
    unknown,
    { $push?: { rateHistory: { $each: any[]; $slice: number } } },
  ];
  return op[1].$push?.rateHistory;
}

describe("processNppChairAutoRate", () => {
  it("an AI chair cuts in a slump with 12% unemployment even when GDP growth reads high", async () => {
    const { db, updateOne } = mockRateDb(
      { economicFactors: { inflationRate: 2.0 } },
      { economic: { gdpGrowth: { value: 12.0 }, unemploymentRate: { value: 12.0 } } },
      null,
      [{ gdp: 100, outputGap: -1, outputTrendGrowth: 2 }]
    );
    // US neutral 3.0 -> 3.0 + 0 + 0.5*(-1) - 0.5*4 = 0.5; step 0.5*(0.5-6) = -2.75 -> -1.75
    const bank = {
      _id: "b" as any,
      primeRate: 6.0,
      lastRateChangeTurn: null,
      chairMode: "npp",
    } as any;
    await processNppChairAutoRate(db, bank, "US" as any, 50, null, false, 2019);
    const op = (
      updateOne.mock.calls[0] as unknown as [unknown, { $set: { primeRate: number } }]
    )[1];
    expect(op.$set.primeRate).toBeCloseTo(4.25, 6);
    expect(pushedRecord(updateOne)?.$each[0].reason).toContain("unemployment 12.0%");
  });

  it("hikes primeRate when inflation hot and writes lastRateChangeTurn", async () => {
    const { db, updateOne } = mockRateDb(
      { economicFactors: { inflationRate: 5.0 } },
      { economic: { gdpGrowth: { value: 2.0 } } }
    );
    // US defaultPrimeRate = 3.0 -> target = 3.0 + 1.0*(5-2) + 0 = 6.0; step = 0.5*(6-4) = 1.0 -> +0.75
    const bank = {
      _id: "b" as any,
      primeRate: 4.0,
      lastRateChangeTurn: null,
      chairMode: "npp",
    } as any;
    await processNppChairAutoRate(db, bank, "US" as any, 50, null, false, 2019);
    expect(updateOne).toHaveBeenCalled();
    const callArgs = updateOne.mock.calls[0] as unknown as [
      unknown,
      { $set: { primeRate: number; lastRateChangeTurn: number } },
    ];
    const op = callArgs[1];
    expect(op.$set.primeRate).toBeGreaterThan(4.0);
    expect(op.$set.lastRateChangeTurn).toBe(50);
    expect(callArgs[0]).toEqual({
      _id: "b",
      primeRate: 4,
      chairMode: "npp",
      chairNppId: null,
      governmentControlled: null,
      lastRateChangeTurn: null,
      lastStandingAdviceTurn: null,
    });
  });

  it("hikes by more than the ordinary cap when inflation is far over target", async () => {
    const { db, updateOne } = mockRateDb(
      { economicFactors: { inflationRate: 64 } },
      { economic: { gdpGrowth: { value: 2.0 } } }
    );
    const bank = {
      _id: "b" as any,
      primeRate: 9.5,
      lastRateChangeTurn: null,
      chairMode: "npp",
    } as any;
    await processNppChairAutoRate(db, bank, "US" as any, 50, null, false, 2019);
    const op = updateOne.mock.calls[0] as unknown as [unknown, { $set: { primeRate: number } }];
    // At 64% CPI (62pp gap), hyperinflation tier widens single-move hike cap to +12.0pp.
    expect(op[1].$set.primeRate).toBe(21.5);
  });

  it("cuts by up to 12pp after 2 turns when unwinding a restrictive rate in deep deflation", async () => {
    const { db, updateOne } = mockRateDb(
      { economicFactors: { inflationRate: -5.88, expectedInflation: 4.14 } },
      { economic: { gdpGrowth: { value: 2.0 }, unemploymentRate: { value: 5.0 } } }
    );
    const bank = {
      _id: "CA" as any,
      primeRate: 29,
      lastRateChangeTurn: 48, // 2 turns ago: satisfies severe deflation cooldown
      chairMode: "npp",
    } as any;
    const bankUpdates: NppChairTurnInputs["bankUpdates"] = [];
    const updatedPrime = await processNppChairAutoRate(
      db,
      bank,
      "CA" as any,
      50,
      2037,
      false,
      2027,
      undefined,
      {
        budget: { economicFactors: { inflationRate: -5.88, expectedInflation: 4.14 } } as never,
        nationalMetrics: {
          economic: { gdpGrowth: { value: 2.0 }, unemploymentRate: { value: 5.0 } },
        } as never,
        regions: [],
        exchangeRate: undefined,
        autonomyLevel: "v5",
        chairName: "Iris",
        consumerExpectationsEnabled: true,
        bankUpdates,
        exchangeRateUpdates: [],
      }
    );
    expect(updateOne).not.toHaveBeenCalled();
    expect(updatedPrime).toBe(17);
    expect(bankUpdates).toHaveLength(1);
    expect((bankUpdates[0].update as { $set: { primeRate: number } }).$set.primeRate).toBe(17);
  });

  it("is a no-op within the cooldown window", async () => {
    const { db, updateOne } = mockRateDb(
      { economicFactors: { inflationRate: 9.0 } },
      { economic: { gdpGrowth: { value: 2.0 } } }
    );
    const bank = {
      _id: "b" as any,
      primeRate: 4.0,
      lastRateChangeTurn: 48, // 50-48 = 2 < 6
      chairMode: "npp",
    } as any;
    await processNppChairAutoRate(db, bank, "US" as any, 50, null, false, 2019);
    expect(updateOne).not.toHaveBeenCalled();
  });

  it("is a no-op when step is ~0", async () => {
    const { db, updateOne } = mockRateDb(
      { economicFactors: { inflationRate: 2.0 } }, // at target
      { economic: { gdpGrowth: { value: 2.0 } } } // at target
    );
    // US defaultPrimeRate = 3.0 -> target = 3.0; primeRate 3.0 -> step 0
    const bank = {
      _id: "b" as any,
      primeRate: 3.0,
      lastRateChangeTurn: null,
      chairMode: "npp",
    } as any;
    await processNppChairAutoRate(db, bank, "US" as any, 50, null, false, 2019);
    expect(updateOne).not.toHaveBeenCalled();
  });

  it("is a no-op when chairMode !== 'npp'", async () => {
    const { db, updateOne } = mockRateDb(
      { economicFactors: { inflationRate: 9.0 } },
      { economic: { gdpGrowth: { value: 2.0 } } }
    );
    const bank = {
      _id: "b" as any,
      primeRate: 4.0,
      lastRateChangeTurn: null,
      chairMode: "character",
    } as any;
    await processNppChairAutoRate(db, bank, "US" as any, 50, null, false, 2019);
    expect(updateOne).not.toHaveBeenCalled();
  });

  it("is a no-op when chairMode is unset", async () => {
    const { db, updateOne } = mockRateDb(
      { economicFactors: { inflationRate: 9.0 } },
      { economic: { gdpGrowth: { value: 2.0 } } }
    );
    const bank = {
      _id: "b" as any,
      primeRate: 4.0,
      lastRateChangeTurn: null,
    } as any;
    await processNppChairAutoRate(db, bank, "US" as any, 50, null, false, 2019);
    expect(updateOne).not.toHaveBeenCalled();
  });
  it("writes a rate on the quarter-point grid the rate API enforces", async () => {
    // Ticket #1238: the Taylor rule produces a continuous value. Storing it raw
    // left the US bank at 4.653426586881501, and because the rate card offers
    // base +/-0.25, every value the next human chair could submit was also
    // off-grid and refused with "Rate must be in 0.25% increments".
    const { db, updateOne } = mockRateDb(
      { economicFactors: { inflationRate: 5.3 } },
      { economic: { gdpGrowth: { value: 1.7 } } }
    );
    const bank = {
      _id: "b" as any,
      primeRate: 4.653426586881501,
      lastRateChangeTurn: null,
      chairMode: "npp",
    } as any;

    await processNppChairAutoRate(db, bank, "US" as any, 50, null, false, 2019);

    expect(updateOne).toHaveBeenCalled();
    const op = (
      updateOne.mock.calls[0] as unknown as [unknown, { $set: { primeRate: number } }]
    )[1];
    const written = op.$set.primeRate;
    expect(written * 4).toBe(Math.round(written * 4));
  });

  it("records the autonomous move in the published rate history", async () => {
    // #1250: the setter moved the rate and wrote nothing, so the bank's history
    // showed only the last HUMAN change however long ago that was. The UK had
    // moved to 0.25% behind a completely empty ledger, leaving no way to see
    // who moved the rate or when.
    const nppId = new ObjectId();
    const { db, updateOne } = mockRateDb(
      { economicFactors: { inflationRate: 5.0 } },
      { economic: { gdpGrowth: { value: 2.0 } } },
      { _id: nppId, name: "Iris Marchetti" }
    );
    const bank = {
      _id: "b" as any,
      primeRate: 4.0,
      lastRateChangeTurn: null,
      chairMode: "npp",
      chairNppId: nppId,
    } as any;

    await processNppChairAutoRate(db, bank, "US" as any, 50, null, false, 2019);

    const pushed = pushedRecord(updateOne);
    expect(pushed).toBeDefined();
    expect(pushed!.$each).toHaveLength(1);
    const record = pushed!.$each[0];
    expect(record.previousRate).toBe(4.0);
    expect(record.newRate).toBeGreaterThan(4.0);
    expect(record.changedBy).toBe(nppId);
    expect(record.changedByName).toContain("Iris Marchetti");
    expect(record.reason).toMatch(/Taylor rule/i);
    // Same cap as the committee and direct-set writers, so no path truncates
    // another's records.
    expect(pushed!.$slice).toBe(-RATE_HISTORY_MAX);
  });

  it("attributes an unidentifiable autonomous chair rather than dropping the record", async () => {
    // changedBy is a required ObjectId. A bank whose NPP cannot be resolved must
    // still have its move recorded, under the system actor.
    const { db, updateOne } = mockRateDb(
      { economicFactors: { inflationRate: 5.0 } },
      { economic: { gdpGrowth: { value: 2.0 } } }
    );
    const bank = {
      _id: "b" as any,
      primeRate: 4.0,
      lastRateChangeTurn: null,
      chairMode: "npp",
    } as any;

    await processNppChairAutoRate(db, bank, "US" as any, 50, null, false, 2019);

    const record = pushedRecord(updateOne)!.$each[0];
    expect(record.changedBy).toEqual(SYSTEM_RATE_ACTOR);
    expect(record.changedByName).toBe("Autonomous chair");
  });

  it("writes no history entry when the move is a no-op", async () => {
    const { db, updateOne } = mockRateDb(
      { economicFactors: { inflationRate: 2.02 } },
      { economic: { gdpGrowth: { value: 2.0 } } }
    );
    const bank = {
      _id: "b" as any,
      primeRate: 3.0,
      lastRateChangeTurn: null,
      chairMode: "npp",
    } as any;

    await processNppChairAutoRate(db, bank, "US" as any, 50, null, false, 2019);

    expect(updateOne).not.toHaveBeenCalled();
  });

  it("leaves a government-controlled bank alone while the government is using the rate", async () => {
    // #1250: the gate was `chairMode !== "npp"` and nothing else, so the
    // autonomous chair kept setting Bank Rate on a bank whose rate belongs to
    // the Treasury. Because the government shares the one `lastRateChangeTurn`
    // cooldown field, every write slammed the Chancellor's window shut and the
    // rate card sat permanently on "on cooldown".
    const { db, updateOne } = mockRateDb(
      { economicFactors: { inflationRate: 7.63 } },
      { economic: { gdpGrowth: { value: -2.254 } } }
    );
    const bank = {
      _id: "UK" as any,
      primeRate: 0.25,
      lastRateChangeTurn: 695,
      chairMode: "npp",
    } as any;

    // Era START 1953 < BOE_INDEPENDENCE_YEAR, and no explicit statute, so the
    // UK bank resolves to government-controlled. The government moved the rate
    // five turns ago, inside the idle window, so nothing happens.
    await processNppChairAutoRate(db, bank, "UK" as any, 700, 1963, false, 1953);

    expect(updateOne).not.toHaveBeenCalled();
  });

  it("acts on standing advice once the government has left the rate alone for a quarter", async () => {
    // The 1991 UK sat at 4.5% for 28 turns through 15% inflation because the
    // government never used the lever. After GOVERNMENT_RATE_IDLE_TURNS the
    // Treasury applies the bank's bounded Taylor step, without touching the
    // government's own cooldown field (#1250).
    const { db, updateOne } = mockRateDb(
      { economicFactors: { inflationRate: 15 } },
      { economic: { gdpGrowth: { value: 9 } } }
    );
    const bank = { _id: "UK" as any, primeRate: 4.5, chairMode: "npp" } as any;

    await processNppChairAutoRate(db, bank, "UK" as any, 28, 1991, false, 1991);

    expect(updateOne).toHaveBeenCalledTimes(1);
    const op = (
      updateOne.mock.calls[0] as unknown as [unknown, { $set: Record<string, unknown> }]
    )[1];
    expect(op.$set.primeRate).toBe(7.5);
    expect(op.$set.lastStandingAdviceTurn).toBe(28);
    expect(op.$set).not.toHaveProperty("lastRateChangeTurn");
    const pushed = pushedRecord(updateOne)!;
    expect(pushed.$each[0].changedByName).toBe("Treasury, on the bank's standing advice");
    expect(pushed.$each[0].changedBy).toBe(SYSTEM_RATE_ACTOR);
  });

  it("paces standing-advice moves by the normal cooldown and shortens in crisis inflation", async () => {
    const { db: normalDb, updateOne: normalUpdate } = mockRateDb(
      { economicFactors: { inflationRate: 10 } },
      { economic: { gdpGrowth: { value: 9 } } }
    );
    const recent = {
      _id: "UK" as any,
      primeRate: 5.25,
      chairMode: "npp",
      lastStandingAdviceTurn: 26,
    } as any;
    await processNppChairAutoRate(normalDb, recent, "UK" as any, 30, 1991, false, 1991);
    expect(normalUpdate).not.toHaveBeenCalled();

    const due = {
      _id: "UK" as any,
      primeRate: 5.25,
      chairMode: "npp",
      lastStandingAdviceTurn: 24,
    } as any;
    await processNppChairAutoRate(normalDb, due, "UK" as any, 30, 1991, false, 1991);
    expect(normalUpdate).toHaveBeenCalledTimes(1);

    // At 15% inflation (11pp over UK 1991 4% target), emergency cooldown shortens to 3 turns.
    const { db: crisisDb, updateOne: crisisUpdate } = mockRateDb(
      { economicFactors: { inflationRate: 15 } },
      { economic: { gdpGrowth: { value: 9 } } }
    );
    await processNppChairAutoRate(crisisDb, recent, "UK" as any, 30, 1991, false, 1991);
    expect(crisisUpdate).toHaveBeenCalledTimes(1);
  });
});

describe("isStandingAdviceDue", () => {
  it("counts the idle window from world start when the government never moved", () => {
    expect(isStandingAdviceDue({}, 11)).toBe(false);
    expect(isStandingAdviceDue({}, 12)).toBe(true);
  });

  it("restarts the idle window after any government move", () => {
    expect(isStandingAdviceDue({ lastRateChangeTurn: 40, lastStandingAdviceTurn: 30 }, 51)).toBe(
      false
    );
    expect(isStandingAdviceDue({ lastRateChangeTurn: 40, lastStandingAdviceTurn: 30 }, 52)).toBe(
      true
    );
  });

  it("waits a cooldown between its own moves", () => {
    expect(isStandingAdviceDue({ lastRateChangeTurn: 0, lastStandingAdviceTurn: 20 }, 25)).toBe(
      false
    );
    expect(isStandingAdviceDue({ lastRateChangeTurn: 0, lastStandingAdviceTurn: 20 }, 26)).toBe(
      true
    );
  });
});

describe("processNppChairAutoRate (independence and cooldown)", () => {
  it("still runs for the UK once independence has been granted by statute", async () => {
    // An explicit `governmentControlled: false` written by legislation beats the
    // historical default, and the technocrat chair takes the rate back.
    const { db, updateOne } = mockRateDb(
      { economicFactors: { inflationRate: 7.63 } },
      { economic: { gdpGrowth: { value: -2.254 } } }
    );
    const bank = {
      _id: "UK" as any,
      primeRate: 0.25,
      lastRateChangeTurn: null,
      chairMode: "npp",
      governmentControlled: false,
    } as any;

    await processNppChairAutoRate(db, bank, "UK" as any, 700, 1963, false, 1953);

    expect(updateOne).toHaveBeenCalled();
  });

  it("still runs for a country that was never government-controlled", async () => {
    // The gate must key on governance, not merely on an era that predates 1997:
    // only the UK is in HISTORICALLY_GOVERNMENT_CONTROLLED.
    const { db, updateOne } = mockRateDb(
      { economicFactors: { inflationRate: 5.0 } },
      { economic: { gdpGrowth: { value: 2.0 } } }
    );
    const bank = {
      _id: "b" as any,
      primeRate: 4.0,
      lastRateChangeTurn: null,
      chairMode: "npp",
    } as any;

    await processNppChairAutoRate(db, bank, "US" as any, 700, 1963, false, 1953);

    expect(updateOne).toHaveBeenCalled();
  });

  it("does not burn the cooldown when snapping lands back on the current rate", async () => {
    // A sub-quarter-point step rounds to the rate the bank already has. Writing
    // that would stamp lastRateChangeTurn for a move that never happened.
    const { db, updateOne } = mockRateDb(
      { economicFactors: { inflationRate: 2.02 } },
      { economic: { gdpGrowth: { value: 2.0 } } }
    );
    const bank = {
      _id: "b" as any,
      primeRate: 3.0,
      lastRateChangeTurn: null,
      chairMode: "npp",
    } as any;

    await processNppChairAutoRate(db, bank, "US" as any, 50, null, false, 2019);

    expect(updateOne).not.toHaveBeenCalled();
  });
});

describe("processNppChairAutoRate — engine 6.6 currency response (v6)", () => {
  function fxDb(level: string, fx: Record<string, unknown> | null) {
    const updateOne = vi.fn(async () => ({ matchedCount: 1 }));
    const db = {
      collection: (name: string) => ({
        updateOne,
        find: () => ({ toArray: async () => [] }),
        findOne: async () => {
          // Inflation and growth on target: the closed-economy Taylor rule alone
          // leaves the US rate at its 3.0 neutral.
          if (name === "federalBudget") return { economicFactors: { inflationRate: 2.0 } };
          if (name === "gameState") return { nppAutonomyLevel: level };
          if (name === "exchangeRates") return fx;
          return null;
        },
      }),
    } as any;
    return { db, updateOne };
  }
  const bank = () =>
    ({ _id: "b" as any, primeRate: 3.0, lastRateChangeTurn: null, chairMode: "npp" }) as any;
  const falling = { rate: 1.2, rateHistory: [{ turn: 20, rate: 1.0 }] };

  it("hikes against a 20% currency fall at v6 and says so in the record", async () => {
    const { db, updateOne } = fxDb("v6", falling);

    await processNppChairAutoRate(db, bank(), "US" as any, 50, null, false, 2019);

    const op = updateOne.mock.calls[0] as unknown as [unknown, { $set: { primeRate: number } }];
    // Target 3.0 + 1.5 (15 points past the band x 0.1); step 0.5 x 1.5 = 0.75.
    expect(op[1].$set.primeRate).toBe(3.75);
    expect(pushedRecord(updateOne)?.$each[0].reason).toContain("currency down 20%");
  });

  it("ignores the currency below v6", async () => {
    const { db, updateOne } = fxDb("v5", falling);

    await processNppChairAutoRate(db, bank(), "US" as any, 50, null, false, 2019);

    expect(updateOne).not.toHaveBeenCalled();
  });

  it("leaves a pegged currency to the peg", async () => {
    const { db, updateOne } = fxDb("v6", { ...falling, fxRegime: "peg" });

    await processNppChairAutoRate(db, bank(), "US" as any, 50, null, false, 2019);

    expect(updateOne).not.toHaveBeenCalled();
  });
});

describe("processNppCurrencyDefence — engine 6.13 (v6)", () => {
  const chairNppId = new ObjectId();
  function defenceDb(level: string, fx: Record<string, unknown>) {
    const updateOne = vi.fn(async () => ({ matchedCount: 1 }));
    const db = {
      collection: (name: string) => ({
        updateOne,
        find: () => ({ toArray: async () => [] }),
        findOne: async () => {
          if (name === "gameState") return { nppAutonomyLevel: level };
          if (name === "exchangeRates") return fx;
          if (name === "npps") return { name: "Chair NPP" };
          return null;
        },
      }),
    } as any;
    return { db, updateOne };
  }
  const bank = { _id: "b" as any, chairMode: "npp", chairNppId } as any;
  const fallen = { rate: 1.3, baseRate: 1.0, rateHistory: [{ turn: 20, rate: 1.0 }] };

  it("sets a reserve-backed band after a 30% fall at v6", async () => {
    const { db, updateOne } = defenceDb("v6", fallen);

    expect(await processNppCurrencyDefence(db, bank, "US" as any, 50, 2019)).toBe("set");

    const [filter, update] = updateOne.mock.calls[0] as unknown as [any, any];
    expect(filter).toEqual({ _id: "US", interventionPolicy: null });
    const policy = update.$set.interventionPolicy;
    expect(policy.ceiling).toBeCloseTo(1.365, 6);
    expect(policy.floor).toBeCloseTo(1.17, 6);
    expect(policy.setByCharacterName).toBe("Chair NPP (autonomous chair)");
  });

  it("plans rate and band writes from the same preload without database calls", async () => {
    const collection = vi.fn(() => {
      throw new Error("Unexpected database access");
    });
    const db = { collection } as never;
    const inputs: NppChairTurnInputs = {
      budget: undefined,
      nationalMetrics: undefined,
      regions: [],
      exchangeRate: fallen,
      autonomyLevel: "v6",
      chairName: "Chair NPP",
      bankUpdates: [],
      exchangeRateUpdates: [],
    };
    await processNppChairAutoRate(
      db,
      { ...bank, primeRate: 3 },
      "US",
      50,
      null,
      false,
      2019,
      undefined,
      inputs
    );
    expect(await processNppCurrencyDefence(db, bank, "US", 50, 2019, undefined, inputs)).toBe(
      "set"
    );

    expect(inputs.bankUpdates).toEqual([
      expect.objectContaining({
        filter: expect.objectContaining({ primeRate: 3 }),
        update: expect.objectContaining({
          $push: {
            rateHistory: {
              $each: [
                expect.objectContaining({
                  changedByName: "Chair NPP (autonomous chair)",
                }),
              ],
              $slice: -RATE_HISTORY_MAX,
            },
          },
        }),
      }),
    ]);
    expect(inputs.exchangeRateUpdates).toEqual([
      expect.objectContaining({
        filter: { _id: "US", interventionPolicy: null },
        update: {
          $set: expect.objectContaining({
            interventionPolicy: expect.objectContaining({ setByCharacterId: chairNppId }),
          }),
        },
      }),
    ]);
    expect(collection).not.toHaveBeenCalled();
  });

  it("does nothing below v6", async () => {
    const { db, updateOne } = defenceDb("v5", fallen);

    expect(await processNppCurrencyDefence(db, bank, "US" as any, 50, 2019)).toBe("none");
    expect(updateOne).not.toHaveBeenCalled();
  });

  it("releases its own band once the currency settles, and leaves a player's band alone", async () => {
    const settled = { rate: 1.02, baseRate: 1.0, rateHistory: [{ turn: 20, rate: 1.0 }] };
    const own = { setByCharacterId: chairNppId, setAtTurn: 30, lastAdjustedAtTurn: 30 };
    const mine = defenceDb("v6", { ...settled, interventionPolicy: own });
    expect(await processNppCurrencyDefence(mine.db, bank, "US" as any, 50, 2019)).toBe("release");

    const theirs = defenceDb("v6", {
      ...settled,
      interventionPolicy: { ...own, setByCharacterId: new ObjectId() },
    });
    expect(await processNppCurrencyDefence(theirs.db, bank, "US" as any, 50, 2019)).toBe("none");
    expect(theirs.updateOne).not.toHaveBeenCalled();
  });
});

describe("autonomous rate stale-input guards", () => {
  it.each([
    { primeRate: 7 },
    { chairMode: "player" },
    { lastRateChangeTurn: 49 },
    { governmentControlled: true },
  ])("preserves newer bank state %j", async (change) => {
    const context = mockRateDb(
      { economicFactors: { inflationRate: 5 } },
      { economic: { gdpGrowth: { value: 2 } } }
    );
    const memory = createInMemoryDb();
    const bank = { _id: "b", primeRate: 4, lastRateChangeTurn: null, chairMode: "npp" as const };
    memory.seed("centralBanks", [{ ...bank, ...change }]);
    const original = context.db.collection.bind(context.db);
    context.db.collection = ((name: string) =>
      name === "centralBanks"
        ? memory.collection(name)
        : original(name)) as typeof context.db.collection;
    await processNppChairAutoRate(context.db, bank as never, "US", 50, null, false, 2019);
    expect(memory.collection("centralBanks").docs[0]).toEqual({ ...bank, ...change });
  });
});
