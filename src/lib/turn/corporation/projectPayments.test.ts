import { ObjectId, type Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { loadProjectPayments } from "./projectPayments";

describe("loadProjectPayments", () => {
  it("returns past payments of known companies as positive amounts by country", async () => {
    const known = new ObjectId();
    let filter: Record<string, unknown> = {};
    const db = {
      collection: () => ({
        find: (query: Record<string, unknown>) => {
          filter = query;
          return {
            toArray: async () => [
              { subjectId: known, turn: 99, anchorAmount: -50 },
              { subjectId: new ObjectId(), turn: 99, anchorAmount: -70 },
              { subjectId: known, turn: 98 },
            ],
          };
        },
      }),
    } as unknown as Db;
    const payments = await loadProjectPayments(db, 100, new Map([[known.toString(), "US"]]));
    expect(payments).toEqual([{ countryId: "US", turn: 99, amountAnchor: 50 }]);
    expect(filter.turn).toEqual({ $gte: 76, $lt: 100 });
  });
});
