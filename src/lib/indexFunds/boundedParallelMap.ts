import { runInLanes } from "@/lib/turn/settlementLanes";

/**
 * Map independent async work with a fixed concurrency ceiling while preserving
 * input order in the returned results.
 */
export async function boundedParallelMap<T, R>(
  values: readonly T[],
  concurrency: number,
  mapper: (value: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(values.length);
  const indices = Array.from({ length: values.length }, (_, index) => index);
  await runInLanes(indices, Math.max(1, Math.floor(concurrency)), async (index) => {
    results[index] = await mapper(values[index]!, index);
  });
  return results;
}
