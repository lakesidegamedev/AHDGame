vi.mock("@/lib/db/sessionDb", async () =>
  (await import("@/lib/test-utils/atomicDomainMock")).atomicDomainMock()
);
vi.mock("@/lib/turn/currentTurn", () => ({ getCurrentTurn: vi.fn().mockResolvedValue(100) }));
vi.mock("@/lib/news", () => ({ generateOrderNews: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/legislation/enactTaxRate", () => ({
  applyTaxRateChange: vi.fn().mockResolvedValue(undefined),
}));

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { issueOrder } from "./issueOrder";
import { rescindOrder } from "./rescindOrder";
import { buildOrderRevertPolicyFields } from "./revertPolicy";
import { processGovernorExecutiveOrders } from "@/lib/turn/governorOrders";
import { applyTaxRateChange } from "@/lib/legislation/enactTaxRate";
import { generateOrderNews } from "@/lib/news";
import type { GovernorExecutiveOrder } from "@/lib/db/types/governorExecutiveOrder";

const STATE_SALES_TAX = {
  _id: "us_state_sales_tax",
  name: "State Sales Tax",
  description: "Sets the general state sales tax rate.",
  countryScope: "us" as const,
  allowedScope: "state" as const,
  taxSlider: {
    scope: "state" as const,
    taxType: "salesTax" as const,
    minRate: 0,
    maxRate: 20,
    step: 1,
    baselineRate: 6,
  },
  taxRateChange: { scope: "state" as const, taxType: "salesTax" as const },
};

const FEDERAL_CORP_TAX = {
  _id: "us_corp_tax",
  name: "Federal Corporate Tax",
  countryScope: "us" as const,
  allowedScope: "national" as const,
  taxSlider: {
    scope: "federal" as const,
    taxType: "domesticCorporateTax" as const,
    minRate: 0,
    maxRate: 50,
    step: 1,
    baselineRate: 21,
  },
};

function setupTaxDb(currentSalesRate: number, legType: unknown = STATE_SALES_TAX) {
  const db = createMockDb() as unknown as MockDb;
  db.collection("gameState").findOne.mockResolvedValue({
    _id: "current",
    currentTurn: 100,
    isProcessing: false,
  });
  db.collection("governorOfficeState").findOne.mockResolvedValue({
    countryId: "US",
    stateId: "CA",
    gubernatorialActions: 3,
  });
  db.collection("governorExecutiveOrders").find.mockReturnValue({
    toArray: vi.fn().mockResolvedValue([]),
    sort: vi.fn().mockReturnThis(),
  });
  db.collection("statePolicies").findOne.mockResolvedValue(null);
  db.collection("legislationTypes").findOne.mockResolvedValue(legType);
  db.collection("stateBudgets").findOne.mockResolvedValue({
    _id: "CA",
    countryId: "US",
    taxRates: { salesTax: currentSalesRate },
  });
  return db;
}

