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
        description: "Internal overview",
        counts: { players: 0, npps: 0, total: 0, alignedTotal: 0 },
        members: null,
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
  it("counts only current visible memberships and hides member identities from guests", async () => {
    const db = createInMemoryDb();
    const selected = new ObjectId(),
      other = new ObjectId(),
      player = new ObjectId(),
      npp = new ObjectId();
    const blocked = new ObjectId(),
      retired = new ObjectId(),
      stale = new ObjectId(),
      foreign = new ObjectId();
    const user = new ObjectId(),
      blockedUser = new ObjectId();
    db.seed("caucuses", [
      {
        _id: selected,
        countryId: "US",
        partyId: "7",
        slug: "a",
        name: "A",
        description: "Our aims",
        disbandedAt: null,
      },
      { _id: other, countryId: "US", partyId: "7", slug: "b", name: "B", disbandedAt: null },
    ]);
    db.seed("characters", [
      {
        _id: player,
        userId: user,
        countryId: "US",
        party: "7",
        factionId: selected,
        name: "Player",
        sequentialId: 1,
      },
      {
        _id: blocked,
        userId: blockedUser,
        countryId: "US",
        party: "7",
        factionId: selected,
        name: "Blocked",
      },
      { _id: stale, userId: user, countryId: "US", party: "7", factionId: other, name: "Stale" },
      {
        _id: foreign,
        userId: user,
        countryId: "US",
        party: "8",
        factionId: selected,
        name: "Former member",
      },
    ]);
    db.seed("users", [{ _id: user }, { _id: blockedUser, isBanned: true }]);
    db.seed("npps", [
      { _id: npp, countryId: "US", party: "7", factionId: other, retiredAt: null, name: "NPP" },
      {
        _id: retired,
        countryId: "US",
        party: "7",
        factionId: selected,
        retiredAt: new Date(),
        name: "Retired",
      },
    ]);
    db.seed("caucusMemberships", [
      ...[player, blocked, stale, foreign].map((id) => ({
        _id: new ObjectId(),
        caucusId: selected,
        countryId: "US",
        partyId: "7",
        status: "active",
        memberType: "character",
        memberId: id,
      })),
      {
        _id: new ObjectId(),
        caucusId: selected,
        countryId: "US",
        partyId: "7",
        status: "active",
        memberType: "npp",
        memberId: retired,
      },
      {
        _id: new ObjectId(),
        caucusId: other,
        countryId: "US",
        partyId: "7",
        status: "active",
        memberType: "npp",
        memberId: npp,
      },
    ]);
    const guest = await loadPublicCaucusOverview(db as unknown as Db, "US", "7", "a");
    expect(guest.selected).toMatchObject({
      description: "Our aims",
      counts: { players: 1, npps: 0, total: 1, alignedTotal: 2 },
      members: null,
    });
    const signedIn = await loadPublicCaucusOverview(db as unknown as Db, "US", "7", "a", true);
    expect(signedIn.selected?.members).toEqual([
      { id: String(player), name: "Player", sequentialId: 1, isNPP: false },
    ]);
    expect(JSON.stringify(signedIn)).not.toContain("Blocked");
    expect(JSON.stringify(signedIn)).not.toContain("Former member");
  });
});
