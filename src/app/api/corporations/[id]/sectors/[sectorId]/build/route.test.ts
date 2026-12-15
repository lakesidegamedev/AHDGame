import { ObjectId } from "mongodb";
import { expect, it, vi } from "vitest";
import { getAuthUser } from "@/lib/auth";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { GET } from "../route";
import { POST } from "./route";

let db: MockDb;
vi.mock("@/lib/mongodb", () => ({ getDb: async () => db }));
vi.mock("@/lib/auth", () => ({ getAuthUser: vi.fn(), clearAuthCookie: vi.fn() }));

it.each([
  { viewer: "signed out", expected: 401 },
  { viewer: "another account", expected: 403 },
  { viewer: "another character on the CEO account", expected: 403 },
  { viewer: "CEO after approval", expected: 409 },
])(
  "protects the construction request on read and withdrawal for $viewer",
  async ({ viewer, expected }) => {
    db = createMockDb();
    const corporationId = new ObjectId();
    const userId = new ObjectId();
    const ceoId = new ObjectId();
    const sectorId = new ObjectId();
    const bankId = new ObjectId();
    const loanId = new ObjectId();
    const isCeo = viewer === "CEO after approval";
    const claimId = "pending-construction-claim";
    vi.mocked(getAuthUser).mockResolvedValue(
      viewer === "signed out"
        ? null
        : {
            userId: (viewer === "another account" ? new ObjectId() : userId).toHexString(),
            activeCharacterId: (isCeo ? ceoId : new ObjectId()).toHexString(),
            username: "viewer",
            email: "viewer@example.com",
            role: "player",
          }
    );
    db.collection("gameConfig").findOne.mockResolvedValue({
      privateBankingEnabled: true,
      bankConstructionFinanceEnabled: true,
      treasuryCashLedgerEnabled: true,
    });
    db.collection("exchangeRates")
      .find()
      .toArray.mockResolvedValue([{ currencyCode: "USD", rate: 1 }]);
    db.collection("corporations").findOne.mockResolvedValue({
      _id: corporationId,
      userId,
      ceoId,
      name: "Builder",
      countryId: "US",
      liquidCurrencyCode: "USD",
    });
    db.collection("corporateSectors").findOne.mockResolvedValue({
      _id: sectorId,
      corporationId,
      stateId: "CA",
      countryId: "US",
      sectorType: "construction",
      revenue: 1000,
      operatingCapacityUnits: 120,
      capitalStock: 120,
      constructionFinancing: {
        claimId,
        borrowerId: corporationId.toHexString(),
        bankId: bankId.toHexString(),
        loanId: loanId.toHexString(),
        status: isCeo ? "funding" : "awaiting_approval",
      },
    });
    const loans = db.collection("bankLoans");
    if (isCeo)
      loans.findOne.mockResolvedValue({
        _id: loanId,
        bankCorporationId: bankId,
        constructionDecision: "approve",
        constructionCollateral: { sectorId, claimId },
      });

    const params = Promise.resolve({
      id: corporationId.toHexString(),
      sectorId: sectorId.toHexString(),
    });
    const url = `http://localhost/api/corporations/${corporationId}/sectors/${sectorId}`;
    const view = await GET(new Request(url), { params });
    expect(view.status).toBe(200);
    const data = await view.json();
    expect(data.isCeo).toBe(isCeo);
    if (isCeo) {
      expect(data.plants.buildQuote.financing.pendingRequest).toEqual({
        claimId,
        status: "funding",
      });
    } else {
      expect(data.plants?.buildQuote?.financing).toBeUndefined();
      expect(JSON.stringify(data)).not.toContain(claimId);
    }

    const response = await POST(
      new Request(`${url}/build`, {
        method: "POST",
        body: JSON.stringify({ action: "withdraw_financing", claimId }),
      }),
      { params }
    );
    expect(response.status).toBe(expected);
    if (isCeo)
      expect(loans.findOne).toHaveBeenCalledWith({ _id: loanId, bankCorporationId: bankId });
    else expect(loans.findOne).not.toHaveBeenCalled();
    expect(loans.updateOne).not.toHaveBeenCalled();
    expect(db.collection("corporateSectors").updateOne).not.toHaveBeenCalled();
    expect(db.collection("corporations").updateOne).not.toHaveBeenCalled();
  }
);