describe("temporary tax executive orders", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("issues a bounded 1-step state tax order, records rate snapshots, and applies the rate change", async () => {
    const db = setupTaxDb(6);
    const result = await issueOrder(db as never, {
      countryId: "US",
      stateId: "CA",
      characterId: new ObjectId(),
      characterName: "Gov. Rivera",
      legislationTypeId: STATE_SALES_TAX._id,
      effectDirection: 1,
      steps: 1,
    });

    expect(result.status).toBe(200);
    expect(result.body.taxRateAfter).toBe(8);
    expect(result.body.expiresAtTurn).toBe(124);

    const insertedOrder = db.collectionMocks.governorExecutiveOrders.insertOne.mock
      .calls[0]![0] as GovernorExecutiveOrder;
    expect(insertedOrder.taxRateBefore).toBe(6);
    expect(insertedOrder.taxRateAfter).toBe(8);
    expect(insertedOrder.policyOptionIdBefore).toBe("rate:6");

    expect(applyTaxRateChange).toHaveBeenCalledWith(
      expect.anything(),
      STATE_SALES_TAX,
      8,
      "CA",
      0,
      "US"
    );
    expect(generateOrderNews).toHaveBeenCalledWith(
      expect.objectContaining({
        policyOptionNameBefore: "Rate: 6%",
        policyOptionNameAfter: "Rate: 8%",
      })
    );
  });

  it("rejects federal tax laws on a state governor order", async () => {
    const db = setupTaxDb(6, FEDERAL_CORP_TAX);
    const result = await issueOrder(db as never, {
      countryId: "US",
      stateId: "CA",
      characterId: new ObjectId(),
      characterName: "Gov. Rivera",
      legislationTypeId: FEDERAL_CORP_TAX._id,
      effectDirection: -1,
      steps: 1,
    });

    expect(result.status).toBe(400);
    expect(result.body.error).toContain("scope");
    expect(applyTaxRateChange).not.toHaveBeenCalled();
  });

  it("rejects a 2-step tax cut when 1 step already hits the 0% floor", async () => {
    const db = setupTaxDb(1);
    const result = await issueOrder(db as never, {
      countryId: "US",
      stateId: "CA",
      characterId: new ObjectId(),
      characterName: "Gov. Rivera",
      legislationTypeId: STATE_SALES_TAX._id,
      effectDirection: -1,
      steps: 2,
    });

    expect(result.status).toBe(400);
    expect(result.body.error).toContain("pick 1 step instead");
    expect(applyTaxRateChange).not.toHaveBeenCalled();
  });

  it("reverts the state tax rate when a tax executive order is rescinded", async () => {
    const orderId = new ObjectId();
    const policyId = new ObjectId();
    const db = createMockDb() as unknown as MockDb;
    db.collection("governorExecutiveOrders").findOne.mockResolvedValue({
      _id: orderId,
      countryId: "US",
      stateId: "CA",
      legislationTypeId: STATE_SALES_TAX._id,
      effectDirection: 1,
      steps: 1,
      policyOptionIndexBefore: 0,
      policyOptionIndexAfter: 0,
      taxRateBefore: 6,
      taxRateAfter: 8,
      policyOptionIdBefore: "rate:6",
      economicBefore: 0,
      socialBefore: 0,
      status: "active",
    });
    db.collection("statePolicies").findOne.mockResolvedValue({
      _id: policyId,
      stateId: "CA",
      legislationTypeId: STATE_SALES_TAX._id,
      enactedBy: { kind: "order", id: orderId },
    });
    db.collection("legislationTypes").findOne.mockResolvedValue(STATE_SALES_TAX);

    const res = await rescindOrder(db as never, {
      orderId,
      countryId: "US",
      stateId: "CA",
      rescindedByCharacterId: new ObjectId(),
    });

    expect(res.status).toBe(200);
    expect(applyTaxRateChange).toHaveBeenCalledWith(
      expect.anything(),
      STATE_SALES_TAX,
      6,
      "CA",
      0,
      "US"
    );
  });

  it("leaves a newer law's rate alone when an older tax order is rescinded", async () => {
    const orderId = new ObjectId();
    const db = createMockDb() as unknown as MockDb;
    db.collection("governorExecutiveOrders").findOne.mockResolvedValue({
      _id: orderId,
      countryId: "US",
      stateId: "CA",
      legislationTypeId: STATE_SALES_TAX._id,
      policyOptionIndexBefore: 0,
      taxRateBefore: 6,
      taxRateAfter: 8,
      status: "active",
    });
    db.collection("statePolicies").findOne.mockResolvedValue({
      _id: new ObjectId(),
      stateId: "CA",
      legislationTypeId: STATE_SALES_TAX._id,
      enactedBy: { kind: "order", id: orderId },
    });
    db.collection("legislationTypes").findOne.mockResolvedValue(STATE_SALES_TAX);
    db.collection("stateBudgets").findOne.mockResolvedValue({
      _id: "CA",
      countryId: "US",
      taxRates: { salesTax: 4 },
    });

    const res = await rescindOrder(db as never, {
      orderId,
      countryId: "US",
      stateId: "CA",
      rescindedByCharacterId: new ObjectId(),
    });

    expect(res.status).toBe(200);
    expect(applyTaxRateChange).not.toHaveBeenCalled();
  });

  it("reverts the state tax rate automatically when a tax executive order expires after 24 turns", async () => {
    const orderId = new ObjectId();
    const policyId = new ObjectId();
    const order: GovernorExecutiveOrder = {
      _id: orderId,
      countryId: "US",
      stateId: "CA",
      issuedByCharacterId: new ObjectId(),
      issuedByName: "Gov. Rivera",
      legislationTypeId: STATE_SALES_TAX._id,
      effectDirection: 1,
      steps: 1,
      policyOptionIndexBefore: 0,
      policyOptionIndexAfter: 0,
      taxRateBefore: 6,
      taxRateAfter: 8,
      policyOptionIdBefore: "rate:6",
      economicBefore: 0,
      socialBefore: 0,
      issuedAtTurn: 100,
      expiresAtTurn: 124,
      status: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const db = createMockDb() as unknown as MockDb;
    db.collection("governorExecutiveOrders").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([order]),
    });
    db.collection("statePolicies").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: policyId,
          countryId: "US",
          stateId: "CA",
          legislationTypeId: STATE_SALES_TAX._id,
          enactedBy: { kind: "order", id: orderId },
        },
      ]),
    });
    db.collection("legislationTypes").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([STATE_SALES_TAX]),
    });
    db.collection("statePolicies").bulkWrite.mockResolvedValue({ matchedCount: 1 });
    db.collection("governorExecutiveOrders").bulkWrite.mockResolvedValue({ matchedCount: 1 });

    const out = await processGovernorExecutiveOrders(db as never, 124);
    expect(out).toEqual({ expired: 1, superseded: 0 });
    expect(applyTaxRateChange).toHaveBeenCalledWith(
      expect.anything(),
      STATE_SALES_TAX,
      6,
      "CA",
      0,
      "US"
    );

    const reverted = buildOrderRevertPolicyFields(order, STATE_SALES_TAX as never, 124);
    expect(reverted.policyOptionId).toBe("rate:6");
    expect(reverted.enactedBy).toEqual({ kind: "expiry", id: orderId });
  });
});
