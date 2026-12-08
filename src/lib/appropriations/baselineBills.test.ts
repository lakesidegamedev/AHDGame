import { ObjectId, type Db } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCountryConfig, getRegionalExecutiveOfficeKey } from "@/lib/constants/countries";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { US_APPROPRIATIONS, usAppropriationBillTitle } from "./rules/usAppropriations";
import { renewUnopposedSupply } from "./automatic";
import { supplyOfficeRole } from "./rules/automaticSupply";

describe("appropriations in partially player-run governments", () => {
  beforeEach(() => vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1"));
  afterEach(() => vi.unstubAllEnvs());

  it("assigns the vote and assent to the appropriate offices and jurisdictions", () => {
    const role = (office: string) =>
      supplyOfficeRole(getCountryConfig("US"), office, getRegionalExecutiveOfficeKey("US"));
    expect(role("house")).toEqual({ level: "national", role: "legislator" });
    expect(role("senate")).toEqual({ level: "national", role: "legislator" });
    expect(role("president")).toEqual({ level: "national", role: "executive" });
    expect(role("governor")).toEqual({ level: "regional", role: "executive" });
    expect(role("stateSenate")).toEqual({ level: "regional", role: "legislator" });
    for (const office of ["supremeCourtJustice", "centralBankChair", "vicePresident"])
      expect(role(office)).toBeUndefined();
  });

  it("tables an ordinary baseline bill early for each executive, protects votes, and honors a rejected bill after the executive leaves", async () => {
    const db = createInMemoryDb() as unknown as Db;
    const national = db.collection<{ _id: string; legislativeSupply?: unknown }>("federalBudget");
    const regional = db.collection<{ _id: string; legislativeSupply?: unknown }>("stateBudgets");
    await national.insertOne({ _id: "federal" });
    await regional.insertMany(["PA", "TX", "ME"].map((_id) => ({ _id })));
    const governor = new ObjectId();
    const regionalSponsor = new ObjectId();
    const nationalSponsor = new ObjectId();
    const other = new ObjectId();
    await db.collection("npps").insertMany([
      {
        _id: regionalSponsor,
        name: "Regional member",
        party: "1",
        countryId: "US",
        retiredAt: null,
      },
      {
        _id: nationalSponsor,
        name: "National member",
        party: "1",
        countryId: "US",
        retiredAt: null,
      },
      { _id: other, name: "Foreign member", party: "1", countryId: "CA", retiredAt: null },
    ]);
    const officials = db.collection("electedOfficials");
    await officials.insertMany([
      { officeType: "president", countryId: "US", characterId: new ObjectId() },
      { officeType: "governor", countryId: "US", state: "PA", characterId: governor },
      { officeType: "stateSenate", countryId: "US", state: "TX", characterId: new ObjectId() },
      { officeType: "centralBankChair", countryId: "US", state: "ME", characterId: new ObjectId() },
      { officeType: "house", state: "PA", countryId: "US", isNPP: true, nppId: nationalSponsor },
      {
        officeType: "stateSenate",
        state: "PA",
        countryId: "US",
        isNPP: true,
        nppId: regionalSponsor,
        seatsHeld: 3,
      },
      {
        officeType: "stateSenate",
        state: "PA",
        countryId: "CA",
        isNPP: true,
        nppId: other,
        seatsHeld: 9,
      },
    ]);
    await db
      .collection("bills")
      .insertOne({
        countryId: "US",
        category: "appropriations",
        status: "active",
        supplyPlan: { kind: "continuation", packageId: "defense", periodStart: 40, lines: [] },
      });
    const nationalReads = vi.spyOn(national, "find");
    const regionalReads = vi.spyOn(regional, "find");
    expect(await renewUnopposedSupply(db, 4)).toBe(13);
    // Each budget owner is read once for eligibility and once for both bills' spending schedules.
    expect(nationalReads).toHaveBeenCalledTimes(2);
    expect(regionalReads).toHaveBeenCalledTimes(2);
    const bills = db.collection("bills"),
      stateBills = db.collection("stateBills");
    const usBills = await bills.find({ countryId: "US", "supplyPlan.kind": "annual" }).toArray();
    expect(usBills.map((b) => b.supplyPlan.packageId).sort()).toEqual(
      US_APPROPRIATIONS.map((p) => p.id).sort()
    );
    for (const bill of usBills)
      expect(bill.title).toBe(usAppropriationBillTitle(bill.supplyPlan.packageId, "annual", 40));
    expect(await bills.findOne({ "supplyPlan.kind": "annual" })).toMatchObject({
      status: "proposed",
      floorLeadershipGate: true,
      currentChamber: "house",
      sponsorId: nationalSponsor,
      votesFor: 0,
      supplyPlan: { kind: "annual", periodStart: 40, lines: [] },
      supplyStatement: { asOfTurn: 4, proposalPeriodStart: 40, currencyCode: "USD" },
    });
    expect(await stateBills.findOne({})).toMatchObject({
      status: "active",
      countryId: "US",
      stateId: "PA",
      sponsorNppId: regionalSponsor,
      votesFor: 3,
      votingEndsOnTurn: 28,
      supplyPlan: { periodStart: 40 },
      supplyStatement: { asOfTurn: 4, proposalPeriodStart: 40, currencyCode: "USD" },
    });
    expect(await renewUnopposedSupply(db, 4)).toBe(0);
    expect(await national.findOne({ _id: "federal" })).not.toHaveProperty("legislativeSupply");
    expect(await regional.findOne({ _id: "PA" })).not.toHaveProperty("legislativeSupply");
    await stateBills.updateOne({ stateId: "PA" }, { $set: { status: "override_failed" } });
    await officials.deleteOne({ characterId: governor });
    expect(await renewUnopposedSupply(db, 39)).toBe(1);
    expect(await regional.findOne({ _id: "ME" })).toHaveProperty("legislativeSupply");
    expect(await regional.findOne({ _id: "TX" })).not.toHaveProperty("legislativeSupply");
    expect(await regional.findOne({ _id: "PA" })).not.toHaveProperty("legislativeSupply");
    expect(await renewUnopposedSupply(db, 40)).toBe(12);
    expect(await renewUnopposedSupply(db, 40)).toBe(0);
    expect(await stateBills.countDocuments({ stateId: "PA" })).toBe(1);
  });

  it("ignores zero-seat legislative rows and keeps legacy individual seats eligible", async () => {
    const db = createInMemoryDb() as unknown as Db;
    await db.collection<{ _id: string }>("stateBudgets").insertOne({ _id: "PA" });
    const officials = db.collection("electedOfficials"),
      nppId = new ObjectId();
    await officials.insertMany([
      {
        officeType: "governor",
        countryId: "US",
        state: "PA",
        characterId: new ObjectId(),
        seatsHeld: 0,
      },
      {
        officeType: "stateSenate",
        countryId: "US",
        state: "PA",
        characterId: new ObjectId(),
        seatsHeld: 0,
      },
      { officeType: "stateSenate", countryId: "US", state: "PA", isNPP: true, nppId, seatsHeld: 0 },
    ]);
    await db
      .collection("npps")
      .insertOne({ _id: nppId, name: "Member", countryId: "US", party: "1", retiredAt: null });
    expect(await renewUnopposedSupply(db, 4)).toBe(0);
    await officials.updateOne({ nppId }, { $unset: { seatsHeld: "" } });
    expect(await renewUnopposedSupply(db, 8)).toBe(1);
    expect(await db.collection("stateBills").findOne({})).toMatchObject({
      sponsorNppId: nppId,
      votesFor: 1,
    });
  });

  it("renews eleven federal accounts with one write when the twelfth has a rejected player bill", async () => {
    const db = createInMemoryDb() as unknown as Db;
    const federal = db.collection<{
      _id: string;
      legislativeSupply?: import("./rules").SupplyState;
    }>("federalBudget");
    await federal.insertOne({ _id: "federal" });
    await db
      .collection("bills")
      .insertOne({
        countryId: "US",
        category: "appropriations",
        status: "failed",
        supplyPlan: { periodStart: 40, kind: "annual", packageId: "defense", lines: [] },
      });
    const writes = vi.spyOn(federal, "bulkWrite");
    expect(await renewUnopposedSupply(db, 39)).toBe(1);
    expect(writes).toHaveBeenCalledTimes(1);
    const grants = (await federal.findOne({ _id: "federal" }))?.legislativeSupply?.grants ?? [];
    expect(grants.map((g) => g.packageId).sort()).toEqual(
      US_APPROPRIATIONS.filter((p) => p.id !== "defense")
        .map((p) => p.id)
        .sort()
    );
    expect(await renewUnopposedSupply(db, 39)).toBe(0);
  });

  it("leaves a human legislature in charge and honors an existing failed funding proposal", async () => {
    const db = createInMemoryDb() as unknown as Db;
    const budgets = db.collection<{ _id: string; legislativeSupply?: unknown }>("federalBudget");
    await budgets.insertOne({ _id: "federal" });
    const officials = db.collection("electedOfficials");
    const senator = new ObjectId();
    await officials.insertMany([
      { countryId: "US", officeType: "senate", characterId: senator },
      { countryId: "US", officeType: "president", characterId: new ObjectId() },
    ]);
    expect(await renewUnopposedSupply(db, 39)).toBe(0);
    await db.collection("bills").insertOne({
      countryId: "US",
      category: "appropriations",
      status: "failed",
      supplyPlan: { kind: "annual", periodStart: 40, lines: [] },
    });
    await officials.deleteMany({});
    expect(await renewUnopposedSupply(db, 39)).toBe(0);
    expect(await renewUnopposedSupply(db, 40)).toBe(0);
    expect(await budgets.findOne({ _id: "federal" })).not.toHaveProperty("legislativeSupply");
  });
});
