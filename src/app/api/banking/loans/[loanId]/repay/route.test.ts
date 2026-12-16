import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db, type Document } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { isPrivateBankingEnabled } from "@/lib/banking/featureFlag";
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
let userId: string;

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireAuthWithCharacter: () => ({
    ok: true,
    user: { userId, character: { _id: borrowerId } },
  }),
}));
vi.mock("@/lib/banking/featureFlag", () => ({ isPrivateBankingEnabled: vi.fn() }));
vi.mock("@/lib/audit/recordAudit", () => ({ recordAudit: vi.fn(), recordAuditBulk: vi.fn() }));

function repay(
  body: { payOff?: boolean; amount?: number; intentKey?: string },
  intentKey?: string,
  target = loanId.toHexString()
) {
  return POST(
    new Request(`http://localhost/api/banking/loans/${target}/repay`, {
      method: "POST",
      headers: intentKey === undefined ? undefined : { "Idempotency-Key": intentKey },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ loanId: target }) }
  );
}

const payOff = () => repay({ payOff: true });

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
    userId = new ObjectId().toHexString();
    vi.mocked(isPrivateBankingEnabled).mockResolvedValue(true);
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

  it("charges concurrent submissions with the same intent once and replays the original reply", async () => {
    const [first, second] = await Promise.all([
      repay({ amount: 25_000 }, "paydown"),
      repay({ payOff: false, amount: 25_000, intentKey: "paydown" }),
    ]);

    expect([first.status, second.status]).toEqual([200, 200]);
    const result = await first.json();
    expect(result).toMatchObject({
      success: true,
      payment: 25_000,
      interestPaid: 0,
      principalPaid: 25_000,
      remainingOutstanding: 75_000,
    });
    expect(await second.json()).toEqual(result);
    expect(await borrowerBalance()).toBe(225_000);
    expect(await db.collection("corporations").findOne({ _id: bank._id })).toMatchObject({
      bankCharter: { cashReserves: 525_000, totalLoans: 75_000 },
    });
    expect(await bankLoansCollection(db).findOne({ _id: loanId })).toMatchObject({
      outstanding: 75_000,
    });
    expect(await bankMoneyMovesCollection(db).countDocuments({ phase: "bank-loan-repay" })).toBe(1);
  });

  it("rejects reusing a successful key for a changed amount or another authorized loan", async () => {
    const otherLoanId = new ObjectId();
    const existing = (await bankLoansCollection(db).findOne({ _id: loanId }))!;
    await bankLoansCollection(db).insertOne({ ...existing, _id: otherLoanId });
    expect((await repay({ amount: 20_000 }, "fixed-intent")).status).toBe(200);
    expect((await repay({ amount: 30_000 }, "fixed-intent")).status).toBe(409);
    expect(
      (await repay({ amount: 20_000 }, "fixed-intent", otherLoanId.toHexString())).status
    ).toBe(409);
    expect(await borrowerBalance()).toBe(230_000);
    expect(await bankLoansCollection(db).findOne({ _id: otherLoanId })).toMatchObject({
      outstanding: 100_000,
    });
  });

  it("replays an earlier turn's intent while distinct or unkeyed repayments remain independent", async () => {
    const first = await repay({ amount: 20_000 }, "first-payment");
    expect(first.status).toBe(200);
    const result = await first.json();
    await gameStateCollection(db).updateOne({ _id: "current" }, { $set: { currentTurn: turn } });

    expect((await repay({ amount: 20_000 }, "second-payment")).status).toBe(200);
    expect((await repay({ amount: 20_000 })).status).toBe(200);
    const replay = await repay(
      { amount: 20_000 },
      "first-payment",
      loanId.toHexString().toUpperCase()
    );
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(result);
    expect(await borrowerBalance()).toBe(190_000);
    expect(await bankLoansCollection(db).findOne({ _id: loanId })).toMatchObject({
      outstanding: 40_000,
    });
  });

  it("allows retry after the turn fence and replays a completed payoff", async () => {
    await startTurn();
    expect((await repay({ payOff: true }, "payoff")).status).toBe(409);
    await gameStateCollection(db).updateOne(
      { _id: "current" },
      { $set: { isProcessing: false }, $unset: { processingKind: "" } }
    );

    const paid = await repay({ payOff: true }, "payoff");
    const replayed = await repay({ payOff: true, amount: 10_000 }, "payoff");
    expect([paid.status, replayed.status]).toEqual([200, 200]);
    expect(await replayed.json()).toEqual(await paid.json());
    expect(await borrowerBalance()).toBe(150_000);
  });

  it("keeps a paused banking route closed to new payments and replays", async () => {
    expect((await repay({ amount: 10_000 }, "before-pause")).status).toBe(200);
    vi.mocked(isPrivateBankingEnabled).mockResolvedValue(false);

    expect((await repay({ amount: 10_000 }, "before-pause")).status).toBe(404);
    expect((await repay({ amount: 10_000 }, "during-pause")).status).toBe(404);
    expect(await borrowerBalance()).toBe(240_000);
  });

  it("rejects invalid keys and conflicting key sources before debiting", async () => {
    expect((await repay({ amount: 10_000 }, "")).status).toBe(400);
    expect((await repay({ amount: 10_000 }, "x".repeat(121))).status).toBe(400);
    expect((await repay({ amount: 10_000, intentKey: "bad key" })).status).toBe(400);
    expect((await repay({ amount: 10_000, intentKey: "body" }, "header")).status).toBe(400);
    expect(await borrowerBalance()).toBe(250_000);
  });
});
