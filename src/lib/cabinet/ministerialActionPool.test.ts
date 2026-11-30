import { beforeEach, describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { MINISTERIAL_ACTION_CAP } from "@/lib/constants/cabinetMechanicsTypes";
import { getCalendarDayInTimezone } from "@/lib/time/dailyReset";
import {
  ensureUkSharedPool,
  reconcileUkSharedPool,
  refundMinisterialAction,
  resolveMinisterialRemaining,
  spendMinisterialAction,
  resetMinisterialPools,
  usesSharedMinisterialPool,
} from "./ministerialActionPool";

interface RowDoc {
  _id: ObjectId;
  countryId: string;
  positionId: string;
  characterId: ObjectId | null;
  ministerialActions?: number;
  lastMinisterialActionResetDay?: string;
}

interface CharDoc {
  _id: ObjectId;
  sharedMinisterialActions?: number;
  sharedMinisterialActionResetDay?: string;
  sharedMinisterialActionAccrualTurn?: number;
}

const NOW = new Date("2026-09-17T14:00:00Z");
const TODAY = getCalendarDayInTimezone(NOW);
const YESTERDAY = "2026-09-16";

function setupStore(rows: RowDoc[], chars: CharDoc[]) {
  const db: MockDb = createMockDb();
  const rowStore = new Map(rows.map((row) => [row._id.toString(), { ...row }]));
  const charStore = new Map(chars.map((char) => [char._id.toString(), { ...char }]));

  const matches = (doc: Record<string, unknown>, filter: Record<string, unknown>): boolean =>
    Object.entries(filter).every(([key, value]) => {
      if (key === "$nor")
        return !(value as Record<string, unknown>[]).some((entry) => matches(doc, entry));
      if (key === "$or")
        return (value as Record<string, unknown>[]).some((entry) => matches(doc, entry));
      const actual = doc[key];
      if (value instanceof ObjectId && actual instanceof ObjectId) return value.equals(actual);
      if (value != null && typeof value === "object" && !Array.isArray(value)) {
        const ops = value as Record<string, unknown>;
        if ("$exists" in ops) return (actual !== undefined) === ops.$exists;
        if ("$type" in ops) return ops.$type === "null" && actual === null;
        if ("$gte" in ops) return (actual as number) >= (ops.$gte as number);
        if ("$lt" in ops) {
          if (typeof actual === "number" && typeof ops.$lt === "number") return actual < ops.$lt;
          if (typeof actual === "string" && typeof ops.$lt === "string") return actual < ops.$lt;
          return false;
        }
        if ("$in" in ops) {
          const list = ops.$in as unknown[];
          return list.some((entry) =>
            entry instanceof ObjectId && actual instanceof ObjectId
              ? entry.equals(actual)
              : entry === actual
          );
        }
        if ("$ne" in ops) return actual !== ops.$ne;
        return false;
      }
      return actual === value;
    });

  const applyUpdate = (doc: Record<string, unknown>, update: Record<string, unknown>) => {
    if (update.$inc) {
      for (const [key, delta] of Object.entries(update.$inc as Record<string, number>)) {
        doc[key] = ((doc[key] as number) ?? 0) + delta;
      }
    }
    if (update.$set) Object.assign(doc, update.$set as Record<string, unknown>);
  };

  const members = db.collection("cabinetMembers");
  members.find.mockImplementation((filter: Record<string, unknown> = {}) => {
    const docs = [...rowStore.values()].filter((row) =>
      matches(row as unknown as Record<string, unknown>, filter)
    );
    return { project: () => ({ toArray: async () => docs.map((doc) => ({ ...doc })) }) };
  });
  members.findOne.mockImplementation(async (filter: Record<string, unknown> = {}) => {
    const found = [...rowStore.values()].find((row) =>
      matches(row as unknown as Record<string, unknown>, filter)
    );
    return found ? { ...found } : null;
  });
  members.updateOne.mockImplementation(
    async (filter: Record<string, unknown>, update: Record<string, unknown>) => {
      const found = [...rowStore.values()].find(
        (row) =>
          matches(row as unknown as Record<string, unknown>, filter) &&
          (!(filter.ministerialActions as Record<string, unknown> | undefined)?.$gte ||
            (row.ministerialActions ?? -1) >=
              ((filter.ministerialActions as Record<string, number>).$gte as number))
      );
      if (!found) return { modifiedCount: 0, matchedCount: 0 };
      applyUpdate(found as unknown as Record<string, unknown>, update);
      return { modifiedCount: 1, matchedCount: 1 };
    }
  );
  members.findOneAndUpdate.mockImplementation(
    async (filter: Record<string, unknown>, update: Record<string, unknown>) => {
      const found = [...rowStore.values()].find((row) =>
        matches(row as unknown as Record<string, unknown>, filter)
      );
      if (!found) return null;
      applyUpdate(found as unknown as Record<string, unknown>, update);
      return { ...found };
    }
  );
  members.updateMany.mockImplementation(
    async (filter: Record<string, unknown>, update: Record<string, unknown>) => {
      let count = 0;
      for (const row of rowStore.values()) {
        if (matches(row as unknown as Record<string, unknown>, filter)) {
          applyUpdate(row as unknown as Record<string, unknown>, update);
          count++;
        }
      }
      return { modifiedCount: count, matchedCount: count };
    }
  );
  members.bulkWrite.mockImplementation(
    async (
      operations: {
        updateMany: { filter: Record<string, unknown>; update: Record<string, unknown> };
      }[]
    ) => {
      let modifiedCount = 0;
      for (const { updateMany } of operations) {
        for (const row of rowStore.values())
          if (matches(row as unknown as Record<string, unknown>, updateMany.filter)) {
            applyUpdate(row as unknown as Record<string, unknown>, updateMany.update);
            modifiedCount++;
          }
      }
      return { modifiedCount };
    }
  );

  const characters = db.collection("characters");
  characters.findOne.mockImplementation(async (filter: Record<string, unknown> = {}) => {
    const found = [...charStore.values()].find((char) =>
      matches(char as unknown as Record<string, unknown>, filter)
    );
    return found ? { ...found } : null;
  });
  characters.find.mockImplementation((filter: Record<string, unknown> = {}) => {
    const docs = [...charStore.values()].filter((char) =>
      matches(char as unknown as Record<string, unknown>, filter)
    );
    return { project: () => ({ toArray: async () => docs.map((doc) => ({ ...doc })) }) };
  });
  characters.updateOne.mockImplementation(
    async (filter: Record<string, unknown>, update: Record<string, unknown>) => {
      const found = [...charStore.values()].find((char) =>
        matches(char as unknown as Record<string, unknown>, filter)
      );
      if (!found) return { modifiedCount: 0, matchedCount: 0 };
      applyUpdate(found as unknown as Record<string, unknown>, update);
      return { modifiedCount: 1, matchedCount: 1 };
    }
  );
  characters.findOneAndUpdate.mockImplementation(
    async (filter: Record<string, unknown>, update: Record<string, unknown>) => {
      const found = [...charStore.values()].find((char) =>
        matches(char as unknown as Record<string, unknown>, filter)
      );
      if (!found) return null;
      applyUpdate(found as unknown as Record<string, unknown>, update);
      return { ...found };
    }
  );
  characters.updateMany.mockImplementation(
    async (filter: Record<string, unknown>, update: Record<string, unknown>) => {
      let modifiedCount = 0;
      for (const char of charStore.values())
        if (matches(char as unknown as Record<string, unknown>, filter)) {
          applyUpdate(char as unknown as Record<string, unknown>, update);
          modifiedCount++;
        }
      return { modifiedCount };
    }
  );
  characters.bulkWrite.mockImplementation(
    async (
      operations: {
        updateOne: { filter: Record<string, unknown>; update: Record<string, unknown> };
      }[]
    ) => {
      let modifiedCount = 0;
      for (const { updateOne } of operations) {
        const char = [...charStore.values()].find((item) =>
          matches(item as unknown as Record<string, unknown>, updateOne.filter)
        );
        if (char) {
          applyUpdate(char as unknown as Record<string, unknown>, updateOne.update);
          modifiedCount++;
        }
      }
      return { modifiedCount };
    }
  );

  return { db, rowStore, charStore };
}

function ukRows(holderId: ObjectId): RowDoc[] {
  return [
    {
      _id: new ObjectId(),
      countryId: "UK",
      positionId: "chancellor",
      characterId: holderId,
      ministerialActions: 3,
      lastMinisterialActionResetDay: TODAY,
    },
    {
      _id: new ObjectId(),
      countryId: "UK",
      positionId: "deputy_prime_minister",
      characterId: holderId,
      ministerialActions: MINISTERIAL_ACTION_CAP,
      lastMinisterialActionResetDay: TODAY,
    },
  ];
}

let holderId: ObjectId;

beforeEach(() => {
  holderId = new ObjectId();
});

describe("usesSharedMinisterialPool", () => {
  it("covers UK player rows only, never NPP rows or other countries", () => {
    expect(usesSharedMinisterialPool("UK", { characterId: holderId } as never)).toBe(true);
    expect(usesSharedMinisterialPool("UK", { characterId: null } as never)).toBe(false);
    expect(usesSharedMinisterialPool("DE", { characterId: holderId } as never)).toBe(false);
    expect(usesSharedMinisterialPool("US", { characterId: holderId } as never)).toBe(false);
  });
});

describe("ensureUkSharedPool", () => {
  it("initializes a missing pool from the minimum surviving row balance, never a fresh cap", () => {
    const { db } = setupStore(ukRows(holderId), [{ _id: holderId }]);
    return expect(ensureUkSharedPool(db as unknown as Db, holderId, NOW)).resolves.toEqual({
      remaining: 3,
      resetDay: TODAY,
      version: 0,
    });
  });

  it("leaves an existing character pool untouched", async () => {
    const { db } = setupStore(ukRows(holderId), [
      { _id: holderId, sharedMinisterialActions: 1, sharedMinisterialActionResetDay: YESTERDAY },
    ]);
    await expect(ensureUkSharedPool(db as unknown as Db, holderId, NOW)).resolves.toEqual({
      remaining: 1,
      resetDay: YESTERDAY,
      version: 0,
    });
    expect(db.collectionMocks.characters.updateOne).not.toHaveBeenCalled();
  });
});

describe("spendMinisterialAction", () => {
  it("spends one shared balance and mirrors it to both office rows", async () => {
    const { db, rowStore, charStore } = setupStore(ukRows(holderId), [{ _id: holderId }]);
    const [dept, central] = [...rowStore.values()];
    const spend = await spendMinisterialAction(
      db as unknown as Db,
      "UK",
      { ...dept!, ministerialActions: 3 } as never,
      NOW
    );
    expect(spend).toEqual({ ok: true, remaining: 2, spentDay: TODAY });
    expect(charStore.get(holderId.toString())?.sharedMinisterialActions).toBe(2);
    for (const row of rowStore.values()) {
      expect(row.ministerialActions).toBe(2);
    }
    // Spending from the second office draws the same pool, so both office
    // pages report the same remaining balance.
    const second = await spendMinisterialAction(
      db as unknown as Db,
      "UK",
      { ...central!, ministerialActions: 2 } as never,
      NOW
    );
    expect(second).toEqual({ ok: true, remaining: 1, spentDay: TODAY });
    expect(
      await resolveMinisterialRemaining(db as unknown as Db, "UK", { ...dept! } as never, NOW)
    ).toBe(1);
  });

  it("reports exhaustion on either office once the shared pool hits zero", async () => {
    const { db, charStore } = setupStore(ukRows(holderId), [
      { _id: holderId, sharedMinisterialActions: 0, sharedMinisterialActionResetDay: TODAY },
    ]);
    const row = {
      _id: new ObjectId(),
      countryId: "UK",
      positionId: "chancellor",
      characterId: holderId,
    };
    await expect(
      spendMinisterialAction(db as unknown as Db, "UK", row as never, NOW)
    ).resolves.toEqual({ ok: false, remaining: 0 });
    const central = { ...row, positionId: "deputy_prime_minister" };
    await expect(
      spendMinisterialAction(db as unknown as Db, "UK", central as never, NOW)
    ).resolves.toEqual({ ok: false, remaining: 0 });
    expect(charStore.get(holderId.toString())?.sharedMinisterialActions).toBe(0);
  });

  it("keeps the legacy per-row spend outside the UK and for NPP-held UK rows", async () => {
    const foreignId = new ObjectId();
    const { db, rowStore, charStore } = setupStore(
      [
        {
          _id: new ObjectId(),
          countryId: "DE",
          positionId: "finance_minister",
          characterId: foreignId,
          ministerialActions: 2,
          lastMinisterialActionResetDay: TODAY,
        },
        {
          _id: new ObjectId(),
          countryId: "UK",
          positionId: "chancellor",
          characterId: null,
          ministerialActions: 2,
          lastMinisterialActionResetDay: TODAY,
        },
      ],
      [{ _id: foreignId }]
    );
    const [foreign, npp] = [...rowStore.values()];
    await expect(
      spendMinisterialAction(db as unknown as Db, "DE", { ...foreign! } as never, NOW)
    ).resolves.toEqual({ ok: true, remaining: 1, spentDay: TODAY });
    await expect(
      spendMinisterialAction(db as unknown as Db, "UK", { ...npp! } as never, NOW)
    ).resolves.toEqual({ ok: true, remaining: 1, spentDay: TODAY });
    expect(charStore.get(foreignId.toString())?.sharedMinisterialActions).toBeUndefined();
    expect(db.collectionMocks.characters.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("refunds to the shared pool and mirrors to both rows after a failed order write", async () => {
    const { db, rowStore, charStore } = setupStore(ukRows(holderId), [
      { _id: holderId, sharedMinisterialActions: 2, sharedMinisterialActionResetDay: TODAY },
    ]);
    const [dept] = [...rowStore.values()];
    await refundMinisterialAction(db as unknown as Db, "UK", { ...dept! } as never, TODAY, NOW);
    expect(charStore.get(holderId.toString())?.sharedMinisterialActions).toBe(3);
    for (const row of rowStore.values()) {
      expect(row.ministerialActions).toBe(3);
    }
  });
});

describe("reconcileUkSharedPool", () => {
  it("recomputes the pool from the minimum row so a fresh cap row cannot mint actions", async () => {
    const { db, rowStore, charStore } = setupStore(ukRows(holderId), [{ _id: holderId }]);
    const reconciled = await reconcileUkSharedPool(db as unknown as Db, holderId, NOW);
    expect(reconciled).toEqual({ remaining: 3, resetDay: TODAY });
    expect(charStore.get(holderId.toString())?.sharedMinisterialActions).toBe(3);
    for (const row of rowStore.values()) {
      expect(row.ministerialActions).toBe(3);
    }
  });
});

describe("daily spend and refund races", () => {
  it.each(["US", "UK"])(
    "refills %s at the first request after midnight and rejects an old refund",
    async (country) => {
      const holder = new ObjectId();
      const row: RowDoc = {
        _id: new ObjectId(),
        countryId: country,
        positionId: "minister",
        characterId: holder,
        ministerialActions: 1,
        lastMinisterialActionResetDay: "2026-03-07",
      };
      const chars =
        country === "UK"
          ? [
              {
                _id: holder,
                sharedMinisterialActions: 1,
                sharedMinisterialActionResetDay: "2026-03-07",
              },
            ]
          : [];
      const { db, rowStore, charStore } = setupStore([row], chars);
      const before = new Date("2026-03-08T04:59:59Z");
      const after = new Date("2026-03-08T05:00:00Z");
      const old = await spendMinisterialAction(db as unknown as Db, country, row as never, before);
      expect(old.ok).toBe(true);
      const next = await spendMinisterialAction(db as unknown as Db, country, row as never, after);
      expect(next).toEqual({ ok: true, remaining: 3, spentDay: "2026-03-08" });
      if (!old.ok || !next.ok) throw new Error("expected spends");
      await refundMinisterialAction(
        db as unknown as Db,
        country,
        row as never,
        old.spentDay,
        after
      );
      const current = () =>
        country === "UK"
          ? charStore.get(holder.toString())?.sharedMinisterialActions
          : rowStore.get(row._id.toString())?.ministerialActions;
      expect(current()).toBe(3);
      await refundMinisterialAction(
        db as unknown as Db,
        country,
        row as never,
        next.spentDay,
        after
      );
      await refundMinisterialAction(
        db as unknown as Db,
        country,
        row as never,
        next.spentDay,
        after
      );
      expect(current()).toBe(4);
    }
  );

  it("does not let a delayed UK mirror undo a newer spend", async () => {
    const holder = new ObjectId();
    const rows = ukRows(holder);
    const { db, rowStore } = setupStore(rows, [
      { _id: holder, sharedMinisterialActions: 3, sharedMinisterialActionResetDay: TODAY },
    ]);
    const members = db.collectionMocks.cabinetMembers!;
    const original = members.updateMany.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached!: () => void;
    const delayed = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let held = false;
    members.updateMany.mockImplementation(async (filter, update) => {
      if (
        !held &&
        (update as { $set?: { ministerialActions?: number } }).$set?.ministerialActions === 2
      ) {
        held = true;
        reached();
        await gate;
      }
      return original(filter, update);
    });
    const first = spendMinisterialAction(db as unknown as Db, "UK", rows[0] as never, NOW);
    await delayed;
    const second = await spendMinisterialAction(db as unknown as Db, "UK", rows[1] as never, NOW);
    release();
    await first;
    expect(second).toEqual({ ok: true, remaining: 1, spentDay: TODAY });
    expect([...rowStore.values()].map((r) => r.ministerialActions)).toEqual([1, 1]);
  });

  it("reconciles an additional UK office from the canonical spent balance", async () => {
    const holder = new ObjectId();
    const rows = ukRows(holder);
    const { db, rowStore, charStore } = setupStore(rows, [
      { _id: holder, sharedMinisterialActions: 1, sharedMinisterialActionResetDay: TODAY },
    ]);
    const result = await reconcileUkSharedPool(db as unknown as Db, holder, NOW);
    expect(result.remaining).toBe(1);
    expect(charStore.get(holder.toString())?.sharedMinisterialActions).toBe(1);
    expect([...rowStore.values()].map((r) => r.ministerialActions)).toEqual([1, 1]);
  });
});

describe("daily ministerial refill", () => {
  it("refills once after the Eastern boundary, sharing UK offices and preserving a spend on retry", async () => {
    const holder = new ObjectId();
    const rows = ukRows(holder).map((r) => ({
      ...r,
      ministerialActions: 1,
      lastMinisterialActionResetDay: YESTERDAY,
    }));
    const nonUk: RowDoc = {
      _id: new ObjectId(),
      countryId: "US",
      positionId: "energy",
      characterId: new ObjectId(),
      ministerialActions: 0,
      lastMinisterialActionResetDay: YESTERDAY,
    };
    const { db, rowStore, charStore } = setupStore(
      [...rows, nonUk],
      [{ _id: holder, sharedMinisterialActions: 1, sharedMinisterialActionResetDay: YESTERDAY }]
    );
    await resetMinisterialPools(db as unknown as Db, NOW);
    expect(charStore.get(holder.toString())?.sharedMinisterialActions).toBe(MINISTERIAL_ACTION_CAP);
    expect([...rowStore.values()].map((r) => r.ministerialActions)).toEqual([4, 4, 4]);
    await spendMinisterialAction(db as unknown as Db, "UK", rows[0] as never, NOW);
    await resetMinisterialPools(db as unknown as Db, NOW);
    expect(charStore.get(holder.toString())?.sharedMinisterialActions).toBe(3);
    expect(rows.map((r) => rowStore.get(r._id.toString())?.ministerialActions)).toEqual([3, 3]);
  });

  it("does not reset before midnight, and catches a missed reset across DST", async () => {
    const row: RowDoc = {
      _id: new ObjectId(),
      countryId: "US",
      positionId: "energy",
      characterId: new ObjectId(),
      ministerialActions: 1,
      lastMinisterialActionResetDay: "2026-03-07",
    };
    const { db, rowStore } = setupStore([row], []);
    await resetMinisterialPools(db as unknown as Db, new Date("2026-03-08T04:59:59Z"));
    expect(rowStore.get(row._id.toString())?.ministerialActions).toBe(1);
    await resetMinisterialPools(db as unknown as Db, new Date("2026-03-08T05:00:00Z"));
    expect(rowStore.get(row._id.toString())?.ministerialActions).toBe(4);
    rowStore.get(row._id.toString())!.ministerialActions = 0;
    await resetMinisterialPools(db as unknown as Db, new Date("2026-03-10T04:00:00Z"));
    expect(rowStore.get(row._id.toString())?.ministerialActions).toBe(4);
  });
});
