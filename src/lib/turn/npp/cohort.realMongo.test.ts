import { ObjectId } from "mongodb";
import { expect, it } from "vitest";
import {
  REAL_MONGO_ENABLED,
  startIsolatedMongod,
  stopIsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { GLUT_STATE_CHANGE_STAGGER, glutStaggerEligible, glutStaggerFilter } from "./cohort";

it.skipIf(!REAL_MONGO_ENABLED)(
  "keeps every eligible company in order and leaves legacy IDs to the application",
  async () => {
    const mongo = await startIsolatedMongod("ahd-npp-cohort-");
    try {
      const rows = mongo.db.collection<{
        _id: ObjectId | string;
        corporationId: ObjectId | string;
      }>("cohorts");
      const ids = Array.from(
        { length: 256 },
        (_, i) => new ObjectId("65abcdef0123456789abcd" + i.toString(16).padStart(2, "0"))
      );
      await rows.insertMany([
        ...ids.map((_id, i) => ({ _id, corporationId: ids[255 - i]! })),
        { _id: "legacy", corporationId: "legacy" },
      ]);
      const all = await rows.find({}).toArray();
      for (let turn = 0; turn < GLUT_STATE_CHANGE_STAGGER; turn++) {
        for (const field of ["_id", "corporationId"] as const) {
          const selected = await rows.find(glutStaggerFilter(turn, field)).toArray();
          const expected = all.filter(
            (row) =>
              typeof row[field] === "string" || glutStaggerEligible(row[field].toString(), turn)
          );
          expect(selected).toEqual(expected);
        }
      }
    } finally {
      await stopIsolatedMongod(mongo);
    }
  }
);
