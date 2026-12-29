import { describe, it, expect, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import {
  tableBudgetWithBill,
  applyBudgetOutcome,
  compileAndTableBudget,
  getBudgetForFiscalYear,
} from "./budgets";
import { performNationalBillAction } from "@/lib/legislature/commands/nationalBillActions";
import type { Bill } from "@/lib/db/types/legislation";
import type { Character } from "@/lib/db/types/character";
import type { AuthUser } from "@/lib/auth";
const { compile } = vi.hoisted(() => ({ compile: vi.fn() }));
vi.mock("@/lib/countries/uk/budget/annualBudget", () => ({ buildAnnualBudgetProvisions: compile }));
vi.mock("@/lib/gameState", () => {
  const read = vi.fn().mockResolvedValue({ currentTurn: 5 });
  return { getGameState: read, getGameStateCore: read };
});
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/analytics/billStatusAnalytics", () => ({ captureBillStatusChanged: vi.fn() }));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn() }));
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
      const voteBillId = new ObjectId();
      f.memory.seed("ukBudgets", [
        { _id: new ObjectId(), fiscalYear: 2027, status: "tabled", voteBillId },
      ]);
      f.memory.seed("governmentFormations", [{ _id: "UK", events: 0 }]);
      const args = {
        fiscalYear: 2027,
        billId: voteBillId,
        proposedAt: new Date(),
        passed,
        now: new Date(),
      };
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

describe("withdrawing the UK budget bill", () => {
  const fiscalYear = 2027;
  const author = { _id: new ObjectId(), name: "Chancellor" } as Character;
  const authUser = { userId: new ObjectId().toString() } as AuthUser;
  const args = {
    fiscalYear,
    chancellorCharacterId: author._id,
    chancellorName: author.name,
    chancellorParty: null,
    currentTurn: 5,
    now: new Date(),
    provisions: [],
  };

  it("reopens the draft on withdrawal and ignores the withdrawn bill after replacement", async () => {
    const { memory, db } = createTransactionalMemoryDb();
    memory.seed("ukBudgets", [{ _id: new ObjectId(), fiscalYear, status: "draft" }]);
    memory.seed("governmentFormations", [{ _id: "UK", events: 0 }]);
    expect(await tableBudgetWithBill(db, args)).toMatchObject({ ok: true });
    const bill = memory.collection("bills").docs[0] as unknown as Bill;

    await expect(
      performNationalBillAction(db, {
        authUser,
        character: author,
        countryId: "UK",
        bill,
        input: { action: "withdraw" },
      })
    ).resolves.toMatchObject({ status: 200 });
    expect(memory.collection("bills").docs[0].status).toBe("withdrawn");
    expect(await getBudgetForFiscalYear(db, fiscalYear)).toMatchObject({ status: "draft" });
    const replacement = await tableBudgetWithBill(db, args);
    expect(replacement.ok).toBe(true);
    expect(replacement.billId).not.toEqual(bill._id);
    await expect(
      applyBudgetOutcome(db, {
        fiscalYear,
        billId: bill._id,
        proposedAt: bill.proposedAt,
        passed: false,
        now: args.now,
      })
    ).resolves.toMatchObject({ ok: false });
    expect(await getBudgetForFiscalYear(db, fiscalYear)).toMatchObject({
      status: "tabled",
      voteBillId: replacement.billId,
    });
    expect(memory.collection("governmentFormations").docs[0].events).toBe(0);
  });

  it("allows a budget from an already withdrawn vote to be tabled again", async () => {
    const { memory, db } = createTransactionalMemoryDb();
    memory.seed("ukBudgets", [
      { _id: new ObjectId(), fiscalYear, status: "tabled", tabledAt: args.now },
    ]);
    memory.seed("bills", [
      {
        _id: new ObjectId(),
        countryId: "UK",
        category: "budget",
        budgetFiscalYear: fiscalYear,
        status: "withdrawn",
        proposedAt: args.now,
      },
    ]);
    compile.mockResolvedValueOnce({ ok: true, provisions: [] });
    expect(await getBudgetForFiscalYear(db, fiscalYear)).toMatchObject({ status: "draft" });
    await expect(
      compileAndTableBudget(db, { ...args, taxRates: {}, programLevels: {} })
    ).resolves.toMatchObject({ ok: true });
    expect(await getBudgetForFiscalYear(db, fiscalYear)).toMatchObject({ status: "tabled" });
  });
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
