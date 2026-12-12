import { MongoClient, ObjectId } from "mongodb";
import { expect, it, vi } from "vitest";
import { migration } from "@/lib/migrations/entries/2026-12-07-federal-appropriations-sponsors";
import { NATIONAL_NPP_IN_FLIGHT } from "@/lib/legislature/rules/nationalPartyNpp";
import {
  FEDERAL_SUPPLY_PARTY_NPP_INDEX,
  NATIONAL_PARTY_NPP_INDEX,
} from "@/lib/legislature/nationalPartyNppIndex";
import { renewUnopposedSupply } from "./automatic";

const port = process.env.AHD_SUPPLY_TEST_MONGO_PORT;

it.skipIf(!port)(
  "files a single NPP presidential omnibus alongside temporary supply while Mongo enforces ordinary and scoped party slots",
  async () => {
    if (!/^\d{1,5}$/.test(port ?? "")) throw new Error("Provide a loopback test port.");
    const client = await MongoClient.connect(`mongodb://127.0.0.1:${port}/?directConnection=true`, {
      serverSelectionTimeoutMS: 3000,
    });
    const db = client.db("supply_package_test_" + new ObjectId().toHexString());
    try {
      vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
      const bills = db.collection("bills");
      const partyBill = {
        countryId: "US",
        sponsorParty: "1",
        nppSponsored: true,
        status: "active",
      };
      const sponsor = new ObjectId();
      const president = new ObjectId();
      const legacy = "bills_active_party_npp";
      await bills.createIndex(
        { countryId: 1, sponsorParty: 1 },
        {
          name: legacy,
          unique: true,
          partialFilterExpression: {
            nppSponsored: true,
            countryId: { $type: "string" },
            sponsorParty: { $type: "string" },
            status: { $in: [...NATIONAL_NPP_IN_FLIGHT] },
          },
        }
      );
      await bills.insertOne({ ...partyBill, sponsorId: sponsor, category: "general" });
      await migration.execute(db, { dryRun: true });
      expect(await bills.indexExists(legacy)).toBe(true);
      await migration.execute(db, { dryRun: false });
      await migration.execute(db, { dryRun: false });
      expect(await bills.indexExists(legacy)).toBe(false);
      expect(
        await bills.indexExists([
          NATIONAL_PARTY_NPP_INDEX.options.name,
          FEDERAL_SUPPLY_PARTY_NPP_INDEX.options.name,
        ])
      ).toBe(true);
      const cr = {
        ...partyBill,
        category: "appropriations",
        sponsorId: sponsor,
        supplyPlan: { kind: "continuation", periodStart: 40, packageId: "defense", lines: [] },
      };
      await bills.insertOne({ ...cr });
      await db
        .collection<{ _id: string; countryId: string }>("federalBudget")
        .insertOne({ _id: "federal", countryId: "US" });
      await db.collection("npps").insertMany([
        {
          _id: sponsor,
          countryId: "US",
          name: "House member",
          party: "1",
          retiredAt: null,
        },
        {
          _id: president,
          countryId: "US",
          name: "NPP President",
          party: "1",
          retiredAt: null,
        },
      ]);
      await db.collection("electedOfficials").insertMany([
        {
          countryId: "US",
          officeType: "president",
          isNPP: true,
          nppId: president,
          characterId: null,
        },
        {
          countryId: "US",
          officeType: "house",
          state: "PA",
          isNPP: false,
          characterId: new ObjectId(),
        },
      ]);
      const raced = await Promise.all([renewUnopposedSupply(db, 4), renewUnopposedSupply(db, 4)]);
      expect(raced[0] + raced[1]).toBe(1);
      expect(await renewUnopposedSupply(db, 4)).toBe(0);
      const omnibusBills = await bills.find({ "supplyPlan.kind": "omnibus" }).toArray();
      expect(omnibusBills).toHaveLength(1);
      expect(omnibusBills[0]).toMatchObject({
        originChamber: "house",
        currentChamber: "house",
        status: "active",
        supplyPlan: { kind: "omnibus", durationYears: 4, escalation: { mode: "none" } },
      });
      await expect(bills.insertOne({ ...partyBill, category: "general" })).rejects.toMatchObject({
        code: 11000,
      });
      await expect(bills.insertOne({ ...cr })).rejects.toMatchObject({ code: 11000 });
      await expect(
        bills.insertOne({ ...cr, supplyPlan: { ...cr.supplyPlan, kind: "annual" } })
      ).resolves.toBeTruthy();
      expect(await bills.countDocuments({})).toBe(4);
    } finally {
      vi.unstubAllEnvs();
      try {
        await db.dropDatabase();
      } finally {
        await client.close();
      }
    }
  }
);
