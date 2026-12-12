import { ObjectId, type Db } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCountryConfig, getRegionalExecutiveOfficeKey } from "@/lib/constants/countries";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { usOmnibusBillTitle } from "@/lib/countries/us/appropriations";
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

  it("leaves a human President in charge of the US omnibus while tabling regional bills and NPP-president omnibuses directly into the House", async () => {
    const db = createInMemoryDb() as unknown as Db;
    const national = db.collection<{ _id: string; legislativeSupply?: unknown }>("federalBudget");
    const regional = db.collection<{ _id: string; legislativeSupply?: unknown }>("stateBudgets");
    await national.insertOne({ _id: "federal" });
    await regional.insertMany(["PA", "TX", "ME"].map((_id) => ({ _id })));
    const governor = new ObjectId();
    const regionalSponsor = new ObjectId();
    const nppPresident = new ObjectId();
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
        _id: nppPresident,
        name: "NPP President",
        party: "1",
        countryId: "US",
        retiredAt: null,
      },
      { _id: other, name: "Foreign member", party: "1", countryId: "CA", retiredAt: null },
    ]);
    const officials = db.collection("electedOfficials");
    const humanPresident = new ObjectId();
    await officials.insertMany([
      { officeType: "president", countryId: "US", characterId: humanPresident },
      { officeType: "house", state: "PA", countryId: "US", characterId: new ObjectId() },
      { officeType: "governor", countryId: "US", state: "PA", characterId: governor },
      { officeType: "stateSenate", countryId: "US", state: "TX", characterId: new ObjectId() },
      { officeType: "centralBankChair", countryId: "US", state: "ME", characterId: new ObjectId() },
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
    const regionalReads = vi.spyOn(regional, "find");
    // Human President owns federal omnibus; only PA regional governor gets a baseline bill.
    expect(await renewUnopposedSupply(db, 4)).toBe(1);
    expect(regionalReads).toHaveBeenCalledTimes(2);
    const bills = db.collection("bills"),
      stateBills = db.collection("stateBills");
    expect(await bills.countDocuments({ countryId: "US" })).toBe(0);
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

    // When the President is an NPP and Congress has humans, the NPP President tables a single
    // four-year omnibus directly into the House (active, bypassing floor leadership gate).
    await officials.updateOne(
      { officeType: "president", countryId: "US" },
      { $set: { characterId: null, isNPP: true, nppId: nppPresident } }
    );
    expect(await renewUnopposedSupply(db, 8)).toBe(1);
    const omnibusBill = await bills.findOne({ countryId: "US", "supplyPlan.kind": "omnibus" });
    expect(omnibusBill).toMatchObject({
      title: usOmnibusBillTitle("omnibus", 40, null),
      status: "active",
      originChamber: "house",
      currentChamber: "house",
      sponsorId: nppPresident,
      supplyPlan: { kind: "omnibus", durationYears: 4, periodStart: 40, lines: [] },
      supplyStatement: { asOfTurn: 8, proposalPeriodStart: 40, currencyCode: "USD" },
    });
    expect(omnibusBill?.floorLeadershipGate).toBeUndefined();
    expect(await national.findOne({ _id: "federal" })).not.toHaveProperty("legislativeSupply");
    expect(await regional.findOne({ _id: "PA" })).not.toHaveProperty("legislativeSupply");

    await stateBills.updateOne({ stateId: "PA" }, { $set: { status: "override_failed" } });
    await officials.deleteOne({ characterId: governor });
    expect(await renewUnopposedSupply(db, 39)).toBe(1);
    expect(await regional.findOne({ _id: "ME" })).toHaveProperty("legislativeSupply");
    expect(await regional.findOne({ _id: "TX" })).not.toHaveProperty("legislativeSupply");
    expect(await regional.findOne({ _id: "PA" })).not.toHaveProperty("legislativeSupply");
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

  it("auto-renews a single four-year federal omnibus for a fully NPP federal government", async () => {
    const db = createInMemoryDb() as unknown as Db;
    const federal = db.collection<{
      _id: string;
      legislativeSupply?: import("./rules").SupplyState;
    }>("federalBudget");
    await federal.insertOne({ _id: "federal" });
    const writes = vi.spyOn(federal, "bulkWrite");
    expect(await renewUnopposedSupply(db, 39, "2027-default", 96)).toBe(1);
    expect(writes).toHaveBeenCalledTimes(1);
    const state = (await federal.findOne({ _id: "federal" }))?.legislativeSupply;
    expect(state?.grants).toHaveLength(1);
    expect(state?.grants[0]).toMatchObject({
      kind: "omnibus",
      durationYears: 4,
      periodStart: 40,
      through: 40 + 4 * 48 - 1,
    });
    expect(state?.presidentialAnchorTurn).toBe(96);
    expect(await renewUnopposedSupply(db, 39, "2027-default", 96)).toBe(0);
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
