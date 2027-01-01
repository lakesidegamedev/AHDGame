import { describe, expect, it, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { stockTaxReceipt, taxableStockAmounts } from "@/lib/budget/rules/capitalGainsTax";
import { emitCorporationTurnTx } from "./corporationTurnPhases";
import type { Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import type { CorporationLookups, CorpSnapshot } from "./types";
import type { FinancialTxLogEntry } from "@/lib/db/types/financialTxLog";
import { deriveLedgerEntry } from "@/lib/ledger/deriveFromTx";

/**
 * Ticket #1260 regression: corporate tax was booked TWICE on a corp's own ledger.
 *
 * `CorpSnapshot.income` is already net of corporate tax — the chain is
 * `incomePreDividends − tax − dividends = income` (verified against live
 * turn-581 history rows). `emitCorporationTurnTx` credited `corp_revenue` at
 * that already-net figure and then emitted `corp_tax_paid` for the FULL tax on
 * top, so the corp's rows netted to `income − tax` instead of `income`.
 *
 * On live Value Mart (IT, #80) that reported −₤1.9M/turn for a corp whose cash
 * actually moved +₤70, and 154 of 305 NPP corps plus 24 of 47 player-run corps
 * read as loss-making on turns they in fact earned money. It is a reporting
 * fault only — these rows carry no `balanceAfter` and move no cash — but it
 * corrupts `financialTxLog`, every admin cash-forensics view built on it, and
 * the `corp_tax_paid ↔ gov_tax_revenue` money-supply reconciliation in
 * `deriveFromTx`.
 *
 * The corp side of this phase emits ONLY `corp_revenue` and `corp_tax_paid`
 * (`corp_salary` / `corp_dividend` are character-side credits with no corp-side
 * debit), so those two rows must net to the cash the corp actually keeps.
 */

const emitTxBulk = vi.fn();
vi.mock("@/lib/financialTxLog/emit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/financialTxLog/emit")>();
  return { ...actual, emitTxBulk: (...args: unknown[]) => emitTxBulk(...args) };
});

const CORP_ID = new ObjectId();

function makeSnapshot(overrides: Partial<CorpSnapshot> = {}): CorpSnapshot {
  return {
    corpId: CORP_ID,
    revenue: 500,
    totalCosts: 300,
    incomePreDividends: 200,
    income: 80,
    federalTaxPaid: 100,
    stateTaxPaid: 20,
    taxPaidByCountry: new Map([["IT", 100]]),
    taxPaidByState: new Map([["IT_LAZ", 20]]),
    taxPaidByCountryDomestic: new Map([["IT", 100]]),
    taxPaidByCountryForeign: new Map(),
    taxPaidByStateDomestic: new Map([["IT_LAZ", 20]]),
    taxPaidByStateForeign: new Map(),
    dividendPaidPerTurn: 0,
    escrowFundingMove: 0,
    escrowBalanceAfter: 0,
    ...overrides,
  } as unknown as CorpSnapshot;
}

function makeLookups(currencyCode: string, fxRate: number): CorporationLookups {
  return {
    corpById: new Map([
      [
        CORP_ID.toString(),
        { _id: CORP_ID, name: "Value Mart", countryId: "IT", liquidCurrencyCode: currencyCode },
      ],
    ]),
    exchangeRatesByCurrency: new Map([[currencyCode, fxRate]]),
  } as unknown as CorporationLookups;
}

/** The rows this phase writes against the corporation itself. */
function corpRows(): FinancialTxLogEntry[] {
  const entries = (emitTxBulk.mock.calls[0]?.[1] ?? []) as FinancialTxLogEntry[];
  return entries.filter((e) => e.subjectId?.toString() === CORP_ID.toString());
}

