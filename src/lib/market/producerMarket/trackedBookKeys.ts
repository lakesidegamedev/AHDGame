/**
 * Books that hold at least one order or spill fill for a tracked buyer. Other
 * books cannot change a tracked buyer's stock or pools, so replay skips them.
 */
export function collectTrackedBookKeys(input: {
  orders: readonly { commodity: string; book: string }[];
  orderAccountIdx: ArrayLike<number>;
  selectedBuyers: Uint8Array;
  binary: { fillsU32: Uint32Array; books: readonly string[] } | undefined;
  fills: readonly { spillBook?: string; orderId: string }[];
  orderIdxById: ReadonlyMap<string, number>;
  fillCount: number;
  resolveBinaryOrderIndex: (rawSlot: number) => number;
}): Set<string> {
  const keys = new Set<string>();
  const orderCount = input.orders.length;
  const tracked = new Uint8Array(orderCount);
  for (let i = 0; i < orderCount; i++) {
    if (input.selectedBuyers[input.orderAccountIdx[i]!] !== 1) continue;
    tracked[i] = 1;
    const o = input.orders[i]!;
    keys.add(`${o.commodity}\0${o.book}`);
  }
  if (keys.size === 0) return keys;
  if (input.binary) {
    const words = input.binary.fillsU32;
    for (let f = 0; f < input.fillCount; f++) {
      const u = f * 8;
      const spillIdx = words[u + 5]!;
      if (spillIdx === 0xffffffff) continue;
      const ord = input.resolveBinaryOrderIndex(words[u]!);
      if (tracked[ord] === 1) {
        keys.add(`${input.orders[ord]!.commodity}\0${input.binary.books[spillIdx]!}`);
      }
    }
    return keys;
  }
  for (let f = 0; f < input.fillCount; f++) {
    const fill = input.fills[f]!;
    if (!fill.spillBook) continue;
    const ord = input.orderIdxById.get(fill.orderId);
    if (ord !== undefined && tracked[ord] === 1) {
      keys.add(`${input.orders[ord]!.commodity}\0${fill.spillBook}`);
    }
  }
  return keys;
}
