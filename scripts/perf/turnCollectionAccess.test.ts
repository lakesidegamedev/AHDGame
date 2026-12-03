import { expect, it } from "vitest";
import { runInAuditContext } from "../../src/lib/observability/context";
import { observePhaseCollections } from "./turnCollectionAccess";

it("attributes overlapping phases and includes lookup sources and merge targets", async () => {
  const access = observePhaseCollections("bench");
  const read = () =>
    access.commandStarted({
      databaseName: "bench",
      commandName: "aggregate",
      command: {
        aggregate: "orders",
        pipeline: [
          {
            $facet: {
              candidates: [
                { $lookup: { from: "offers", pipeline: [{ $unionWith: "reserveOffers" }] } },
              ],
            },
          },
          { $merge: { into: { db: "bench", coll: "quotes" } } },
        ],
      },
    });
  await Promise.all([
    runInAuditContext("turn:381:price", async () => {
      await Promise.resolve();
      read();
    }),
    runInAuditContext("turn:381:issue", async () => {
      await Promise.resolve();
      access.commandStarted({
        databaseName: "bench",
        commandName: "update",
        command: { update: "offers" },
      });
    }),
  ]);
  read();
  expect(access.snapshot()).toEqual({
    price: { reads: ["offers", "orders", "reserveOffers"], writes: ["quotes"], otherCommands: [] },
    issue: { reads: [], writes: ["offers"], otherCommands: [] },
  });
});
