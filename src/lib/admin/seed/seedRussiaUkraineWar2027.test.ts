import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { RUSSIA_UKRAINE_WAR_2027_ID, seedRussiaUkraineWar2027 } from "./seedRussiaUkraineWar2027";

async function seedCombatants(db: Db) {
  await db.collection("states").insertMany([
    { _id: "CEN", countryId: "RU", name: "Central Russia" },
    { _id: "UKR_KYI", countryId: "UKR", name: "Kyiv" },
  ] as never);
  await db.collection("militaryUnits").insertMany([
    {
      _id: new ObjectId(),
      countryId: "RU",
      theaterId: "reserve",
      assignedGeneralId: null,
      basePower: 40,
      posture: "standard",
    },
    {
      _id: new ObjectId(),
      countryId: "RU",
      theaterId: "reserve",
      assignedGeneralId: null,
      basePower: 60,
      posture: "standard",
    },
    {
      _id: new ObjectId(),
      countryId: "UKR",
      theaterId: "reserve",
      assignedGeneralId: null,
      basePower: 35,
      posture: "standard",
    },
    {
      _id: new ObjectId(),
      countryId: "UKR",
      theaterId: "reserve",
      assignedGeneralId: null,
      basePower: 55,
      posture: "standard",
    },
  ] as never);
}

describe("seedRussiaUkraineWar2027", () => {
  it("is a no-op outside 2027-default", async () => {
    const db = createInMemoryDb() as unknown as Db;
    await seedCombatants(db);
    const logs: string[] = [];
    expect(await seedRussiaUkraineWar2027(db, (m) => logs.push(m), "1979-default")).toBeNull();
    expect(await db.collection("conflicts").countDocuments({})).toBe(0);
  });

  it("seeds an active RU vs UKR war with deployed units from both sides and is idempotent", async () => {
    const db = createInMemoryDb() as unknown as Db;
    await seedCombatants(db);
    const logs: string[] = [];

    const first = await seedRussiaUkraineWar2027(db, (m) => logs.push(m), "2027-default");
    expect(first).not.toBeNull();
    expect(first?._id).toBe(RUSSIA_UKRAINE_WAR_2027_ID);
    expect(first?.status).toBe("active");
    expect(first?.type).toBe("interstate");
    expect(first?.hostCountry).toBe("UKR");
    expect(first?.sideA.countries).toEqual(["RU"]);
    expect(first?.sideB.countries).toEqual(["UKR"]);
    expect(first?.control).toBe(82);
    expect(first?.controlStart).toBe(100);
    expect(first?.intensity).toBe(75);
    expect(first?.createdBy).toBe("seed");

    const ruDeployed = await db
      .collection("militaryUnits")
      .countDocuments({ countryId: "RU", theaterId: RUSSIA_UKRAINE_WAR_2027_ID });
    const ukrDeployed = await db
      .collection("militaryUnits")
      .countDocuments({ countryId: "UKR", theaterId: RUSSIA_UKRAINE_WAR_2027_ID });
    expect(ruDeployed).toBeGreaterThanOrEqual(1);
    expect(ukrDeployed).toBeGreaterThanOrEqual(1);

    // Calling again is strictly idempotent (no duplicate conflict docs).
    const second = await seedRussiaUkraineWar2027(db, (m) => logs.push(m), "2027-default");
    expect(second?._id).toBe(RUSSIA_UKRAINE_WAR_2027_ID);
    expect(await db.collection("conflicts").countDocuments({})).toBe(1);
  });

  it("skips when RU or UKR states are missing", async () => {
    const db = createInMemoryDb() as unknown as Db;
    await db.collection("states").insertOne({ _id: "CEN", countryId: "RU" } as never);
    const logs: string[] = [];
    expect(await seedRussiaUkraineWar2027(db, (m) => logs.push(m), "2027-default")).toBeNull();
    expect(await db.collection("conflicts").countDocuments({})).toBe(0);
  });
});
