import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";

const announce = vi.hoisted(() => vi.fn());
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/turn/crisisTurn", () => ({ announceCrisisStart: announce }));

import { startDebtCeilingCrisis } from "./debtCeilingCrisis";

describe("startDebtCeilingCrisis", () => {
  it("starts one announced crisis per country and honours the cooldown", async () => {
    const memory = createInMemoryDb();
    memory.seed("gameState", [{ _id: "current", currentTurn: 10 }]);
    memory.seed("crises", []);
    const db = memory as unknown as Db;
    expect(await startDebtCeilingCrisis(db, "UK", 10)).toBe(true);
    expect(await startDebtCeilingCrisis(db, "UK", 11)).toBe(false);
    expect(await startDebtCeilingCrisis(db, "US", 11)).toBe(true);
    const crises = memory.collection("crises").docs;
    expect(crises.map((row) => row.countryIds)).toEqual([["UK"], ["US"]]);
    expect(crises[0]).toMatchObject({ templateKey: "debt_ceiling_crisis", status: "active" });
    expect(announce).toHaveBeenCalledTimes(2);
  });
});
