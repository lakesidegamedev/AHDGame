import { ObjectId } from "mongodb";
import { expect, it, vi } from "vitest";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { readSectorSnapshots } from "./sectorSnapshot";

it.skipIf(!REAL_MONGO_ENABLED)(
  "preserves cursor order and closes raw sector reads on success or failure",
  async () => {
    const mongo = await startIsolatedMongod("ahd-sector-read-", { monitorCommands: true });
    try {
      const { db, client } = mongo;
      const sectors = db.collection("corporateSectors");
      const rows = Array.from({ length: 7 }, (_, i) => ({
        _id: new ObjectId(),
        revenue: 100 - i,
        sectorType: "retail",
      }));
      await sectors.insertMany(rows);
      const read = () =>
        sectors.find<Buffer>({}, { raw: true, batchSize: 3 }).sort({ revenue: -1 });
      let continuations = 0;
      client.on("commandStarted", ({ commandName }) => {
        if (commandName === "getMore") continuations++;
      });
      const cursor = read();
      expect(await readSectorSnapshots(cursor)).toStrictEqual(rows);
      expect(continuations).toBe(2);
      expect(cursor.closed).toBe(true);
      const empty = sectors.find<Buffer>({ revenue: -1 }, { raw: true });
      expect(await readSectorSnapshots(empty)).toEqual([]);
      expect(empty.closed).toBe(true);

      const interrupted = read();
      const next = interrupted.hasNext.bind(interrupted);
      vi.spyOn(interrupted, "hasNext")
        .mockImplementationOnce(next)
        .mockRejectedValueOnce(new Error("interrupted batch"));
      await expect(readSectorSnapshots(interrupted)).rejects.toThrow("interrupted batch");
      expect(interrupted.closed).toBe(true);

      const malformed = read();
      const drain = malformed.readBufferedDocuments.bind(malformed);
      vi.spyOn(malformed, "readBufferedDocuments").mockImplementationOnce(() => {
        const batch = drain();
        batch[0] = Buffer.from([1]);
        return batch;
      });
      await expect(readSectorSnapshots(malformed)).rejects.toThrow();
      // The driver retains a fetched batch locally after killing the server
      // cursor. Its closed getter is true only after that buffer drains.
      expect(malformed.killed).toBe(true);
      expect(malformed.readBufferedDocuments()).toHaveLength(3);
      expect(malformed.closed).toBe(true);
    } finally {
      await stopIsolatedMongod(mongo);
    }
  }
);
