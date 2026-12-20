import { expect, it } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { cabinetContent } from "@/lib/seeds/wiki/content/cabinet";
import { migration } from "./2026-12-20-cabinet-recharge-wiki";

const staleRow =
  "| Cabinet actions (ministerial actions) | Refills to 4 at midnight Eastern Time |";
const staleExample =
  "Say you are confirmed as Secretary of Energy with the full bank of 4 actions. On turn 0 you issue two ministerial orders: the bank drops to 2. Six turns later you have 3, twelve turns later you are back at 4. If you buy an extra action on turn 3 for 10 AP, the bank goes to 3 for that moment, and you can do that once per turn. Each order then runs for 24 turns, so two orders issued on turn 0 stay in force until turn 24 even after the bank refills.";

it("rewrites the stale Cabinet refill copy and keeps the rest of the page", async () => {
  const { db, memory } = createTransactionalMemoryDb();
  const other = "Holding a seat sets your national influence tier.";
  const content = ["intro", staleRow, staleExample, other].join("\n");
  memory.seed("wikiPages", [{ _id: "guide", slug: "cabinet", content }]);
  const read = () => db.collection("wikiPages").findOne({ slug: "cabinet" });
  await migration.execute(db, { dryRun: true });
  expect((await read())?.content).toBe(content);
  expect((await migration.execute(db, { dryRun: false })).documentsUpdated).toBe(1);
  const updated = (await read())?.content;
  expect(updated).toContain(
    "| Cabinet actions (ministerial actions) | Recharges 1 action every 24 turns, up to 4"
  );
  expect(updated).toContain("Charges return one at a time every 24 turns");
  expect(updated).not.toContain("Six turns later you have 3");
  expect(updated).not.toContain("Refills to 4 at midnight Eastern Time");
  expect(updated).toContain(other);
  expect((await migration.execute(db, { dryRun: false })).documentsUpdated).toBe(0);
});

it("seeds the same 24-turn recharge copy for new worlds", () => {
  expect(cabinetContent).toContain(
    "| Cabinet actions (ministerial actions) | Recharges 1 action every 24 turns, up to 4"
  );
  expect(cabinetContent).toContain("Charges return one at a time every 24 turns");
  expect(cabinetContent).not.toContain("Refills to 4 at midnight Eastern Time");
});
