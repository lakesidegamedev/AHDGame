import type { Db } from "mongodb";
import type { KeyedQueue } from "@/lib/turn/settlementLanes";
import { queuedRedemptionHolderKey } from "./queuedPayoutSettlement";
import {
  fenceAndSettleQueuedPayoutBatch,
  settleQueuedPayoutWave,
  type QueuedPayoutBatchInput,
} from "./queuedPayoutBatch";

export function createQueuedPayoutWave(
  db: Db,
  locks: KeyedQueue,
  deferReporting: boolean,
  fundOrder: readonly string[]
) {
  type Pending = { input: QueuedPayoutBatchInput; waveOnly: boolean } & ReturnType<
    typeof Promise.withResolvers<number | null>
  >;
  let pending: Pending[] = [];
  let scheduled = false;
  const order = new Map(fundOrder.map((id, index) => [id, index]));
  const keys = (input: QueuedPayoutBatchInput) =>
    input.members.map(({ entry }) => queuedRedemptionHolderKey(entry));
  const settle = async (rows: Pending[]) => {
    const inputs = rows.map(({ input }) => input);
    let paid: number[] | undefined;
    try {
      paid = await locks.run(inputs.flatMap(keys), () =>
        settleQueuedPayoutWave(db, inputs, deferReporting)
      );
    } catch (error) {
      rows.forEach(({ reject }) => reject(error));
      return;
    }
    if (paid) {
      rows.forEach(({ resolve }, index) => resolve(paid[index]!));
      return;
    }
    await Promise.all(
      rows.map(async ({ input, resolve, reject, waveOnly }) => {
        if (waveOnly) {
          resolve(null);
          return;
        }
        try {
          resolve(await locks.run(keys(input), () => fenceAndSettleQueuedPayoutBatch(db, input)));
        } catch (error) {
          reject(error);
        }
      })
    );
  };
  const drain = async () => {
    while (pending.length) {
      const rows = pending;
      pending = [];
      rows.sort(
        (a, b) => order.get(String(a.input.fund._id))! - order.get(String(b.input.fund._id))!
      );
      await settle(rows);
    }
    scheduled = false;
  };
  return (input: QueuedPayoutBatchInput, waveOnly = false) => {
    // A block of sub-unit quotes has no cash legs. It must not force
    // unrelated funds out of the combined transaction.
    if (!input.members.length) return Promise.resolve(0);
    const result = Promise.withResolvers<number | null>();
    pending.push({ input, waveOnly, ...result });
    if (!scheduled) {
      scheduled = true;
      setImmediate(() => void drain());
    }
    return result.promise;
  };
}
