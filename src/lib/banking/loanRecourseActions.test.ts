import { ObjectId, type Db } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";

vi.mock("@/lib/currentTurn", () => ({
  getCurrentTurn: vi.fn(async () => 25),
}));
vi.mock("@/lib/banking/auditEvents", () => ({
  emitBankingAuditEvent: vi.fn(),
}));

import { performLoanAction } from "./loanRecourseActions";

function activeCharter() {
  return {
    status: "active",
    charteredTurn: 1,
    totalDeposits: 1_000_000,
    totalLoans: 100_000,
    equity: 500_000,
    reserveCash: 500_000,
    capitalInjectionPending: 0,
  };
}

function defaultedLoan(
  bankCorporationId: ObjectId,
  borrowerType: "character" | "corporation",
  borrowerId: ObjectId
) {
  return {
    _id: new ObjectId(),
    bankCorporationId,
    borrowerType,
    borrowerId,
    charteredTurn: 1,
    status: "defaulted",
    outstanding: 10_000,
    principal: 10_000,
    currency: "USD",
    termTurns: 12,
    arrearsTurns: 5,
  };
}

describe("performLoanAction forgive self-dealing guards", () => {
  it("blocks a subsidiary bank from forgiving a loan owed by its controlling parent corporation", async () => {
    const db = createInMemoryDb();
    const parentUserId = new ObjectId();
    const parentId = new ObjectId();
    const subBankId = new ObjectId();
    await db.collection("corporations").insertMany([
      {
        _id: parentId,
        userId: parentUserId,
        ceoId: new ObjectId(),
        totalShares: 1000,
        shareholders: [],
      },
      {
        _id: subBankId,
        userId: new ObjectId(),
        ceoId: new ObjectId(),
        totalShares: 1000,
        shareholders: [{ corporationId: parentId, shares: 600 }],
        bankCharter: activeCharter(),
      },
    ]);
    const loan = defaultedLoan(subBankId, "corporation", parentId);
    await db.collection("bankLoans").insertOne(loan);

    const res = await performLoanAction(db as unknown as Db, subBankId, loan._id, "forgive");
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("affiliated or commonly controlled");
  });

  it("blocks sibling corporations under a common parent from forgiving each other's loans", async () => {
    const db = createInMemoryDb();
    const parentId = new ObjectId();
    const siblingBankId = new ObjectId();
    const siblingBorrowerId = new ObjectId();
    await db.collection("corporations").insertMany([
      {
        _id: parentId,
        userId: new ObjectId(),
        ceoId: new ObjectId(),
        totalShares: 1000,
        shareholders: [],
      },
      {
        _id: siblingBankId,
        userId: new ObjectId(),
        ceoId: new ObjectId(),
        totalShares: 1000,
        shareholders: [{ corporationId: parentId, shares: 600 }],
        bankCharter: activeCharter(),
      },
      {
        _id: siblingBorrowerId,
        userId: new ObjectId(),
        ceoId: new ObjectId(),
        totalShares: 1000,
        shareholders: [{ corporationId: parentId, shares: 600 }],
      },
    ]);
    const loan = defaultedLoan(siblingBankId, "corporation", siblingBorrowerId);
    await db.collection("bankLoans").insertOne(loan);

    const res = await performLoanAction(db as unknown as Db, siblingBankId, loan._id, "forgive");
    expect(res.ok).toBe(false);
  });

  it("blocks a directing parent CEO from forgiving their own personal loan from an NPP-led subsidiary bank", async () => {
    const db = createInMemoryDb();
    const parentUserId = new ObjectId();
    const parentCeoCharId = new ObjectId();
    const parentId = new ObjectId();
    const subBankId = new ObjectId();
    await db.collection("characters").insertOne({
      _id: parentCeoCharId,
      userId: parentUserId,
    });
    await db.collection("corporations").insertMany([
      {
        _id: parentId,
        userId: parentUserId,
        ceoId: parentCeoCharId,
        totalShares: 1000,
        shareholders: [],
      },
      {
        _id: subBankId,
        ceoType: "npp",
        ceoVacant: false,
        totalShares: 1000,
        shareholders: [{ corporationId: parentId, shares: 700 }],
        bankCharter: activeCharter(),
      },
    ]);
    const loan = defaultedLoan(subBankId, "character", parentCeoCharId);
    await db.collection("bankLoans").insertOne(loan);

    const res = await performLoanAction(db as unknown as Db, subBankId, loan._id, "forgive", {
      userId: parentUserId.toHexString(),
      activeCharacterId: parentCeoCharId.toHexString(),
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toContain("own CEO or owning account");
  });

  it("allows forgiving an unrelated arms-length loan when capital floor holds", async () => {
    const db = createInMemoryDb();
    const bankId = new ObjectId();
    const borrowerCorpId = new ObjectId();
    await db.collection("corporations").insertMany([
      {
        _id: bankId,
        userId: new ObjectId(),
        ceoId: new ObjectId(),
        totalShares: 1000,
        shareholders: [],
        bankCharter: activeCharter(),
      },
      {
        _id: borrowerCorpId,
        userId: new ObjectId(),
        ceoId: new ObjectId(),
        totalShares: 1000,
        shareholders: [],
      },
    ]);
    const loan = defaultedLoan(bankId, "corporation", borrowerCorpId);
    await db.collection("bankLoans").insertOne(loan);

    const res = await performLoanAction(db as unknown as Db, bankId, loan._id, "forgive");
    expect(res.ok).toBe(true);
  });
});
