import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  binaryTableDictionaryId,
  decodeBinaryTable,
  decodeBinaryTableDictionary,
  encodeBinaryTable,
} from "./receiptBinaryTables";

function roundTrip(chunks: Buffer[]): Record<string, unknown>[] {
  const dictionaries = new Map(
    chunks
      .filter((chunk) => chunk[5] === 0)
      .map(
        (chunk) =>
          [
            createHash("sha256").update(chunk).digest("hex"),
            decodeBinaryTableDictionary(chunk),
          ] as const
      )
  );
  return chunks
    .filter((chunk) => chunk[5] === 1)
    .flatMap((chunk) => {
      const dictionary = dictionaries.get(binaryTableDictionaryId(chunk));
      if (!dictionary) throw new Error("Missing test dictionary");
      return decodeBinaryTable(chunk, dictionary);
    });
}

describe("binary receipt tables", () => {
  it("reuses string list and group metadata across segments", () => {
    const values = Array.from({ length: 64 }, (_, index) => `offer-${index}`);
    let validations = 0;
    const shared = new Proxy(values, {
      get(target, key, receiver) {
        if (key === "every") validations++;
        return Reflect.get(target, key, receiver);
      },
    });
    let groupKeyReads = 0;
    const spendGroup = new Proxy(
      { maximumSpend: 10, id: "shared-spend" },
      {
        ownKeys(target) {
          groupKeyReads++;
          return Reflect.ownKeys(target);
        },
      }
    );
    const rows = Array.from({ length: 20_001 }, (_, index) => ({
      id: `order-${index}`,
      eligibleOfferIds: shared,
      spendGroup,
    }));
    const chunks = encodeBinaryTable(rows);
    expect(chunks).not.toBeNull();
    expect(validations).toBe(1);
    expect(groupKeyReads).toBe(2);
    const decoded = roundTrip(chunks!);
    expect(decoded).toHaveLength(rows.length);
    expect(decoded[0]).toEqual(rows[0]);
    expect(decoded[10_000]).toEqual(rows[10_000]);
    expect(decoded[20_000]).toEqual(rows[20_000]);
  });

  it("preserves heterogeneous shapes, omitted values and key order", () => {
    const rows = Array.from({ length: 150 }, (_, index) => {
      if (index % 3 === 0) return { id: `row-${index}`, amount: null, active: true };
      if (index % 3 === 1) return { active: false, id: `row-${index}`, amount: index };
      return { id: `row-${index}`, amount: undefined, active: true };
    });
    const chunks = encodeBinaryTable(rows);
    expect(chunks).not.toBeNull();
    expect(roundTrip(chunks!)).toEqual(
      rows.map((row) => JSON.parse(JSON.stringify(row)) as Record<string, unknown>)
    );
  });

  it("splits a growing header before it exceeds the decode limit and streams chunks", () => {
    const rows = Array.from({ length: 14_000 }, (_, index) => ({
      id: `order-${index}`,
      note: `${index}-${"x".repeat(300)}`,
    }));
    const streamed: Buffer[] = [];
    const returned = encodeBinaryTable(rows, undefined, (chunk) => streamed.push(chunk));
    expect(returned).toEqual([]);
    expect(streamed.filter((chunk) => chunk[5] === 0).length).toBeGreaterThan(1);
    expect(streamed.every((chunk) => chunk.length <= 4 * 1024 * 1024)).toBe(true);
    expect(roundTrip(streamed)).toEqual(rows);
  });
});