describe("emitCorporationTurnTx — corporate tax is booked once (ticket #1260)", () => {
  let db: MockDb;

  beforeEach(() => {
    emitTxBulk.mockClear();
    db = createMockDb();
  });

  async function run(currencyCode: string, fxRate: number, snapshot = makeSnapshot()) {
    await emitCorporationTurnTx({
      db: db as unknown as Db,
      lookups: makeLookups(currencyCode, fxRate),
      corpSnapshots: [snapshot],
      ceoSalaryPayments: new Map(),
      dividendPayments: new Map(),
      dividendTaxPaidByCountry: new Map(),
      turn: 581,
      now: new Date("2026-09-02T22:00:00Z"),
      thresholds: {} as never,
    });
  }
  it.each([false, true])(
    "retains the legacy shadow importer unless a settlement owns cash: %s",
    async (owned) => {
      await run(
        "USD",
        1,
        makeSnapshot({ operatingCashIncomeLocal: 80, operatingCashLedgerOwnedBySettlement: owned })
      );
      const rows = corpRows().filter(
        (row) => row.type === "corp_revenue" || row.type === "corp_tax_paid"
      );
      expect(rows).toHaveLength(2);
      for (const row of rows) expect(deriveLedgerEntry(row) === null).toBe(owned);
    }
  );

  it("emits a valid dividend receipt when independently accumulated capital exceeds the total by roundoff", async () => {
    const holder = new ObjectId();
    db.collection("characters")
      .find()
      .toArray.mockResolvedValue([{ _id: holder, name: "Test Holder" }]);
    await emitCorporationTurnTx({
      db: db as unknown as Db,
      lookups: makeLookups("USD", 1),
      corpSnapshots: [],
      ceoSalaryPayments: new Map(),
      dividendPayments: new Map([[holder.toString(), new Map([["USD", 0.3]])]]),
      capitalDividendPayments: new Map([[holder.toString(), new Map([["USD", 0.1 + 0.2]])]]),
      dividendTaxPaidByCountry: new Map(),
      turn: 1,
      now: new Date("2026-10-16T00:00:00Z"),
      thresholds: {} as never,
    });
    const entries = emitTxBulk.mock.calls[0][1] as FinancialTxLogEntry[];
    const row = entries.find((entry) => entry.type === "corp_dividend")!;
    expect(row.amount).toBe(0.3);
    expect(stockTaxReceipt(row.meta?.stockTax)).toMatchObject({
      incomeAmount: 0,
      capitalAmount: 0.3,
    });
    expect(taxableStockAmounts(row.type, row.amount, row.meta?.stockTax)).toEqual({
      income: 0,
      capital: 0.3,
      assessmentTurn: 1,
    });
  });

  it("nets corp_revenue against corp_tax_paid to the cash the corp actually keeps", async () => {
    await run("USD", 1);

    const rows = corpRows();
    const revenue = rows.find((r) => r.type === "corp_revenue");
    const tax = rows.find((r) => r.type === "corp_tax_paid");

    expect(revenue, "a profitable corp should get a corp_revenue row").toBeDefined();
    expect(tax, "a taxpaying corp should get a corp_tax_paid row").toBeDefined();

    // income (80) is ALREADY net of the 120 of tax. The credit must therefore be
    // the PRE-tax 200 so that 200 − 120 = the 80 the corp truly retained.
    expect(revenue!.amount).toBe(200);
    expect(tax!.amount).toBe(-120);
    expect(revenue!.amount + tax!.amount).toBe(80);
  });

  it("does not report a profitable corp as loss-making when tax exceeds net income", async () => {
    // Value Mart's live shape: tax (120) is larger than the post-tax income (80),
    // so the pre-fix ledger showed a negative net on a genuinely profitable turn.
    await run("ITL", 639.12);

    const rows = corpRows();
    const net = rows
      .filter((r) => r.type === "corp_revenue" || r.type === "corp_tax_paid")
      .reduce((sum, r) => sum + r.amount, 0);

    expect(net).toBeGreaterThan(0);
    expect(net).toBeCloseTo(80 * 639.12, 8);
  });

  it("still emits a credit when tax wipes out the whole post-tax income", async () => {
    // income == 0 with tax outstanding: pre-fix the `income > 0` gate suppressed
    // the credit entirely and left a lone tax debit, understating cash by the tax.
    await run("USD", 1, makeSnapshot({ incomePreDividends: 120, income: 0 }));

    const rows = corpRows();
    const revenue = rows.find((r) => r.type === "corp_revenue");
    const tax = rows.find((r) => r.type === "corp_tax_paid");

    expect(revenue?.amount).toBe(120);
    expect(tax?.amount).toBe(-120);
    expect((revenue?.amount ?? 0) + (tax?.amount ?? 0)).toBe(0);
  });

  it("preserves sub-unit cash instead of rounding away its witness", async () => {
    // The cash owner persists fractional amounts, so both entries must too.
    await run(
      "USD",
      1,
      makeSnapshot({
        incomePreDividends: 0.2,
        income: -0.1,
        federalTaxPaid: 0.3,
        stateTaxPaid: 0,
        taxPaidByCountry: new Map([["IT", 0.3]]),
        taxPaidByState: new Map(),
      })
    );

    expect(corpRows().reduce((sum, row) => sum + row.amount, 0)).toBeCloseTo(-0.1, 12);
    for (const row of corpRows()) {
      expect(row.amount, `${row.type} must never be a zero-amount row`).not.toBe(0);
    }
  });

  it("leaves a genuinely loss-making, untaxed corp with no revenue row", async () => {
    await run(
      "USD",
      1,
      makeSnapshot({
        incomePreDividends: -50,
        income: -50,
        federalTaxPaid: 0,
        stateTaxPaid: 0,
        taxPaidByCountry: new Map(),
        taxPaidByState: new Map(),
        taxPaidByCountryDomestic: new Map(),
        taxPaidByStateDomestic: new Map(),
      })
    );

    const rows = corpRows();
    expect(rows.find((r) => r.type === "corp_revenue")).toBeUndefined();
    expect(rows.find((r) => r.type === "corp_tax_paid")).toBeUndefined();
    expect(rows.find((r) => r.type === "corp_operating_loss")?.amount).toBe(-50);
  });
});

