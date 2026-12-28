import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { getLowerChamberOfficeType } from "@/lib/legislature/chamberOfficeType";
import { loadEuropeanTreatyBrief, sponsorEuropeanTreaty } from "./europeanTreaties";

async function world(preset = "1953-default") {
  const db = createInMemoryDb() as unknown as Db;
  await db
    .collection<{ _id: string }>("gameState")
    .insertOne({ _id: "current", preset, currentTurn: 100, currentYear: 1953 } as never);
  const deputy = new ObjectId();
  const rival = new ObjectId();
  await db.collection("npps").insertMany([
    { _id: deputy, name: "Governing Deputy", party: "1", countryId: "FR" },
    { _id: rival, name: "Opposition Deputy", party: "2", countryId: "FR" },
  ]);
  await db.collection("electedOfficials").insertMany([
    { countryId: "FR", officeType: getLowerChamberOfficeType("FR"), nppId: rival },
    { countryId: "FR", officeType: getLowerChamberOfficeType("FR"), nppId: deputy },
  ]);
  return { db, deputy };
}

const request = {
  countryId: "FR" as const,
  party: "1",
  treaty: "economic_community" as const,
  action: "propose" as const,
  reason: "A common market binds the neighbours.",
  turn: 100,
  now: new Date("2026-12-28T12:00:00Z"),
};

describe("AI leaders and the European treaties", () => {
  it("reports the treaties and only the decisions open to that country", async () => {
    const { db } = await world();
    const france = await loadEuropeanTreatyBrief(db, "FR");
    expect(france?.treaties.find((t) => t.treaty === "coal_steel")?.parties).toContain("FR");
    expect(france?.options).toContainEqual({ treaty: "economic_community", action: "propose" });
    const america = await loadEuropeanTreatyBrief(db, "US");
    expect(america?.options).toEqual([]);
  });

  it("says nothing about treaties in a world without them", async () => {
    const { db } = await world("2027-default");
    expect(await loadEuropeanTreatyBrief(db, "FR")).toBeNull();
    expect(await sponsorEuropeanTreaty(db, request)).toMatchObject({ ok: false });
  });

  it("introduces an ordinary bill through a seated member of the leader's party", async () => {
    const { db, deputy } = await world();
    expect(await sponsorEuropeanTreaty(db, request)).toEqual({
      ok: true,
      sponsorName: "Governing Deputy",
    });
    const bill = await db.collection("bills").findOne({ countryId: "FR" });
    expect(String(bill?.sponsorId)).toBe(String(deputy));
    expect(bill?.status).toBe("active");
    expect(bill?.provisions).toEqual([
      { type: "european_treaty", treaty: "economic_community", action: "propose" },
    ]);
    // One question at a time.
    expect(await sponsorEuropeanTreaty(db, request)).toMatchObject({ ok: false });
  });

  it("refuses decisions the country cannot take and parties without a seat", async () => {
    const { db } = await world();
    expect(await sponsorEuropeanTreaty(db, { ...request, countryId: "US" })).toMatchObject({
      ok: false,
    });
    expect(await sponsorEuropeanTreaty(db, { ...request, party: "9" })).toMatchObject({
      ok: false,
    });
    expect(await db.collection("bills").countDocuments({})).toBe(0);
  });
});
