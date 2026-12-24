import { afterEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { makeCharacter } from "@/lib/test-utils/factories";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { RESET_V2_SEED_REVISION } from "@/lib/resetVersions/rules";
import type { Bill } from "@/lib/db/types/legislation";
import type { AnnualAppropriationCountry } from "./rules/annualAppropriations";
import { enactNationalAnnualBudget, findEnactedAnnualBudget } from "./annualBudgetRecords";
import { loadNationalAppropriationReduction } from "./nationalAppropriationForecast";
import { normalizeFederalSpending } from "./spending";
import {
  ANNUAL_APPROPRIATION_REDUCTION_LINE,
  applyNationalAppropriationReduction,
} from "./rules/annualAppropriations";
import {
  readNationalAnnualBudget,
  registerAnnualBudgetForOmnibusBill,
  resolveCanadianBudgetDefeat,
  syncAnnualBudgetLimitsForAmendedOmnibusBill,
  tableNationalAnnualBudget,
} from "./nationalAnnualBudget";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
const { collapseGovernment } = vi.hoisted(() => ({ collapseGovernment: vi.fn() }));
vi.mock("@/lib/turn/parliamentaryGovernment", () => ({
  unformGovernmentAndVacatePM: collapseGovernment,
}));

const limits = [{ departmentId: "health", discretionaryLimit: 0 }];

function fixture(countryId: AnnualAppropriationCountry) {
  const { db, memory } = createTransactionalMemoryDb();
  const author = makeCharacter({ name: "Budget author" });
  const formedAt = new Date("2026-01-01");
  memory.seed("gameState", [
    {
      _id: "current",
      currentTurn: 2,
      currentYear: 2027,
      preset: "2027-default",
      isProcessing: false,
      processingTargetTurn: null,
      metricsSystemVersion: "v2",
      cabinetSystemVersion: "v2",
      resetWorldId: "world",
      resetVersionSeeds: Object.fromEntries(
        Object.entries(RESET_V2_SEED_REVISION).map(([system, revision]) => [
          system,
          {
            worldId: "world",
            countries: [countryId],
            revision,
            sourceTurn: 1,
            completedAt: "done",
            verificationHash: "verified",
          },
        ])
      ),
    },
  ]);
  memory.seed("resetDepartmentAccounts", [
    {
      _id: `${countryId}:health`,
      worldId: "world",
      countryId,
      departmentId: "health",
      externallySettled: false,
      familyAnnualDemand: { L18: 480, L16: 100 },
    },
  ]);
  if (countryId === "US") {
    memory.seed("electedOfficials", [
      { _id: new ObjectId(), countryId, officeType: "president", characterId: author._id },
    ]);
  } else {
    memory.seed("governmentFormations", [
      {
        _id: countryId,
        countryId,
        status: "formed",
        pmCharacterId: new ObjectId(),
        formedAt,
        formedTurn: 1,
      },
    ]);
    memory.seed("cabinetMembers", [
      {
        _id: new ObjectId(),
        countryId,
        positionId: "minister_of_finance",
        characterId: author._id,
      },
    ]);
  }
  return { db, memory, author };
}

describe("annual Cabinet budget votes", () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each([
    ["US", "house", "proposed"],
    ["CA", "caCommons", "active"],
  ] as const)(
    "tables only one %s budget and binds funding only after enactment",
    async (countryId, chamber, status) => {
      const { db, memory, author } = fixture(countryId);
      await expect(
        tableNationalAnnualBudget(db, countryId, makeCharacter(), 2027, limits)
      ).resolves.toMatchObject({ status: 403 });
      expect(memory.collection("bills").docs).toHaveLength(0);
      const results = await Promise.all([
        tableNationalAnnualBudget(db, countryId, author, 2027, limits),
        tableNationalAnnualBudget(db, countryId, author, 2027, limits),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
      expect(memory.collection("bills").docs).toHaveLength(1);
      const bill = memory.collection("bills").docs[0] as unknown as Bill;
      expect(bill).toMatchObject({ countryId, currentChamber: chamber, status });
      if (countryId === "US") expect(bill.floorLeadershipGate).toBe(true);
      expect(await findEnactedAnnualBudget(db, "world", countryId, 2027, 3)).toBeNull();
      await memory
        .collection("gameState")
        .updateOne({ _id: "current" }, { $set: { processingTargetTurn: 4 } });
      await enactNationalAnnualBudget(db, bill, 3);
      expect(await findEnactedAnnualBudget(db, "world", countryId, 2027, 4)).toBeNull();
      expect(await findEnactedAnnualBudget(db, "world", countryId, 2028, 5)).toMatchObject({
        limits,
        fiscalYear: 2027,
      });
      expect(await findEnactedAnnualBudget(db, "other-world", countryId, 2027, 5)).toBeNull();
      await memory
        .collection("gameState")
        .updateOne({ _id: "current" }, { $set: { currentTurn: 5, processingTargetTurn: null } });
      vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "true");
      const reduction = await loadNationalAppropriationReduction(db, countryId, 2028);
      expect(reduction).toBe(480);
      const projection = normalizeFederalSpending({
        byCategory: applyNationalAppropriationReduction({ health: 580 }, reduction),
        stateGrants: 50,
        debtInterest: 20,
        total: 0,
      });
      expect(projection.byCategory).toMatchObject({
        health: 580,
        [ANNUAL_APPROPRIATION_REDUCTION_LINE]: -480,
      });
      expect(projection.total).toBe(170);
    }
  );

  it("rolls back the annual record if inserting its bill fails", async () => {
    const { db, memory, author } = fixture("CA");
    const fault = withInjectedCrash(memory, {
      collection: "bills",
      op: "insertOne",
      onCall: 1,
      afterWrite: true,
    });
    await expect(tableNationalAnnualBudget(fault.db, "CA", author, 2027, limits)).rejects.toThrow();
    expect(fault.crashed).toBe(true);
    expect(memory.collection("annualBudgets").docs).toHaveLength(0);
    expect(memory.collection("bills").docs).toHaveLength(0);
    expect(await readNationalAnnualBudget(db, "CA", author._id)).toMatchObject({ canTable: true });
  });

  it("applies a Canadian defeat once to the government that tabled the bill", async () => {
    vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "true");
    const { db, memory, author } = fixture("CA");
    expect(await tableNationalAnnualBudget(db, "CA", author, 2027, limits)).toMatchObject({
      status: 201,
    });
    const bill = memory.collection("bills").docs[0] as unknown as Bill;
    collapseGovernment.mockImplementation(async () => {
      await memory
        .collection("governmentFormations")
        .updateOne({ _id: "CA" }, { $set: { status: "collapsed" } });
    });
    const now = new Date();
    await resolveCanadianBudgetDefeat(db, { ...bill, _id: new ObjectId() }, now);
    expect(collapseGovernment).not.toHaveBeenCalled();
    await resolveCanadianBudgetDefeat(db, bill, now);
    await resolveCanadianBudgetDefeat(db, bill, now);
    expect(collapseGovernment).toHaveBeenCalledOnce();
    expect(await findEnactedAnnualBudget(db, "world", "CA", 2027, 4)).toBeNull();
  });

  it("routes Canadian omnibus filings through annualBudgets so defeat triggers confidence once and amendments stay synced", async () => {
    vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "true");
    collapseGovernment.mockReset();
    const { db, memory, author } = fixture("CA");
    const gameState = memory.collection("gameState").docs[0] as unknown as Parameters<
      typeof registerAnnualBudgetForOmnibusBill
    >[1]["gameState"];
    const billId = new ObjectId();

    const registration = await registerAnnualBudgetForOmnibusBill(db, {
      countryId: "CA",
      gameState,
      billId,
      supplyPlan: {
        kind: "omnibus",
        lines: [{ programId: "L18", percent: 50 }],
      },
    });
    expect(registration).toEqual({
      ok: true,
      fiscalYear: 2027,
      limits: [{ departmentId: "health", discretionaryLimit: 240 }],
    });

    // Amending the omnibus updates the tabled annualBudgets record in lockstep
    await syncAnnualBudgetLimitsForAmendedOmnibusBill(db, {
      countryId: "CA",
      billId,
      fiscalYear: 2027,
      supplyPlan: {
        kind: "omnibus",
        lines: [{ programId: "L18", percent: 25 }],
      },
    });
    expect(memory.collection("annualBudgets").docs[0]).toMatchObject({
      billId,
      countryId: "CA",
      fiscalYear: 2027,
      status: "tabled",
      limits: [{ departmentId: "health", discretionaryLimit: 120 }],
    });

    // Defeating the Canadian omnibus bill triggers the confidence consequence once
    collapseGovernment.mockImplementation(async () => {
      await memory
        .collection("governmentFormations")
        .updateOne({ _id: "CA" }, { $set: { status: "collapsed" } });
    });
    const omnibusBill = {
      _id: billId,
      countryId: "CA",
      budgetFiscalYear: 2027,
      sponsorId: author._id,
    } as unknown as Bill;
    const now = new Date();
    await resolveCanadianBudgetDefeat(db, omnibusBill, now);
    await resolveCanadianBudgetDefeat(db, omnibusBill, now);
    expect(collapseGovernment).toHaveBeenCalledOnce();
  });

  it("caps US omnibus sliders at statutory annual ceilings and reconciles forecast to enacted limits", async () => {
    vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "true");
    const { db, memory } = fixture("US");
    const gameState = memory.collection("gameState").docs[0] as unknown as Parameters<
      typeof registerAnnualBudgetForOmnibusBill
    >[1]["gameState"];
    const billId = new ObjectId();

    // Even if an omnibus line requests 200%, the annual ceiling stays bounded by discretionaryDemand (480)
    const highRegistration = await registerAnnualBudgetForOmnibusBill(db, {
      countryId: "US",
      gameState,
      billId,
      supplyPlan: {
        kind: "omnibus",
        lines: [{ programId: "L18", percent: 200 }],
      },
    });
    expect(highRegistration).toEqual({
      ok: true,
      fiscalYear: 2027,
      limits: [{ departmentId: "health", discretionaryLimit: 480 }],
    });

    // Amending down to 50% (240 limit) and enacting drives the exact same 240 reduction in forecast
    await syncAnnualBudgetLimitsForAmendedOmnibusBill(db, {
      countryId: "US",
      billId,
      fiscalYear: 2027,
      supplyPlan: {
        kind: "omnibus",
        lines: [{ programId: "L18", percent: 50 }],
      },
    });
    await enactNationalAnnualBudget(
      db,
      { _id: billId, countryId: "US", budgetFiscalYear: 2027 },
      2
    );
    await memory
      .collection("gameState")
      .updateOne({ _id: "current" }, { $set: { currentTurn: 3, processingTargetTurn: null } });
    // Rollover into FY 2028 carries forward FY 2027's 240 limit (240 reduction off 480)
    expect(await loadNationalAppropriationReduction(db, "US", 2028)).toBe(240);
  });

  it.each(["US", "CA"] as const)(
    "enforces %s annual appropriations by default in a 2027-default world without env flags",
    async (countryId) => {
      vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "");
      vi.stubEnv("AHD_ENFORCE_ANNUAL_APPROPRIATIONS", "");
      const { db, memory, author } = fixture(countryId);

      const view = await readNationalAnnualBudget(db, countryId, author._id);
      expect(view?.enforcement).toBe(true);
      expect(view?.canTable).toBe(true);

      const tabled = await tableNationalAnnualBudget(db, countryId, author, 2027, [
        { departmentId: "health", discretionaryLimit: 120 },
      ]);
      expect(tabled.status).toBe(201);
      const bill = memory.collection("bills").docs[0] as unknown as Bill;
      await enactNationalAnnualBudget(db, bill, 2);
      await memory
        .collection("gameState")
        .updateOne({ _id: "current" }, { $set: { currentTurn: 3, processingTargetTurn: null } });

      expect(await loadNationalAppropriationReduction(db, countryId, 2027)).toBe(360);
      expect(await loadNationalAppropriationReduction(db, countryId, 2028)).toBe(360);
    }
  );
});
