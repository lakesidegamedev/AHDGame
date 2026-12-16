import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { loadCaucusAffiliations, loadProfileCaucusAffiliation } from "./affiliations";

describe("caucus affiliations", () => {
  it("includes only active memberships in active matching caucuses and honors the current pointer", async () => {
    const db = createInMemoryDb();
    const active = new ObjectId(),
      disbanded = new ObjectId(),
      foreign = new ObjectId();
    const player = new ObjectId(),
      npp = new ObjectId(),
      stale = new ObjectId(),
      removed = new ObjectId(),
      other = new ObjectId();
    db.seed("caucuses", [
      {
        _id: active,
        countryId: "US",
        partyId: "7",
        disbandedAt: null,
        slug: "reform",
        name: "Reform",
        color: "#123456",
      },
      {
        _id: disbanded,
        countryId: "US",
        partyId: "7",
        disbandedAt: new Date(),
        slug: "old",
        name: "Old",
      },
      {
        _id: foreign,
        countryId: "UK",
        partyId: "7",
        disbandedAt: null,
        slug: "foreign",
        name: "Foreign",
      },
    ]);
    db.seed("caucusMemberships", [
      {
        _id: new ObjectId(),
        countryId: "US",
        partyId: "7",
        status: "active",
        memberType: "character",
        memberId: player,
        caucusId: active,
      },
      {
        _id: new ObjectId(),
        countryId: "US",
        partyId: "7",
        status: "active",
        memberType: "npp",
        memberId: npp,
        caucusId: active,
      },
      {
        _id: new ObjectId(),
        countryId: "US",
        partyId: "7",
        status: "active",
        memberType: "character",
        memberId: stale,
        caucusId: disbanded,
      },
      {
        _id: new ObjectId(),
        countryId: "US",
        partyId: "7",
        status: "removed",
        memberType: "character",
        memberId: removed,
        caucusId: active,
      },
      {
        _id: new ObjectId(),
        countryId: "US",
        partyId: "7",
        status: "active",
        memberType: "character",
        memberId: other,
        caucusId: foreign,
      },
    ]);
    const result = await loadCaucusAffiliations(db as unknown as Db, "US", "7", [
      { id: player, memberType: "character", factionId: active },
      { id: npp, memberType: "npp", factionId: active },
      { id: stale, memberType: "character", factionId: disbanded },
      { id: removed, memberType: "character", factionId: active },
      { id: other, memberType: "character", factionId: foreign },
    ]);
    expect([...result.keys()].sort()).toEqual([`character:${player}`, `npp:${npp}`].sort());
    expect(result.get(`character:${player}`)?.name).toBe("Reform");
    const subject = { _id: player, countryId: "US" as const, party: "7", factionId: active };
    expect(
      await loadProfileCaucusAffiliation(db as unknown as Db, false, subject, true)
    ).toBeNull();
    expect(
      (await loadProfileCaucusAffiliation(db as unknown as Db, true, subject, true))?.name
    ).toBe("Reform");
    const nppSubject = { ...subject, _id: npp };
    expect(
      await loadProfileCaucusAffiliation(db as unknown as Db, true, nppSubject, true, "npp")
    ).toMatchObject({ name: "Reform" });
    expect(
      await loadProfileCaucusAffiliation(db as unknown as Db, false, nppSubject, true, "npp")
    ).toBeNull();
    expect(
      await loadProfileCaucusAffiliation(db as unknown as Db, true, subject, false)
    ).toBeNull();
    expect(
      (
        await loadCaucusAffiliations(db as unknown as Db, "US", "7", [
          { id: player, memberType: "character", factionId: disbanded },
        ])
      ).size
    ).toBe(0);
  });
});
