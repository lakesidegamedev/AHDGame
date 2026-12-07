import type {
  AnyBulkWriteOperation,
  BulkWriteOptions,
  Collection,
  Document,
  Filter,
  UpdateFilter,
} from "mongodb";
import { representedCashDelta } from "@/lib/banking/rules/representedCashDelta";

/** A missing or imprecisely credited account must roll the surrounding settlement back. */
export async function applySettlementPayouts<T extends Document>(
  collection: Collection<T>,
  operations: AnyBulkWriteOperation<T>[],
  options?: Pick<BulkWriteOptions, "session">
): Promise<void> {
  if (!operations.length) return;
  const guarded = operations.map((operation) => {
    if (!("updateOne" in operation) || Array.isArray(operation.updateOne.update))
      throw new Error("Unsupported settlement payout");
    const update = operation.updateOne.update as UpdateFilter<T>;
    const checks = Object.entries(update.$inc ?? {}).map(([path, amount]) => {
      if (typeof amount !== "number") throw new Error("Invalid settlement payout");
      return representedCashDelta(path, amount);
    });
    return {
      updateOne: {
        ...operation.updateOne,
        filter: { $and: [operation.updateOne.filter, ...checks] } as Filter<T>,
      },
    };
  });
  const result = await collection.bulkWrite(guarded, options);
  if (result.matchedCount !== operations.length)
    throw new Error("A settlement payment account is missing or cannot represent its payout");
}
