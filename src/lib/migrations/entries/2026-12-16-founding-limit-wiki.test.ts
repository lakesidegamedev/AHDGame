import { expect, it } from "vitest";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { corporationsContent } from "@/lib/seeds/wiki/content/corporations";
import { migration } from "./2026-12-16-founding-limit-wiki";

it.each([
  "You can optionally commit up to **₳50,000,000** in additional starting capital, deducted from your personal cash.",
  "You can optionally raise the starting treasury as high as **₳50,000,000**; everything above the ₳1,000,000 baseline is deducted from your personal cash on top of the fee.",
])("updates only the founding limit on an existing page", async (paragraph) => {
  const { db, memory } = createTransactionalMemoryDb();
  const other = "Share issuance stays at ₳50,000,000.";
  const content = ["starting treasury up to ₳50,000,000", paragraph, other].join("\n");
  memory.seed("wikiPages", [{ _id: "guide", slug: "corporations", content }]);
  const read = () => db.collection("wikiPages").findOne({ slug: "corporations" });
  await migration.execute(db, { dryRun: true });
  expect((await read())?.content).toBe(content);
  expect((await migration.execute(db, { dryRun: false })).documentsUpdated).toBe(1);
  const updated = (await read())?.content;
  expect(updated).toContain("starting treasury up to ₳200,000,000");
  expect(updated).toContain("total starting treasury of up to **₳200,000,000**");
  expect(updated).toContain(other);
  expect((await migration.execute(db, { dryRun: false })).documentsUpdated).toBe(0);
});

it("seeds the same total treasury limit for new worlds", () => {
  expect(corporationsContent).toContain("total starting treasury of up to **₳200,000,000**");
});
