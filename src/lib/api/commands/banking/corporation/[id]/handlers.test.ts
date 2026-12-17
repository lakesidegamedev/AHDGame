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

it.each([true, false])("reads older active household loans for admin=%s", async (isAdmin) => {
  const db = createInMemoryDb();
  const bankId = new ObjectId();
  const borrowerId = new ObjectId();
  mocks.getDb.mockResolvedValue(db);
  mocks.requireAuth.mockResolvedValue({
    ok: true,
    user: { userId: new ObjectId().toString(), isAdmin },
  });
  db.seed("gameState", [{ _id: "current", currentTurn: 401 }]);
  db.seed("centralBanks", [{ _id: "US", primeRate: 2, bankReserveRequirement: 0.1 }]);
  db.seed("corporations", [
    {
      _id: bankId,
      name: "Bank",
      countryId: "US",
      liquidCurrencyCode: "USD",
      bankCharter: {
        type: "retail",
        status: "active",
        currency: "USD",
        charteredTurn: 10,
        postedCapital: 1_000_000,
        cashReserves: 1_000_000,
        totalLoans: 1_000_000,
        npcDeposits: 1_200_000,
        depositOffset: 0,
        lendingOffset: 2,
      },
    },
    { _id: borrowerId, name: "Private borrower" },
  ]);
  const household = {
    bankCorporationId: bankId,
    borrowerType: "npcBulk",
    originatedTurn: 12,
    ratePercent: 4,
  };
  db.seed("bankLoans", [
    {
      ...household,
      _id: new ObjectId(),
      charteredTurn: 10,
      creditBand: "AAA",
      status: "current",
      outstanding: 300_000,
    },
    { ...household, _id: new ObjectId(), status: "arrears", outstanding: 100_000 },
    {
      ...household,
      _id: new ObjectId(),
      charteredTurn: 1,
      status: "current",
      outstanding: 500_000,
    },
    {
      ...household,
      _id: new ObjectId(),
      charteredTurn: 10,
      status: "defaulted",
      outstanding: 500_000,
    },
    {
      ...household,
      _id: new ObjectId(),
      bankCorporationId: new ObjectId(),
      status: "current",
      outstanding: 500_000,
    },
    ...Array.from({ length: 201 }, (_, i) => ({
      _id: new ObjectId(),
      bankCorporationId: bankId,
      charteredTurn: 10,
      borrowerType: "corporation",
      borrowerId,
      status: i === 200 ? "repaid" : "current",
      originatedTurn: 400 - i,
      ratePercent: 4,
      outstanding: i === 200 ? 0 : 3000,
    })),
  ]);

  const response = await GET(new Request("http://localhost"), {
    params: Promise.resolve({ id: bankId.toString() }),
  });
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.charter.totalLoans).toBe(1_000_000);
  expect.soft(body.householdBook.total).toBe(400_000);
  expect
    .soft(body.householdBook.rows)
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ band: "AAA", outstanding: 300_000, tranches: 1, target: 48_000 }),
        expect.objectContaining({ band: "A", outstanding: 100_000, tranches: 1, isLegacy: true }),
      ])
    );
  // $1.08m after reserves, less $600k in named loans; $216,000 conservative target.
  expect.soft(body.outlook.stancePreview[0]).toMatchObject({
    profile: "conservative",
    fundingTied: 216_000,
    turnsToTarget: 19,
  });
  expect(body.loans).toHaveLength(isAdmin ? 200 : 0);
  if (isAdmin) expect(body.loans.at(-1)).toMatchObject({ originatedTurn: 201 });
  else expect(JSON.stringify(body)).not.toContain("Private borrower");
});
