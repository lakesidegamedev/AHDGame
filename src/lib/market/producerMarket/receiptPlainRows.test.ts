import { describe, expect, it } from "vitest";
import { serializePlainObjectRows, stageDirectRows } from "./receiptPlainRows";

describe("direct receipt staging", () => {
  it("keeps the exact UTF-8 bytes when fragments change string width", async () => {
    const rows = Array.from({ length: 385 }, (_, i) =>
      i === 129 ? "東京" : i === 258 ? "🧱" : i === 384 ? '"\n' : "abc"
    );
    const expected = Buffer.from(JSON.stringify(rows));
    const chunks: Buffer[] = [];
    await stageDirectRows(
      rows.length,
      expected.length + 1,
      (start, end) => JSON.stringify(rows.slice(start, end)).slice(1, -1),
      (bytes) => chunks.push(bytes)
    );
    expect(chunks).toEqual([expected]);
  });

  it("serializes ordinary rows once when a batch crosses a chunk boundary", async () => {
    const rows = Array.from({ length: 1041 }, (_, i) => ({ id: i, value: "東京" }));
    const chunks: Buffer[] = [];
    let serialized = 0;
    const marker = await stageDirectRows(
      rows.length,
      8000,
      (start, end) => {
        serialized += end - start;
        return JSON.stringify(rows.slice(start, end)).slice(1, -1);
      },
      (bytes, ids) => {
        ids.push(String(chunks.length));
        chunks.push(bytes);
      }
    );
    expect(chunks.map((b) => JSON.parse(b.toString()).length)).toEqual([256, 256, 256, 273]);
    expect(chunks.flatMap((b) => JSON.parse(b.toString()))).toEqual(rows);
    expect(marker?.count).toBe(9);
    expect(serialized).toBe(rows.length);
  });
  it("retains the 128-key object fragments and splits unusually wide rows", async () => {
    const keys = Array.from({ length: 530 }, (_, i) => "key" + i);
    const values = keys.map((_, i) => i);
    const sizes: number[] = [];
    const marker = await stageDirectRows(
      keys.length,
      5000,
      (start, end) => serializePlainObjectRows(keys, values, start, end),
      (bytes, ids) => {
        const items = JSON.parse(bytes.toString());
        sizes.push(...items.map((v: object) => Object.keys(v).length));
        ids.push(String(ids.length));
      }
    );
    expect(sizes).toEqual([128, 128, 128, 128, 18]);
    expect(marker?.count).toBe(5);
    const chunks: Buffer[] = [];
    const wide = await stageDirectRows(
      3,
      10,
      (start, end) =>
        Array(end - start)
          .fill('"abcd"')
          .join(","),
      (buf) => chunks.push(buf)
    );
    expect(chunks.map((b) => b.toString())).toEqual(['["abcd"]', '["abcd"]', '["abcd"]']);
    expect(wide?.count).toBe(3);
    expect(
      await stageDirectRows(
        1,
        5,
        () => '"abcd"',
        () => {}
      )
    ).toBeUndefined();
  });
});