describe("emitCorporationTurnTx salary rows name the paying company", () => {
  it("writes one row per company for a character paid by two", async () => {
    emitTxBulk.mockClear();
    const ceo = new ObjectId();
    const otherCorp = new ObjectId();
    const db = createMockDb();
    db.collection("characters");
    db.collectionMocks.characters.find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([{ _id: ceo, name: "Ada" }]),
    });
    const paid = (amount: number) => ({
      recipientKey: ceo.toString(),
      currency: "USD" as const,
      amount,
    });
    await emitCorporationTurnTx({
      db: db as unknown as Db,
      lookups: makeLookups("USD", 1),
      corpSnapshots: [
        makeSnapshot({ ceoSalaryPaid: paid(30) }),
        makeSnapshot({ corpId: otherCorp, ceoSalaryPaid: paid(12) }),
      ],
      ceoSalaryPayments: new Map([[ceo.toString(), new Map([["USD" as const, 42]])]]),
      dividendPayments: new Map(),
      dividendTaxPaidByCountry: new Map(),
      turn: 581,
      now: new Date("2026-09-02T22:00:00Z"),
      thresholds: {} as never,
    });

    const rows = (emitTxBulk.mock.calls[0][1] as FinancialTxLogEntry[]).filter(
      (row) => row.type === "corp_salary"
    );
    expect(rows.map((row) => [row.counterpartyId?.toString(), row.amount])).toEqual([
      [CORP_ID.toString(), 30],
      [otherCorp.toString(), 12],
    ]);
    expect(rows[0].counterpartyName).toBe("Value Mart");
  });

  it("does not debit the named company a second time in the ledger", () => {
    const entry = deriveLedgerEntry({
      type: "corp_salary",
      turn: 581,
      createdAt: new Date("2026-09-02T22:00:00Z"),
      subjectType: "character",
      subjectId: new ObjectId(),
      amount: 30,
      anchorAmount: 30,
      currencyCode: "USD",
      counterpartyType: "corporation",
      counterpartyId: CORP_ID,
    });
    expect(entry?.legs.map((leg) => leg.account.startsWith("corporation:"))).toEqual([
      false,
      false,
    ]);
  });
});
