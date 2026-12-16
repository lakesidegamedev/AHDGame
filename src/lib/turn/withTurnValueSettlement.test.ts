import { MongoServerError } from "mongodb";
import { expect, it, vi } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { TurnMustStopError } from "./turnMustStop";
import { withTurnValueSettlement } from "./withTurnValueSettlement";

function fixture() {
  const { db, memory } = createTransactionalMemoryDb();
  memory.seed("gameState", [{ _id: "current", resetWorldId: "test" }]);
  const session = db.client.startSession();
  vi.spyOn(db.client, "startSession").mockReturnValueOnce(session);
  return { db, memory, session };
}

it("keeps the payout mandatory if the driver's transaction deadline expires", async () => {
  const { db, memory, session } = fixture();
  const conflict = new MongoServerError({ message: "write conflict", code: 112 });
  conflict.addErrorLabel("TransientTransactionError");
  const expired = new Error("transaction timed out");
  const attempt = session.withTransaction.bind(session);
  vi.spyOn(session, "withTransaction").mockImplementation(async (run) => {
    try {
      return await attempt(run);
    } catch (error) {
      expect(error).toBe(conflict);
      throw expired;
    }
  });
  const work = vi.fn(async () => {
    throw new TurnMustStopError("incomePayout", conflict);
  });
  await expect(withTurnValueSettlement(db, "savings-interest", 12, work)).rejects.toMatchObject({
    name: "TurnMustStopError",
    phase: "incomePayout",
    cause: expired,
  });
  expect(work).toHaveBeenCalledOnce();
  expect(memory.collection("bankMoneyMoves").docs).toHaveLength(0);
});

it.each([
  [],
  ["UnknownTransactionCommitResult"],
  ["TransientTransactionError", "UnknownTransactionCommitResult"],
])("preserves a stop on an unlabelled conflict or uncertain commit, case %#", async (...labels) => {
  const { db, session } = fixture();
  const conflict = new MongoServerError({ message: "write conflict", code: 112 });
  for (const label of labels) conflict.addErrorLabel(label);
  const stop = new TurnMustStopError("incomePayout", conflict);
  const attempt = session.withTransaction.bind(session);
  vi.spyOn(session, "withTransaction").mockImplementation(async (run) => {
    try {
      return await attempt(run);
    } catch (error) {
      expect(error).toBe(stop);
      throw error;
    }
  });
  await expect(
    withTurnValueSettlement(db, "savings-interest", 12, async () => {
      throw stop;
    })
  ).rejects.toBe(stop);
});
