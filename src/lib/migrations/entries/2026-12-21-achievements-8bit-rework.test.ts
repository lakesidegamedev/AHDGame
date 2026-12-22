import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { migration } from "./2026-12-21-achievements-8bit-rework";

describe("2026-12-21-achievements-8bit-rework migration", () => {
  it("syncs definitions, repairs missing userId/names, and backfills retired recap awards", async () => {
    const { db, memory } = createTransactionalMemoryDb();
    const userId = new ObjectId();
    const retiredCharId = new ObjectId();
    const existingAchId = new ObjectId();

    memory.seed("users", [{ _id: userId, patreonTier: "supporter-plus" }]);
    memory.seed("achievements", [
      { _id: existingAchId, slug: "first_fundraise", name: "Old Name", icon: "HandCoins" },
    ]);
    memory.seed("retiredCharacters", [
      {
        _id: new ObjectId(),
        userId,
        characterId: retiredCharId,
        iteration: { type: "Beta", number: 2 },
        snapshot: {
          name: "Jordan Hayes",
          currentOffice: { type: "primeMinister" },
          stats: { enactedBills: 5 },
          careerHistory: [{ type: "elected", office: { type: "primeMinister" } }],
        },
        recap: {
          actions: { total: 120, byType: { fundraise: 10, advertise: 4 } },
          elections: { entered: 3, won: 3, lost: 0 },
          bills: { sponsored: 10, passed: 5 },
          social: { subscribers: 6, posts: 2, likes: 10 },
        },
      },
    ]);
    memory.seed("characterAchievements", [
      {
        _id: new ObjectId(),
        characterId: retiredCharId,
        achievementId: existingAchId,
        earnedAt: new Date("2026-06-01"),
      },
    ]);

    const dry = await migration.execute(db, { dryRun: true });
    expect(dry.documentsUpdated).toBe(0);

    const applied = await migration.execute(db, { dryRun: false });
    expect(applied.documentsUpdated).toBeGreaterThan(0);

    const defs = await db.collection("achievements").find({}).toArray();
    expect(defs).toHaveLength(100);
    expect(defs.find((d) => d.slug === "first_fundraise")?.icon).toBe("pixel_first_fundraise");

    const rows = await db.collection("characterAchievements").find({}).toArray();
    const repaired = rows.find((r) => r.achievementId.equals(existingAchId));
    expect(repaired?.userId).toEqual(userId);
    expect(repaired?.characterName).toBe("Jordan Hayes");

    const slugById = new Map(defs.map((d) => [d._id.toString(), d.slug as string]));
    const slugs = new Set(rows.map((r) => slugById.get(r.achievementId.toString())));
    expect(slugs.has("beta2_veteran")).toBe(true);
    expect(slugs.has("patreon_supporter_plus")).toBe(true);
    expect(slugs.has("head_of_government")).toBe(true);
    expect(slugs.has("prolific_lawmaker")).toBe(true);
    expect(slugs.has("veteran_legislator")).toBe(true);
    expect(slugs.has("century_club")).toBe(true);
  });
});
