import { ObjectId, type Db } from "mongodb";
import { describe, expect, it } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { loadPublicCaucusOverview } from "./publicOverview";

describe("public caucus overview", () => {
  it("resolves current and old links while publishing only overview fields", async () => {
    const db = createInMemoryDb();
    const caucusId = new ObjectId();
    const chairId = new ObjectId();
    const positionId = new ObjectId();
    const caucus = {
      _id: caucusId,
      countryId: "US",
      partyId: "7",
      slug: "reform",
      previousSlugs: ["old-reform"],
      name: "Reform",
      description: "Internal overview",
      logoUrl: "/reform.png",
      chairId,
      disbandedAt: null,
      treasury: 100,
      whipMode: "hard",
      discordInviteUrl: "private-invite",
      relationships: ["private-relationship"],
    };
    db.seed("caucuses", [
      caucus,
      { ...caucus, _id: new ObjectId(), countryId: "UK", slug: "foreign" },
      { ...caucus, _id: new ObjectId(), partyId: "8", slug: "other-party" },
      { ...caucus, _id: new ObjectId(), disbandedAt: new Date(), slug: "disbanded" },
    ]);
    db.seed("characters", [{ _id: chairId, name: "Riley Jones", campaignFunds: 250 }]);
    db.seed("caucusPolicyPositions", [
      { _id: positionId, caucusId, topic: "Trade", stance: "Support", note: "Private remarks" },
      { _id: new ObjectId(), caucusId: new ObjectId(), topic: "Foreign", stance: "Oppose" },
    ]);
    const database = db as unknown as Db;
    const summary = { slug: "reform", name: "Reform", logoUrl: "/reform.png" };
    const expected = {
      caucuses: [summary],
      selected: {
        ...summary,
        chairName: "Riley Jones",
        viceChairName: null,
        positions: [{ id: String(positionId), topic: "Trade", stance: "Support" }],
      },
    };
    await expect(loadPublicCaucusOverview(database, "US", "7", "reform")).resolves.toEqual(
      expected
    );
    await expect(loadPublicCaucusOverview(database, "US", "7", "old-reform")).resolves.toEqual(
      expected
    );
    await expect(loadPublicCaucusOverview(database, "US", "7", "foreign")).resolves.toEqual({
      caucuses: [summary],
      selected: null,
    });
  });
});
