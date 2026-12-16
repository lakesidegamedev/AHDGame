import { ObjectId } from "mongodb";
import { expect, it, vi } from "vitest";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { processGameHealthSnapshot } from "./gameHealthSnapshot";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));

it.skipIf(!REAL_MONGO_ENABLED)(
  "counts every orphaned candidate even when election references repeat",
  async () => {
    const mongo = await startIsolatedMongod("ahd-candidate-check-");
    try {
      const { db } = mongo;
      const present = new ObjectId();
      const missing = new ObjectId();
      await db.collection("elections").insertOne({ _id: present, status: "completed" });
      await db
        .collection("electionCandidates")
        .insertMany([
          { electionId: present },
          { electionId: present },
          { electionId: missing },
          { electionId: missing },
          { electionId: new ObjectId() },
          { electionId: null },
          {},
        ]);

      await processGameHealthSnapshot(db, 12, 1991, 0, true, []);
      const first = await db.collection("gameHealthSnapshots").findOne({ turn: 12 });
      expect(first?.dataIntegrity.orphanedCandidates).toBe(5);
      await db.collection("elections").insertOne({ _id: missing, status: "completed" });
      await processGameHealthSnapshot(db, 16, 1991, 0, true, []);
      const next = await db.collection("gameHealthSnapshots").findOne({ turn: 16 });
      expect(next?.dataIntegrity.orphanedCandidates).toBe(3);
    } finally {
      await stopIsolatedMongod(mongo);
    }
  },
  60_000
);
