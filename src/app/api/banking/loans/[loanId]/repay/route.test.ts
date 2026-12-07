import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db, type Document } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { serviceNamedLoanBook } from "@/lib/banking/namedLoanBook";
import { bankLoansCollection } from "@/lib/db/repositories/bankLoans";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { oid } from "@/lib/banking/rules/boundary";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import {
  REAL_MONGO_ENABLED,
  sleep,
  startIsolatedMongod,
  stopIsolatedMongod,
  type IsolatedMongod,
} from "@/lib/test-utils/realMongoFixture";
import { POST } from "./route";

const borrowerId = new ObjectId();
const bank = { _id: new ObjectId(), name: "Test Bank" };
const loanId = new ObjectId();
const turn = 120;

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireAuthWithCharacter: () => ({
    ok: true,
    user: { userId: "test-borrower", character: { _id: borrowerId } },
  }),
}));
vi.mock("@/lib/banking/featureFlag", () => ({ isPrivateBankingEnabled: async () => true }));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn(), recordAuditBulk: vi.fn() }));

function payOff() {
  return POST(
    new Request(`http://localhost/api/banking/loans/${loanId}/repay`, {
      method: "POST",
      body: JSON.stringify({ payOff: true }),
    }),
    { params: Promise.resolve({ loanId: loanId.toHexString() }) }
  );
}

describe("named loan repayment against turn servicing", () => {
  let mongo: IsolatedMongod | null = null;
  let db: Db;

  beforeAll(async () => {
    if (!REAL_MONGO_ENABLED) return;
    mongo = await startIsolatedMongod("ahd-named-loan-", { replicaSet: "namedLoan" });
    const admin = mongo.client.db("admin");
    await admin.command({
      replSetInitiate: {
        _id: "namedLoan",
        members: [{ _id: 0, host: new URL(mongo.uri).host }],
      },
    });
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      if ((await admin.command({ hello: 1 })).isWritablePrimary) return;
      await sleep(100);
    }
    throw new Error("The loan-servicing test replica set did not elect a primary.");
  }, 60_000);

  afterAll(async () => stopIsolatedMongod(mongo), 30_000);

  beforeEach(async () => {
    db = mongo?.db ?? createTransactionalMemoryDb().db;
    if (mongo) await db.dropDatabase();
    vi.mocked(getDb).mockResolvedValue(db);
    await gameStateCollection<Document & { _id: string }>(db).insertOne({
      _id: "current",
      currentTurn: turn - 1,
      worldEpochId: "test",
      isProcessing: false,
    });
    await db.collection("characters").insertOne({
      _id: borrowerId,
      currencyBalances: { personal: { USD: 250_000 } },
    });
    await db.collection("corporations").insertOne({
      ...bank,
      bankCharter: {
        status: "active",
        charteredTurn: 10,
        cashReserves: 500_000,
        totalLoans: 100_000,
      },
    });
    await bankLoansCollection(db).insertOne({
      _id: loanId,
      bankCorporationId: bank._id,
      charteredTurn: 10,
      currency: "USD",
      borrowerType: "character",
      borrowerId,
      principal: 100_000,
      outstanding: 100_000,
      ratePercent: 6,
      originatedTurn: 100,
      termTurns: 48,
      status: "current",
    });
  });

  async function startTurn() {
    const acquired = await gameStateCollection(db).updateOne(
      { _id: "current", isProcessing: { $ne: true } },
      { $set: { isProcessing: true, processingKind: "turn" } }
    );
    expect(acquired.modifiedCount).toBe(1);
  }

  async function borrowerBalance() {
    return (await db.collection("characters").findOne({ _id: borrowerId }))?.currencyBalances
      ?.personal.USD;
  }

  it("rejects a payoff after the turn preloads the loan and charges only the scheduled instalment", async () => {
    await startTurn();
    const snapshot = await bankLoansCollection(db).findOne({ _id: loanId });
    const response = await payOff();
    const serviced = await serviceNamedLoanBook(db, turn, bank, "USD", 10, undefined, [snapshot!]);

    expect(await borrowerBalance()).toBe(250_000 - serviced.bankCredit);
    expect(response.status).toBe(409);
    expect(serviced.bankCredit).toBeGreaterThan(0);
    expect(await bankLoansCollection(db).findOne({ _id: loanId })).toMatchObject({
      status: "current",
      outstanding: 100_000 - serviced.principalRepaid,
      lastProcessedTurn: turn,
    });
  });

  it.each(["partial", "applied"])(
    "blocks a payoff while a scheduled journal of status %s has a loan write pending",
    async (status) => {
      const journal = bankMoneyMovesCollection<Document & { _id: string }>(db);
      const key = `loan-service-batch:${bank._id}:${turn - 1}`;
      await journal.insertOne({
        _id: key,
        kind: "loan_service_batch",
        status,
        projections: [
          {
            collection: "bankLoans",
            applied: false,
            projection: { filter: { _id: oid(loanId.toHexString()) } },
          },
        ],
      });
      const response = await payOff();
      expect(response.status).toBe(409);
      expect(await borrowerBalance()).toBe(250_000);
      expect(await bankLoansCollection(db).findOne({ _id: loanId })).toMatchObject({
        status: "current",
        outstanding: 100_000,
      });
      await journal.updateOne(
        { _id: key },
        { $set: { status: "applied", "projections.0.applied": true } }
      );
      expect((await payOff()).status).toBe(200);
    }
  );

  it("omits a completed payoff from the next turn's instalments", async () => {
    const response = await payOff();
    expect(response.status).toBe(200);
    await startTurn();
    const serviced = await serviceNamedLoanBook(db, turn, bank, "USD", 10);
    expect(serviced.bankCredit).toBe(0);
    expect(await borrowerBalance()).toBe(150_000);
    expect(await bankLoansCollection(db).findOne({ _id: loanId })).toMatchObject({
      status: "repaid",
      outstanding: 0,
    });
  });
});
