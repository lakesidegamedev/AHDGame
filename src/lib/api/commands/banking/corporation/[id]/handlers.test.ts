import { expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { GET } from "./handlers";

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), requireAuth: vi.fn() }));
vi.mock("@/lib/mongodb", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/api/requireAuth", () => ({ requireAuth: mocks.requireAuth }));

it.each([
  { role: "unrelated", expectedRows: [] },
  { role: "individual borrower", expectedRows: ["character"] },
  { role: "corporate borrower", expectedRows: ["corporation"] },
  { role: "bank CEO", expectedRows: ["character", "corporation"] },
  { role: "acting CEO", expectedRows: ["character", "corporation"] },
  { role: "oversight chair", expectedRows: ["character", "corporation"] },
  { role: "admin", expectedRows: ["character", "corporation"] },
])(
  "scopes named loans for $role while retaining charter totals",
  async ({ role, expectedRows }) => {
    const db = createInMemoryDb();
    const bankId = new ObjectId();
    const bankCeo = new ObjectId();
    const bankUser = new ObjectId();
    const personBorrower = new ObjectId();
    const firmBorrower = new ObjectId();
    const firmUser = new ObjectId();
    const firmCeo = new ObjectId();
    const chairId = new ObjectId();
    const viewer = {
      userId: (role === "bank CEO" || role === "acting CEO"
        ? bankUser
        : role === "corporate borrower"
          ? firmUser
          : new ObjectId()
      ).toString(),
      character: {
        _id:
          role === "individual borrower"
            ? personBorrower
            : role === "corporate borrower"
              ? firmCeo
              : role === "bank CEO"
                ? bankCeo
                : role === "oversight chair"
                  ? chairId
                  : new ObjectId(),
      },
      isAdmin: role === "admin",
    };
    mocks.getDb.mockResolvedValue(db);
    mocks.requireAuth.mockResolvedValue({ ok: true, user: viewer });
    db.seed("corporations", [
      {
        _id: bankId,
        name: "Bank",
        countryId: "US",
        liquidCurrencyCode: "USD",
        liquidCapital: 10_000,
        userId: bankUser,
        ceoId: bankCeo,
        ...(role === "acting CEO"
          ? { caretakerCeo: { underlyingCharacterId: viewer.character._id } }
          : {}),
        bankCharter: {
          type: "investment",
          status: "active",
          currency: "USD",
          charteredTurn: 10,
          postedCapital: 5000,
          cashReserves: 5000,
          totalLoans: 1500,
        },
      },
      {
        _id: firmBorrower,
        name: "Borrowing Firm",
        userId: firmUser,
        ceoId: firmCeo,
      },
    ]);
    db.seed("characters", [{ _id: personBorrower, name: "Borrowing Person" }]);
    db.seed("centralBanks", [{ _id: "US", chairCharacterId: chairId, primeRate: 3 }]);
    db.seed("bankLoans", [
      {
        _id: new ObjectId(),
        bankCorporationId: bankId,
        charteredTurn: 10,
        borrowerType: "character",
        borrowerId: personBorrower,
        status: "arrears",
        originatedTurn: 12,
        outstanding: 1500,
        arrearsTurns: 3,
      },
      {
        _id: new ObjectId(),
        bankCorporationId: bankId,
        charteredTurn: 10,
        borrowerType: "corporation",
        borrowerId: firmBorrower,
        status: "pending",
        originatedTurn: 11,
        outstanding: 1000,
      },
    ]);

    const request = new Request("http://localhost");
    const response = await GET(request, { params: Promise.resolve({ id: bankId.toString() }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    const body = await response.json();
    expect(body.charter.totalLoans).toBe(1500);
    expect(body.loans.map((loan: { borrowerType: string }) => loan.borrowerType)).toEqual(
      expectedRows
    );
    if (expectedRows.includes("character")) {
      expect(body.loans[0]).toMatchObject({
        borrower: { name: "Borrowing Person" },
        status: "arrears",
        arrearsTurns: 3,
      });
    } else {
      expect(JSON.stringify(body)).not.toContain("Borrowing Person");
    }
    if (expectedRows.includes("corporation")) {
      expect(body.loans.at(-1)).toMatchObject({
        borrower: { name: "Borrowing Firm" },
        status: "pending",
      });
    } else {
      expect(JSON.stringify(body)).not.toContain("Borrowing Firm");
    }
  }
);

it("calculates household balances and stance estimates beyond the recent loan list", async () => {
  const db = createInMemoryDb();
  const bankId = new ObjectId();
  const bankUser = new ObjectId();
  const bankCeo = new ObjectId();
  const bankCorporationId = bankId;
  mocks.getDb.mockResolvedValue(db);
  mocks.requireAuth.mockResolvedValue({
    ok: true,
    user: { userId: bankUser.toString(), character: { _id: bankCeo } },
  });
  db.seed("corporations", [
    {
      _id: bankId,
      name: "Bank",
      countryId: "US",
      liquidCapital: 10_000_000,
      userId: bankUser,
      ceoId: bankCeo,
      bankCharter: {
        type: "retail",
        status: "active",
        currency: "USD",
        charteredTurn: 10,
        postedCapital: 5_000_000,
        cashReserves: 5_000_000,
        npcDeposits: 5_000_000,
        totalDeposits: 5_000_000,
        totalLoans: 1_000_000,
      },
    },
  ]);
  db.seed("centralBanks", [{ _id: "US", primeRate: 3 }]);
  const household = { bankCorporationId, borrowerType: "npcBulk", creditBand: "AAA" };
  db.seed("bankLoans", [
    ...Array.from({ length: 200 }, (_, index) => ({
      _id: new ObjectId(),
      bankCorporationId,
      charteredTurn: 10,
      borrowerType: "character",
      status: "repaid",
      originatedTurn: 20 + index,
    })),
    {
      ...household,
      charteredTurn: 10,
      originatedTurn: 11,
      status: "current",
      outstanding: 750_000,
    },
    { ...household, originatedTurn: 12, status: "arrears", outstanding: 250_000 },
    { ...household, charteredTurn: 5, originatedTurn: 13, status: "current", outstanding: 50_000 },
    { ...household, charteredTurn: 10, originatedTurn: 14, status: "repaid", outstanding: 50_000 },
  ]);

  const response = await GET(new Request("http://localhost"), {
    params: Promise.resolve({ id: bankId.toString() }),
  });
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.loans).toHaveLength(200);
  expect(body.householdBook.total).toBe(1_000_000);
  expect(body.householdBook.rows[0]).toMatchObject({
    band: "AAA",
    outstanding: 1_000_000,
    tranches: 2,
  });
  expect(body.outlook.stancePreview).toHaveLength(3);
  for (const stance of body.outlook.stancePreview) {
    expect(stance.turnsToTarget).toBeLessThan(40);
  }
});
