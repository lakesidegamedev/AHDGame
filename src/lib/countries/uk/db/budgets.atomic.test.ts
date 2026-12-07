import { describe, it, expect, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { tableBudgetWithBill, applyBudgetOutcome, compileAndTableBudget } from "./budgets";
const { compile } = vi.hoisted(() => ({ compile: vi.fn() }));
vi.mock("@/lib/countries/uk/budget/annualBudget", () => ({ buildAnnualBudgetProvisions: compile }));
vi.mock("@/lib/gameState", () => ({ getGameState: vi.fn().mockResolvedValue({ currentTurn: 5 }) }));
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/countries/uk/budget/budgetValidation", () => ({
  validateBudget: () => ({ ok: true }),
}));
vi.mock("@/lib/countries/uk/confidence/confidenceGaugeStore", () => ({
  applyConfidenceEventToGov: async (db: Db) => {
    await db
      .collection("governmentFormations")
      .updateOne({ _id: "UK" as never }, { $inc: { events: 1 } });
  },
}));
describe("annual UK budget atomic lifecycle", () => {
  it("rolls back tabled status after the vote bill lands, then tables once", async () => {
    const f = createTransactionalMemoryDb();
    f.memory.seed("ukBudgets", [{ _id: new ObjectId(), fiscalYear: 2027, status: "draft" }]);
    const member = new ObjectId();
    const voter = new ObjectId();
    const offices = [
      { characterId: member, countryId: "UK", officeType: "commons" },
      { characterId: member, countryId: "UK", officeType: "commons" },
      { characterId: new ObjectId(), countryId: "CA", officeType: "commons" },
      { characterId: new ObjectId(), countryId: "UK", officeType: "lords" },
      { characterId: new ObjectId(), countryId: "UK", officeType: "commons", isNPP: true },
    ];
    f.memory.seed(
      "electedOfficials",
      offices.map((office) => ({ ...office, _id: new ObjectId() }))
    );
    f.memory.seed(
      "characters",
      [
        ...new Map(
          offices.map(({ characterId }) => [characterId.toString(), characterId])
        ).values(),
      ].map((_id) => ({ _id, userId: _id.equals(member) ? voter : new ObjectId() }))
    );
    const args = {
      fiscalYear: 2027,
      chancellorCharacterId: null,
      chancellorName: null,
      chancellorParty: null,
      currentTurn: 5,
      now: new Date(),
      provisions: [],
    };
    const fault = withInjectedCrash(f.memory, {
      collection: "bills",
      op: "insertOne",
      onCall: 1,
      afterWrite: true,
    });
    await expect(tableBudgetWithBill(fault.db, args)).rejects.toThrow();
    expect(fault.crashed).toBe(true);
    expect(f.memory.collection("ukBudgets").docs[0].status).toBe("draft");
    expect(f.memory.collection("bills").docs).toHaveLength(0);
    expect(f.memory.collection("notifications").docs).toHaveLength(0);
    const results = await Promise.all([
      tableBudgetWithBill(f.db, args),
      tableBudgetWithBill(f.db, args),
    ]);
    expect(results.filter((row) => row.ok)).toHaveLength(1);
    const bills = f.memory.collection("bills").docs;
    expect(bills).toHaveLength(1);
    expect(f.memory.collection("notifications").docs).toEqual([
      expect.objectContaining({
        userId: voter,
        type: "bill_vote_open",
        metadata: {
          billId: String(bills[0]._id),
          countryId: "UK",
          chamberOfficeType: "commons",
          recipientCharacterId: member.toString(),
        },
      }),
    ]);
  });
  it.each([true, false])(
    "rolls back passed=%s with a landed confidence outcome and resolves once",
    async (passed) => {
      const f = createTransactionalMemoryDb();
      f.memory.seed("ukBudgets", [{ _id: new ObjectId(), fiscalYear: 2027, status: "tabled" }]);
      f.memory.seed("governmentFormations", [{ _id: "UK", events: 0 }]);
      const args = { fiscalYear: 2027, passed, now: new Date() };
      const fault = withInjectedCrash(f.memory, {
        collection: "governmentFormations",
        op: "updateOne",
        onCall: 1,
        afterWrite: true,
      });
      await expect(applyBudgetOutcome(fault.db, args)).rejects.toThrow();
      expect(fault.crashed).toBe(true);
      expect(f.memory.collection("ukBudgets").docs[0].status).toBe("tabled");
      expect(f.memory.collection("governmentFormations").docs[0].events).toBe(0);
      const results = await Promise.all([
        applyBudgetOutcome(f.db, args),
        applyBudgetOutcome(f.db, args),
      ]);
      expect(results.filter((row) => row.ok)).toHaveLength(1);
      expect(f.memory.collection("governmentFormations").docs[0].events).toBe(1);
    }
  );
});

describe("compiling an annual budget for tabling", () => {
  const draft = {
    _id: new ObjectId(),
    fiscalYear: 2028,
    status: "draft",
    taxRates: { "uk.tax.incomeTax": 30 },
    programLevels: {},
  };
  const submission = {
    fiscalYear: draft.fiscalYear,
    chancellorCharacterId: null,
    chancellorName: null,
    chancellorParty: null,
    taxRates: { "uk.tax.incomeTax": 45 },
    programLevels: {},
    now: new Date(),
  };

  it("preserves the prior draft when compilation refuses the submission", async () => {
    const fixture = createTransactionalMemoryDb();
    fixture.memory.seed("ukBudgets", [draft]);
    compile.mockResolvedValueOnce({ ok: false, error: "No changes" });
    await expect(compileAndTableBudget(fixture.db, submission)).resolves.toMatchObject({
      ok: false,
      status: 400,
      error: "No changes",
    });
    expect(fixture.memory.collection("ukBudgets").docs).toEqual([draft]);
    expect(fixture.memory.collection("bills").docs).toHaveLength(0);
  });

  it("tables only the compiled submission and rolls the entire draft back on a failed bill write", async () => {
    const fixture = createTransactionalMemoryDb();
    fixture.memory.seed("ukBudgets", [draft]);
    const provisions = [{ legislationTypeId: "uk.tax.incomeTax", proposedRate: 45 }];
    compile.mockResolvedValue({ ok: true, provisions });
    const fault = withInjectedCrash(fixture.memory, {
      collection: "bills",
      op: "insertOne",
      onCall: 1,
      afterWrite: true,
    });
    await expect(compileAndTableBudget(fault.db, submission)).rejects.toThrow();
    expect(fixture.memory.collection("ukBudgets").docs).toEqual([draft]);
    expect(fixture.memory.collection("bills").docs).toHaveLength(0);
    await expect(compileAndTableBudget(fixture.db, submission)).resolves.toMatchObject({
      ok: true,
    });
    expect(fixture.memory.collection("ukBudgets").docs[0]).toMatchObject({
      status: "tabled",
      taxRates: submission.taxRates,
    });
    expect(fixture.memory.collection("bills").docs[0]).toMatchObject({ provisions });
  });
});
