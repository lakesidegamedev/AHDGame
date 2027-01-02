import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { MIGRATIONS } from "../registry";
import { migration } from "./2027-01-02-banking-recovery-indexes";

describe("2027-01-02-banking-recovery-indexes", () => {
  it("is registered in MIGRATIONS and idempotent", () => {
    expect(MIGRATIONS).toContain(migration);
    expect(migration.idempotent).toBe(true);
  });

  it("creates partial indexes on corporations and bankMoneyMoves", async () => {
    const createIndex = vi.fn().mockResolvedValue("ok");
    const collection = vi.fn(() => ({ createIndex }));
    const result = await migration.execute(
      { collection } as unknown as Db,
      { dryRun: false } as never
    );

    expect(collection).toHaveBeenCalledWith("corporations");
    expect(createIndex).toHaveBeenCalledWith(
      { "bankCharter.resolutionClaimedTurn": 1 },
      {
        name: "corporations_bankCharter_resolutionClaimedTurn",
        partialFilterExpression: { "bankCharter.resolutionClaimedTurn": { $exists: true } },
      }
    );
    expect(collection).toHaveBeenCalledWith("bankMoneyMoves");
    expect(createIndex).toHaveBeenCalledWith(
      { status: 1, createdAt: 1, turn: 1 },
      {
        name: "bankMoneyMoves_open_createdAt_turn",
        partialFilterExpression: { status: { $in: ["open", "partial"] } },
      }
    );
    expect(result.documentsUpdated).toBe(2);
  });

  it("writes nothing on a dry run", async () => {
    const createIndex = vi.fn();
    const result = await migration.execute(
      { collection: () => ({ createIndex }) } as unknown as Db,
      { dryRun: true } as never
    );
    expect(createIndex).not.toHaveBeenCalled();
    expect(result.documentsUpdated).toBe(0);
  });
});
