import type { SupplyAgreementSettlements } from "./settleSupplyAgreementsAllocation";
import type { SupplyPlanPart } from "./supplyAgreementPlan";
vi.mock("./supplyAgreementPlan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./supplyAgreementPlan")>();
  return {
    ...actual,
    prepareSupplyCashPlan: async (
      db: Db,
      turn: number,
      _now: Date,
      prepare: (db: Db) => Promise<SupplyAgreementSettlements>,
      receiveFreshParts?: (parts: SupplyPlanPart[]) => void
    ) => {
      const plan = await prepare(db);
      receiveFreshParts?.([plan]);
      return { ...plan, turn, parts: [plan] };
    },
    pendingSupplyCashPlans: async () => [],
    loadSupplyPlanParts: async (_db: Db, manifest: { parts: SupplyPlanPart[] }) => manifest.parts,
    replaySupplyPlan: async (
      db: Db,
      manifest: { parts: SupplyPlanPart[] },
      apply: (db: Db, part: SupplyPlanPart) => Promise<void>
    ) => {
      for (const part of manifest.parts) await apply(db, part);
      return manifest.parts;
    },
  };
});
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { COMMODITY_BASE_PRICES, type CommodityType } from "@/lib/constants/commodities";
import { TURNS_PER_DAY } from "@/lib/constants/turnTime";
import { PRICE_REALIZATION_MAX, priceRealizationFactor } from "@/lib/market/priceRealization";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  computeDemandCappedContractReservations,
  computeSupplyAgreementBuyerDemand,
  computeSupplyAgreementSettlements,
  settleSupplyAgreements,
  type SettleCorpInfo,
} from "./settleSupplyAgreements";
import {
  CONTRACT_DAMAGES_CAP_FRACTION,
  CONTRACT_SHORTFALL_PENALTY,
} from "@/lib/db/types/supplyAgreement";
import { createAsyncIterableCursor, createMockDb } from "@/lib/test-utils/mockDb";
import { fundedPairFlowKey } from "./rules/contractFundedDeliveries";
import type { CorporationLookups } from "./types";

const createNotifications = vi.fn();
vi.mock("@/lib/notifications", () => ({
  createNotifications: (...a: unknown[]) => createNotifications(...a),
}));

const now = new Date("2026-01-01T00:00:00Z");
const commodity = Object.keys(COMMODITY_BASE_PRICES)[0] as CommodityType;
// Settlement prices one turn of a daily-basis volume: base price / TURNS_PER_DAY.
const base = COMMODITY_BASE_PRICES[commodity] / TURNS_PER_DAY;
const ratio: ReadonlyMap<CommodityType, number> = new Map([[commodity, 1]]);

const supId = new ObjectId();
const buyId = new ObjectId();
const S = supId.toString();
const B = buyId.toString();

function makeInfo(
  fxRate = 1,
  ccy: CurrencyCode | undefined = "USD" as CurrencyCode
): (id: string) => SettleCorpInfo | undefined {
  return (id) =>
    id === S
      ? { _id: supId, name: "Sup", ccy, fxRate }
      : id === B
        ? { _id: buyId, name: "Buy", ccy, fxRate }
        : undefined;
}

describe("computeSupplyAgreementSettlements", () => {
  it("measures the buyer's current input consumption on the live plants unit basis", () => {
    const demand = computeSupplyAgreementBuyerDemand({
      sectors: [
        {
          corporationId: B,
          sectorType: "manufacturing",
          revenueAnchor: 30_000,
          strategyId: "standard",
          productionPolicyLevel: 0,
          producedUnits: 50,
          capacityUnits: 100,
          mothballed: false,
          isNatcorp: false,
        },
        {
          corporationId: B,
          sectorType: "manufacturing",
          revenueAnchor: 30_000,
          strategyId: "standard",
          productionPolicyLevel: 0,
          producedUnits: 100,
          capacityUnits: 100,
          mothballed: true,
          isNatcorp: false,
        },
      ],
      currentTurn: 5,
      unitScale: 3,
      plantsEnabled: true,
    });

    expect(demand.get(B)?.get("energy")).toBe(135);
  });

  it("caps clearing reservations at named buyers' combined physical demand", () => {
    const supplier2 = new ObjectId().toString();
    const buyer2 = new ObjectId().toString();
    const reservations = computeDemandCappedContractReservations({
      agreements: [
        {
          supplierCorpId: S,
          buyerCorpId: B,
          commodity,
          volumeCap: 100,
          pricePremium: 0,
        },
        {
          supplierCorpId: S,
          buyerCorpId: buyer2,
          commodity,
          volumeCap: 100,
          pricePremium: 0,
        },
        {
          supplierCorpId: supplier2,
          buyerCorpId: B,
          commodity,
          volumeCap: 100,
          pricePremium: 0,
        },
      ],
      buyerDemandByCorpCommodity: new Map([
        [B, new Map([[commodity, 100]])],
        [buyer2, new Map([[commodity, 100]])],
      ]),
    });

    expect(reservations.get(S)?.get(commodity)).toBe(150);
    expect(reservations.get(supplier2)?.get(commodity)).toBe(50);
  });

  it("caps a buyer's delivery and premium at its actual commodity consumption", () => {
    const r = computeSupplyAgreementSettlements({
      agreements: [
        {
          agreementId: "agreement-1",
          supplierCorpId: S,
          buyerCorpId: B,
          commodity,
          volumeCap: 100,
          pricePremium: 0.2,
        },
      ],
      contractSettlementByCorp: new Map([[S, new Map([[commodity, 100]])]]),
      buyerDemandByCorpCommodity: new Map([[B, new Map([[commodity, 30]])]]),
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: makeInfo(),
      turn: 5,
      now,
    });

    expect(r.deliveries).toEqual([
      {
        agreementId: "agreement-1",
        supplierCorpId: S,
        buyerCorpId: B,
        commodity,
        contractedUnits: 100,
        deliveredUnits: 30,
        turn: 5,
        buyerConsumptionUnits: 30,
        // #1147: recorded on every delivery so the UI can distinguish "met the
        // contract" from "never settled". No production sink here ⇒ nothing to
        // charge for, and no ceiling is known ⇒ `achievableUnits` stays absent.
        shortfallUnits: 0,
        penaltyAnchor: 0,
        supplierCashDeltaLocal: 30 * base * 0.2,
        supplierCurrencyCode: "USD",
        buyerCashDeltaLocal: -(30 * base * 0.2),
        buyerCurrencyCode: "USD",
      },
    ]);
    expect(r.deltaByCorp.get(S)).toBeCloseTo(30 * base * 0.2);
    expect(r.deltaByCorp.get(B)).toBeCloseTo(-(30 * base * 0.2));
  });

  it("routes available contract supply across buyers without stranding deliverable units", () => {
    const supplier2 = new ObjectId().toString();
    const buyer2 = new ObjectId().toString();
    const r = computeSupplyAgreementSettlements({
      agreements: [
        {
          agreementId: "s1-b1",
          supplierCorpId: S,
          buyerCorpId: B,
          commodity,
          volumeCap: 100,
          pricePremium: 0,
        },
        {
          agreementId: "s1-b2",
          supplierCorpId: S,
          buyerCorpId: buyer2,
          commodity,
          volumeCap: 100,
          pricePremium: 0,
        },
        {
          agreementId: "s2-b1",
          supplierCorpId: supplier2,
          buyerCorpId: B,
          commodity,
          volumeCap: 100,
          pricePremium: 0,
        },
      ],
      contractSettlementByCorp: new Map([
        [S, new Map([[commodity, 100]])],
        [supplier2, new Map([[commodity, 100]])],
      ]),
      buyerDemandByCorpCommodity: new Map([
        [B, new Map([[commodity, 100]])],
        [buyer2, new Map([[commodity, 100]])],
      ]),
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: () => undefined,
      turn: 5,
      now,
    });

    expect(r.deliveries.reduce((sum, delivery) => sum + delivery.deliveredUnits, 0)).toBe(200);
    expect(r.deliveries.find((delivery) => delivery.agreementId === "s1-b2")?.deliveredUnits).toBe(
      100
    );
    expect(r.deliveries.find((delivery) => delivery.agreementId === "s2-b1")?.deliveredUnits).toBe(
      100
    );
  });

  it("shares scarce supplier output proportionally instead of giving the first row everything", () => {
    const buyer2 = new ObjectId().toString();
    const available = 651_958.145;
    const firstCap = 1_800_000;
    const secondCap = 4_000_000;
    const run = (reverse: boolean) => {
      const agreements = [
        {
          agreementId: "smaller-contract",
          supplierCorpId: S,
          buyerCorpId: B,
          commodity,
          volumeCap: firstCap,
          pricePremium: 0,
        },
        {
          agreementId: "larger-contract",
          supplierCorpId: S,
          buyerCorpId: buyer2,
          commodity,
          volumeCap: secondCap,
          pricePremium: 0,
        },
      ];
      const result = computeSupplyAgreementSettlements({
        agreements: reverse ? agreements.reverse() : agreements,
        contractSettlementByCorp: new Map([[S, new Map([[commodity, available]])]]),
        buyerDemandByCorpCommodity: new Map([
          [B, new Map([[commodity, firstCap]])],
          [buyer2, new Map([[commodity, secondCap]])],
        ]),
        eraUnitScale: 1,
        priceRatioByCommodity: ratio,
        corpInfo: () => undefined,
        turn: 5,
        now,
      });
      return new Map(
        result.deliveries.map((delivery) => [delivery.agreementId, delivery.deliveredUnits])
      );
    };

    const forward = run(false);
    const reversed = run(true);
    const expectedSmaller = available * (firstCap / (firstCap + secondCap));
    const expectedLarger = available * (secondCap / (firstCap + secondCap));

    expect(forward.get("smaller-contract")).toBeCloseTo(expectedSmaller, 5);
    expect(forward.get("larger-contract")).toBeCloseTo(expectedLarger, 5);
    expect(reversed).toEqual(forward);
  });

  it("keeps agreement caps while rebalancing a supplier across shared buyer demand", () => {
    const supplier2 = new ObjectId().toString();
    const buyer2 = new ObjectId().toString();
    const result = computeSupplyAgreementSettlements({
      agreements: [
        {
          agreementId: "main-buyer",
          supplierCorpId: S,
          buyerCorpId: B,
          commodity,
          volumeCap: 100,
          pricePremium: 0,
        },
        {
          agreementId: "alternate-supplier",
          supplierCorpId: supplier2,
          buyerCorpId: B,
          commodity,
          volumeCap: 100,
          pricePremium: 0,
        },
        {
          agreementId: "small-buyer",
          supplierCorpId: S,
          buyerCorpId: buyer2,
          commodity,
          volumeCap: 10,
          pricePremium: 0,
        },
      ],
      contractSettlementByCorp: new Map([
        [S, new Map([[commodity, 110]])],
        [supplier2, new Map([[commodity, 0]])],
      ]),
      buyerDemandByCorpCommodity: new Map([
        [B, new Map([[commodity, 100]])],
        [buyer2, new Map([[commodity, 10]])],
      ]),
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: () => undefined,
      turn: 5,
      now,
    });
    const delivered = new Map(
      result.deliveries.map((delivery) => [delivery.agreementId, delivery.deliveredUnits])
    );

    expect(delivered.get("main-buyer")).toBeCloseTo(100, 6);
    expect(delivered.get("small-buyer")).toBeCloseTo(10, 6);
    expect(delivered.get("alternate-supplier") ?? 0).toBe(0);
  });

  it("credits supplier and debits buyer the premium; conserves cash", () => {
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 100, pricePremium: 0.2 },
      ],
      contractSettlementByCorp: new Map([[S, new Map([[commodity, 100]])]]),
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: makeInfo(),
      turn: 5,
      now,
    });
    const expected = 100 * base * 0.2;
    expect(r.deltaByCorp.get(S)).toBeCloseTo(expected);
    expect(r.deltaByCorp.get(B)).toBeCloseTo(-expected);
    expect(r.deltaByCorp.get(S)! + r.deltaByCorp.get(B)!).toBeCloseTo(0); // conserved (same fx)
    expect(r.settledCount).toBe(1);
    expect(r.txEntries).toHaveLength(2);
    expect(r.txEntries[0]!.type).toBe("corp_supply_agreement");
  });

  it("negative premium reverses direction (supplier subsidises buyer)", () => {
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 100, pricePremium: -0.1 },
      ],
      contractSettlementByCorp: new Map([[S, new Map([[commodity, 100]])]]),
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: makeInfo(),
      turn: 5,
      now,
    });
    const expected = 100 * base * -0.1;
    expect(r.deltaByCorp.get(S)).toBeCloseTo(expected); // negative → supplier loses
    expect(r.deltaByCorp.get(B)).toBeCloseTo(-expected); // buyer gains
  });

  it("splits a supplier's cleared units across its agreements pro-rata by cap", () => {
    const B2 = new ObjectId();
    const info = (id: string): SettleCorpInfo | undefined =>
      id === S
        ? { _id: supId, name: "Sup", ccy: "USD" as CurrencyCode, fxRate: 1 }
        : id === B
          ? { _id: buyId, name: "Buy1", ccy: "USD" as CurrencyCode, fxRate: 1 }
          : id === B2.toString()
            ? { _id: B2, name: "Buy2", ccy: "USD" as CurrencyCode, fxRate: 1 }
            : undefined;
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 100, pricePremium: 0.1 },
        {
          supplierCorpId: S,
          buyerCorpId: B2.toString(),
          commodity,
          volumeCap: 300,
          pricePremium: 0.1,
        },
      ],
      // Supplier only cleared 200 of the 400 contracted units.
      contractSettlementByCorp: new Map([[S, new Map([[commodity, 200]])]]),
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: info,
      turn: 5,
      now,
    });
    const p1 = 50 * base * 0.1; // 200 × 100/400 = 50 units
    const p2 = 150 * base * 0.1; // 200 × 300/400 = 150 units
    expect(r.deltaByCorp.get(B)).toBeCloseTo(-p1);
    expect(r.deltaByCorp.get(B2.toString())).toBeCloseTo(-p2);
    expect(r.deltaByCorp.get(S)).toBeCloseTo(p1 + p2); // supplier accrues both legs
  });

  it("settles nothing when no contracted units cleared", () => {
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 100, pricePremium: 0.2 },
      ],
      contractSettlementByCorp: new Map(), // nothing cleared
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: makeInfo(),
      turn: 5,
      now,
    });
    expect(r.settledCount).toBe(0);
    expect(r.deltaByCorp.size).toBeCloseTo(0);
    expect(r.txEntries).toHaveLength(0);
  });

  it("skips an agreement whose counterparty corp is missing", () => {
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 100, pricePremium: 0.2 },
      ],
      contractSettlementByCorp: new Map([[S, new Map([[commodity, 100]])]]),
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: (id) =>
        id === S ? { _id: supId, name: "Sup", ccy: "USD" as CurrencyCode, fxRate: 1 } : undefined,
      turn: 5,
      now,
    });
    expect(r.settledCount).toBe(0);
  });

  it("conserves value in ₳ across currencies (local legs differ by fx)", () => {
    // Supplier books in a ~100/₳ currency, buyer in USD (~1/₳).
    const info = (id: string): SettleCorpInfo | undefined =>
      id === S
        ? { _id: supId, name: "Sup", ccy: "JPY" as CurrencyCode, fxRate: 100 }
        : id === B
          ? { _id: buyId, name: "Buy", ccy: "USD" as CurrencyCode, fxRate: 1 }
          : undefined;
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 100, pricePremium: 0.2 },
      ],
      contractSettlementByCorp: new Map([[S, new Map([[commodity, 100]])]]),
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: info,
      turn: 5,
      now,
    });
    const premiumAnchor = 100 * base * 0.2;
    expect(r.deltaByCorp.get(S)).toBeCloseTo(premiumAnchor * 100); // supplier ccy
    expect(r.deltaByCorp.get(B)).toBeCloseTo(-(premiumAnchor * 1)); // buyer ccy
    // Convert each leg back to ₳ → equal and opposite.
    const supAnchor = r.deltaByCorp.get(S)! / 100;
    const buyAnchor = r.deltaByCorp.get(B)! / 1;
    expect(Math.abs(supAnchor + buyAnchor)).toBeLessThan(1); // conserved within rounding
  });
});

describe("settleSupplyAgreements delivery persistence", () => {
  it("defers delivery projections while returning the frozen settlement", async () => {
    const db = createMockDb();
    db.collection("corporations");
    db.collection("supplyAgreements");
    const jobs: Array<() => Promise<void>> = [];
    const result = await settleSupplyAgreements({
      db: db as unknown as Db,
      lookups: {
        eraUnitScale: 1,
        corpById: new Map(),
        exchangeRatesByCurrency: new Map([["USD", 1]]),
      } as unknown as CorporationLookups,
      agreements: [
        {
          agreementId: new ObjectId().toString(),
          supplierCorpId: S,
          buyerCorpId: B,
          commodity,
          volumeCap: 100,
          pricePremium: 0,
        },
      ],
      contractSettlementByCorp: new Map([[S, new Map([[commodity, 100]])]]),
      priceRatioByCommodity: ratio,
      turn: 5,
      now,
      thresholds: {} as never,
      defer: (_label, job) => jobs.push(job),
    });
    expect(result.deliveries).toHaveLength(1);
    expect(jobs).toHaveLength(1);
    expect(db.collectionMocks.supplyAgreements.bulkWrite).not.toHaveBeenCalled();
    await jobs[0]!();
    expect(db.collectionMocks.supplyAgreements.bulkWrite).toHaveBeenCalled();
  });
  it("skips an idle fixed agreement when its recorded prices still match", async () => {
    const db = createMockDb();
    db.collection("corporations");
    db.collection("supplyAgreements");
    await settleSupplyAgreements({
      db: db as never,
      lookups: {
        eraUnitScale: 1,
        corpById: new Map(),
        exchangeRatesByCurrency: new Map([["USD", 1]]),
      } as CorporationLookups,
      agreements: [
        {
          agreementId: new ObjectId().toString(),
          supplierCorpId: S,
          buyerCorpId: B,
          commodity,
          volumeCap: 100,
          pricePremium: 0,
          priceMode: "fixed",
          fixedUnitPrice: 100,
          lastMarketUnitPrice: COMMODITY_BASE_PRICES[commodity] * (ratio.get(commodity) ?? 1),
          lastContractUnitPrice: 100,
          lastDeliveryTurn: 4,
          lastDeliveredUnits: 0,
        },
      ],
      contractSettlementByCorp: new Map(),
      priceRatioByCommodity: ratio,
      turn: 5,
      now,
      thresholds: {} as never,
    });
    expect(db.collectionMocks.supplyAgreements.bulkWrite).not.toHaveBeenCalled();
  });

  it("records every agreement's delivered units even when its price is exactly at market", async () => {
    const db = createMockDb();
    db.collection("corporations");
    db.collectionMocks.corporations.bulkWrite.mockImplementation(async (ops: unknown[]) => ({
      matchedCount: ops.length,
    }));
    db.collection("supplyAgreements");
    const agreementId = new ObjectId();

    await settleSupplyAgreements({
      db: db as unknown as Db,
      lookups: {
        eraUnitScale: 1,
        corpById: new Map(),
        exchangeRatesByCurrency: new Map([["USD", 1]]),
      } as unknown as CorporationLookups,
      agreements: [
        {
          agreementId: agreementId.toString(),
          supplierCorpId: S,
          buyerCorpId: B,
          commodity,
          volumeCap: 100,
          pricePremium: 0,
          lastDeliveryTurn: 4,
          lastDeliveredUnits: 0,
          lastBuyerConsumptionUnits: 25,
        },
      ],
      contractSettlementByCorp: new Map([[S, new Map([[commodity, 100]])]]),
      buyerDemandByCorpCommodity: new Map([[B, new Map([[commodity, 30]])]]),
      priceRatioByCommodity: ratio,
      turn: 5,
      now,
      thresholds: {} as never,
    });

    expect(db.collectionMocks.supplyAgreements.bulkWrite).toHaveBeenCalledWith(
      [
        {
          updateOne: {
            filter: {
              _id: agreementId,
              $or: [{ lastDeliveryTurn: { $exists: false } }, { lastDeliveryTurn: { $lte: 5 } }],
            },
            update: {
              $set: {
                lastDeliveryTurn: 5,
                lastDeliveredUnits: 30,
                lastBuyerConsumptionUnits: 30,
                previousDeliveryTurn: 4,
                previousDeliveredUnits: 0,
                previousBuyerConsumptionUnits: 25,
                // #1147: persisted so the contract row can explain its own
                // charge. Zero here means no production sink, so nothing is owed.
                lastShortfallUnits: 0,
                lastShortfallPenaltyAnchor: 0,
                lastSupplierCashDelta: 0,
                lastBuyerCashDelta: 0,
                lastUnpaidSettlementAnchor: 0,
                updatedAt: now,
              },
              $unset: {
                lastAchievableUnits: "",
                lastCreditedProductionUnits: "",
                lastSupplierCashCurrency: "",
                lastBuyerCashCurrency: "",
              },
            },
          },
        },
      ],
      { ordered: false }
    );
  });

  it("uses the current database balance for the solvency floor", async () => {
    const db = createMockDb();
    db.collection("corporations");
    db.collectionMocks.corporations.bulkWrite.mockImplementation(async (ops: unknown[]) => ({
      matchedCount: ops.length,
    }));
    db.collection("supplyAgreements");
    const supplier = {
      _id: supId,
      name: "Sup",
      countryId: "US",
      liquidCurrencyCode: "USD",
      liquidCapital: 0,
    };
    const buyer = {
      _id: buyId,
      name: "Buy",
      countryId: "US",
      liquidCurrencyCode: "USD",
      liquidCapital: 1_000_000,
    };
    db.collectionMocks.corporations.find.mockReturnValue(
      createAsyncIterableCursor([
        { _id: supId, liquidCapital: 500 },
        { _id: buyId, liquidCapital: 1_000_000 },
      ])
    );

    await settleSupplyAgreements({
      db: db as unknown as Db,
      lookups: {
        eraUnitScale: 1,
        corpById: new Map([
          [S, supplier],
          [B, buyer],
        ]),
        exchangeRatesByCurrency: new Map([["USD", 1]]),
      } as unknown as CorporationLookups,
      agreements: [
        {
          supplierCorpId: S,
          buyerCorpId: B,
          commodity,
          volumeCap: 100,
          pricePremium: 0,
        },
      ],
      contractSettlementByCorp: new Map(),
      producedByCorpCommodity: new Map(),
      plantsEnabled: true,
      priceRatioByCommodity: ratio,
      turn: 5,
      now,
      thresholds: {} as never,
    });

    expect(db.collectionMocks.corporations.bulkWrite).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({
          updateOne: expect.objectContaining({
            filter: expect.objectContaining({ _id: supId }),
            update: expect.objectContaining({ $inc: { liquidCapital: -500 } }),
          }),
        }),
      ]),
      { ordered: false }
    );
  });
});

describe("computeSupplyAgreementSettlements - shortfall damages (P3b)", () => {
  it("does not penalize a supplier for contracted volume the buyer does not consume", () => {
    const r = computeSupplyAgreementSettlements({
      agreements: [
        {
          agreementId: "agreement-1",
          supplierCorpId: S,
          buyerCorpId: B,
          commodity,
          volumeCap: 100,
          pricePremium: 0,
        },
      ],
      contractSettlementByCorp: new Map(),
      buyerDemandByCorpCommodity: new Map([[B, new Map([[commodity, 30]])]]),
      producedByCorpCommodity: new Map(),
      plantsEnabled: true,
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: makeInfo(),
      turn: 5,
      now,
    });

    const penalty = 30 * base * CONTRACT_SHORTFALL_PENALTY;
    expect(r.deltaByCorp.get(S)).toBeCloseTo(-penalty);
    expect(r.deltaByCorp.get(B)).toBeCloseTo(penalty);
  });

  it("charges the supplier when it produced less than it contracted", () => {
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 100, pricePremium: 0 },
      ],
      // Delivered 60 of 100; only 60 were ever made.
      contractSettlementByCorp: new Map([[S, new Map([[commodity, 60]])]]),
      producedByCorpCommodity: new Map([[S, new Map([[commodity, 60]])]]),
      plantsEnabled: true,
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: makeInfo(),
      turn: 5,
      now,
    });
    const penalty = 40 * base * CONTRACT_SHORTFALL_PENALTY;
    expect(r.deltaByCorp.get(S)).toBeCloseTo(-penalty);
    expect(r.deltaByCorp.get(B)).toBeCloseTo(penalty);
    expect(r.deltaByCorp.get(S)! + r.deltaByCorp.get(B)!).toBeCloseTo(0); // conserved
  });

  it("charges nothing when production met the contract but the market did not take it", () => {
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 100, pricePremium: 0 },
      ],
      // Only 30 cleared, but the supplier MADE all 100 - not its breach.
      contractSettlementByCorp: new Map([[S, new Map([[commodity, 30]])]]),
      producedByCorpCommodity: new Map([[S, new Map([[commodity, 100]])]]),
      plantsEnabled: true,
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: makeInfo(),
      turn: 5,
      now,
    });
    expect(r.settledCount).toBe(0);
    expect(r.deltaByCorp.size).toBeCloseTo(0);
  });

  it("nets damages against the premium on the same agreement", () => {
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 100, pricePremium: 0.2 },
      ],
      contractSettlementByCorp: new Map([[S, new Map([[commodity, 50]])]]),
      producedByCorpCommodity: new Map([[S, new Map([[commodity, 50]])]]),
      plantsEnabled: true,
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: makeInfo(),
      turn: 5,
      now,
    });
    const premium = 50 * base * 0.2;
    const penalty = 50 * base * CONTRACT_SHORTFALL_PENALTY;
    expect(r.deltaByCorp.get(S)).toBeCloseTo(premium - penalty);
    expect(r.deltaByCorp.get(B)).toBeCloseTo(-(premium - penalty));
  });

  it("splits a shortfall across the supplier's agreements pro-rata by cap", () => {
    const B2 = new ObjectId();
    const info = (id: string): SettleCorpInfo | undefined =>
      id === S
        ? { _id: supId, name: "Sup", ccy: "USD" as CurrencyCode, fxRate: 1 }
        : id === B
          ? { _id: buyId, name: "Buy", ccy: "USD" as CurrencyCode, fxRate: 1 }
          : id === B2.toString()
            ? { _id: B2, name: "Buy2", ccy: "USD" as CurrencyCode, fxRate: 1 }
            : undefined;
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 75, pricePremium: 0 },
        {
          supplierCorpId: S,
          buyerCorpId: B2.toString(),
          commodity,
          volumeCap: 25,
          pricePremium: 0,
        },
      ],
      contractSettlementByCorp: new Map([[S, new Map([[commodity, 40]])]]),
      producedByCorpCommodity: new Map([[S, new Map([[commodity, 40]])]]),
      plantsEnabled: true,
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: info,
      turn: 5,
      now,
    });
    // 60-unit shortfall on a 100-unit book: 45 to the 75-cap buyer, 15 to the
    // 25-cap one. The 75-cap leg's raw damages (45 x 0.5 = 22.5 units of value)
    // exceed the C6 ceiling of 0.25 x its own notional (75 x 0.25 = 18.75), so
    // it settles AT the cap; the 25-cap leg (15 x 0.5 = 7.5 vs 6.25) is capped
    // too. Both stay pro-rata in the sense that matters: each contract's damages
    // are bounded by its own contracted size.
    expect(r.deltaByCorp.get(B)).toBeCloseTo(75 * base * CONTRACT_DAMAGES_CAP_FRACTION);
    expect(r.deltaByCorp.get(B2.toString())).toBeCloseTo(25 * base * CONTRACT_DAMAGES_CAP_FRACTION);
  });

  it("penalizes the AGGREGATE shortfall when each contract alone is covered (H1)", () => {
    // The round-4 audit's exact counterexample. Production P = 100. Two contracts
    // of 80 each: EITHER one is individually covered by P, but together they
    // promise 160 against 100 made. A per-contract test (`volumeCap - produced`)
    // finds max(0, 80 - 100) = 0 twice and the seller walks. The settlement must
    // measure the seller's WHOLE book on that commodity: 160 promised, 100 made,
    // 60 short, split pro-rata (30 / 30 on equal caps).
    const B2 = new ObjectId();
    const info = (id: string): SettleCorpInfo | undefined =>
      id === S
        ? { _id: supId, name: "Sup", ccy: "USD" as CurrencyCode, fxRate: 1 }
        : id === B
          ? { _id: buyId, name: "Buy", ccy: "USD" as CurrencyCode, fxRate: 1 }
          : id === B2.toString()
            ? { _id: B2, name: "Buy2", ccy: "USD" as CurrencyCode, fxRate: 1 }
            : undefined;
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 80, pricePremium: 0 },
        {
          supplierCorpId: S,
          buyerCorpId: B2.toString(),
          commodity,
          volumeCap: 80,
          pricePremium: 0,
        },
      ],
      contractSettlementByCorp: new Map([[S, new Map([[commodity, 100]])]]),
      producedByCorpCommodity: new Map([[S, new Map([[commodity, 100]])]]),
      plantsEnabled: true,
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: info,
      turn: 5,
      now,
    });
    const perBuyer = 30 * base * CONTRACT_SHORTFALL_PENALTY;
    expect(r.deltaByCorp.get(B)).toBeCloseTo(perBuyer);
    expect(r.deltaByCorp.get(B2.toString())).toBeCloseTo(perBuyer);
    // Equal and opposite: the seller pays exactly the sum of both buyers' credits.
    expect(r.deltaByCorp.get(S)).toBeCloseTo(-2 * perBuyer);
  });

  it("assesses no damages at all when no production map is supplied (non-plants)", () => {
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 100, pricePremium: 0 },
      ],
      contractSettlementByCorp: new Map([[S, new Map([[commodity, 10]])]]),
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: makeInfo(),
      turn: 5,
      now,
    });
    expect(r.settledCount).toBe(0);
  });
  // Mothball exploit regression: clearing only records sellers with units > 0,
  // so a corp that shut its plants has NO entry in the production map. Reading
  // that as "unknown ⇒ no damages" made producing zero strictly cheaper than
  // producing one unit. A supplied map means a missing entry is zero produced.
  it("charges a mothballed seller the FULL shortfall penalty", () => {
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 100, pricePremium: 0 },
      ],
      // Nothing cleared and the supplier is absent from the production sink.
      contractSettlementByCorp: new Map(),
      producedByCorpCommodity: new Map(),
      plantsEnabled: true,
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: makeInfo(),
      turn: 5,
      now,
    });
    // Full 100-unit shortfall: raw damages are 100 x 0.5, above the C6 ceiling
    // of 0.25 x notional, so a total non-delivery settles at the cap.
    const penalty = 100 * base * CONTRACT_DAMAGES_CAP_FRACTION;
    expect(r.deltaByCorp.get(S)).toBeCloseTo(-penalty);
    expect(r.deltaByCorp.get(B)).toBeCloseTo(penalty);
  });

  // ...and mothballing must never beat producing a single unit.
  it("never makes mothballing cheaper than producing one unit", () => {
    const call = (produced: Map<CommodityType, number> | undefined) =>
      computeSupplyAgreementSettlements({
        agreements: [
          { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 100, pricePremium: 0 },
        ],
        contractSettlementByCorp: new Map(),
        producedByCorpCommodity: new Map(produced ? [[S, produced]] : []),
        plantsEnabled: true,
        eraUnitScale: 1,
        priceRatioByCommodity: ratio,
        corpInfo: makeInfo(),
        turn: 5,
        now,
      });
    const mothballed = call(undefined).deltaByCorp.get(S)!;
    const oneUnit = call(new Map([[commodity, 1]])).deltaByCorp.get(S)!;
    expect(mothballed).toBeLessThanOrEqual(oneUnit);
  });

  // ─── Ticket #1147: damages clamp to what the supplier could actually make ──
  //
  // `volumeCap` is validated at signing against NAMEPLATE capacity, but the
  // sink measures ACTUAL production. Everything between the two (input
  // throughput, capital utilization, the demand throttle, strike) opened a gap
  // the supplier was billed 50% of every turn and could never close. These pin
  // the clamp AND the anti-mothball property it must not break.
  const withAchievable = (opts: { produced?: number; achievable?: number; volumeCap?: number }) =>
    computeSupplyAgreementSettlements({
      agreements: [
        {
          supplierCorpId: S,
          buyerCorpId: B,
          commodity,
          volumeCap: opts.volumeCap ?? 100,
          pricePremium: 0,
        },
      ],
      contractSettlementByCorp: new Map(),
      producedByCorpCommodity: new Map(
        opts.produced !== undefined ? [[S, new Map([[commodity, opts.produced]])]] : []
      ),
      achievableByCorpCommodity:
        opts.achievable !== undefined
          ? new Map([[S, new Map([[commodity, opts.achievable]])]])
          : undefined,
      plantsEnabled: true,
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: makeInfo(),
      turn: 5,
      now,
    });

  it("charges nothing when the supplier produced everything it physically could", () => {
    // Contracted 100 against nameplate, but inputs/utilization capped the plant
    // at 30 this turn and it made all 30. No breach: the gap was not its doing.
    const r = withAchievable({ produced: 30, achievable: 30 });
    expect(r.deltaByCorp.get(S) ?? 0).toBeCloseTo(0);
    expect(r.deltaByCorp.get(B) ?? 0).toBeCloseTo(0);
  });

  it("charges only the gap below the achievable ceiling, not below the contract", () => {
    // Could have made 60, made 40. Liable for 20, not for the 60 vs the cap.
    const r = withAchievable({ produced: 40, achievable: 60 });
    const penalty = 20 * base * CONTRACT_SHORTFALL_PENALTY;
    expect(r.deltaByCorp.get(S)).toBeCloseTo(-penalty);
    expect(r.deltaByCorp.get(B)).toBeCloseTo(penalty);
    expect(r.deltaByCorp.get(S)! + r.deltaByCorp.get(B)!).toBeCloseTo(0);
  });

  it("computes one aggregate gap before splitting damages across agreements", () => {
    const buyer2Id = new ObjectId();
    const buyer2 = buyer2Id.toString();
    const info = (id: string): SettleCorpInfo | undefined =>
      id === S
        ? { _id: supId, name: "Sup", ccy: "USD" as CurrencyCode, fxRate: 1 }
        : id === B
          ? { _id: buyId, name: "Buy 1", ccy: "USD" as CurrencyCode, fxRate: 1 }
          : id === buyer2
            ? { _id: buyer2Id, name: "Buy 2", ccy: "USD" as CurrencyCode, fxRate: 1 }
            : undefined;
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 100, pricePremium: 0 },
        { supplierCorpId: S, buyerCorpId: buyer2, commodity, volumeCap: 100, pricePremium: 0 },
      ],
      contractSettlementByCorp: new Map(),
      buyerDemandByCorpCommodity: new Map([
        [B, new Map([[commodity, 100]])],
        [buyer2, new Map([[commodity, 100]])],
      ]),
      producedByCorpCommodity: new Map([[S, new Map([[commodity, 80]])]]),
      achievableByCorpCommodity: new Map([[S, new Map([[commodity, 100]])]]),
      plantsEnabled: true,
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: info,
      turn: 5,
      now,
    });

    const expected = 20 * base * CONTRACT_SHORTFALL_PENALTY;
    expect(Math.abs((r.deltaByCorp.get(S) ?? 0) + expected)).toBeLessThanOrEqual(1);
    // Each buyer leg rounds on its own, so legs may differ from the exact figure by 1.
    expect(
      Math.abs((r.deltaByCorp.get(B) ?? 0) + (r.deltaByCorp.get(buyer2) ?? 0) - expected)
    ).toBeLessThanOrEqual(1);
  });

  it("treats an explicit zero ceiling as known rather than unclamped", () => {
    const r = withAchievable({ produced: 0, achievable: 0 });
    expect(r.deltaByCorp.get(S) ?? 0).toBeCloseTo(0);
    expect(r.deltaByCorp.get(B) ?? 0).toBeCloseTo(0);
  });

  it("never lets the ceiling raise damages above the contracted volume", () => {
    // A ceiling above the cap is not a licence to bill beyond what was signed.
    const clamped = withAchievable({ produced: 40, achievable: 500 }).deltaByCorp.get(S)!;
    const unclamped = withAchievable({ produced: 40 }).deltaByCorp.get(S)!;
    expect(clamped).toBe(unclamped);
  });

  // THE EXPLOIT GUARD. Mothballing is the operator's own lever, so it is
  // excluded from the ceiling upstream in sectorTurn: a cold plant reports its
  // FULL capacity as achievable and still owes the whole contracted volume.
  it("still charges a mothballed seller in full when its ceiling stays at capacity", () => {
    const r = withAchievable({ achievable: 100 });
    const penalty = 100 * base * CONTRACT_DAMAGES_CAP_FRACTION;
    expect(r.deltaByCorp.get(S)).toBeCloseTo(-penalty);
  });

  it("keeps mothballing no cheaper than producing one unit, with the clamp on", () => {
    const mothballed = withAchievable({ achievable: 100 }).deltaByCorp.get(S)!;
    const oneUnit = withAchievable({ produced: 1, achievable: 100 }).deltaByCorp.get(S)!;
    expect(mothballed).toBeLessThanOrEqual(oneUnit);
  });

  // First turn after deploy: no sector has persisted the field yet. A missing
  // entry must mean "no ceiling known", never "ceiling of zero", or every
  // contract in the world is silently forgiven for a turn.
  it("leaves damages unclamped when no ceiling is known for the supplier", () => {
    const r = withAchievable({ produced: 60 });
    const penalty = 40 * base * CONTRACT_SHORTFALL_PENALTY;
    expect(r.deltaByCorp.get(S)).toBeCloseTo(-penalty);
  });

  // The production sink is only meaningful under plants: outside it, clearing's
  // `s.units` is the post-normalization revenue nameplate, not real output.
  it("refuses a production map without the plants gate", () => {
    expect(() =>
      computeSupplyAgreementSettlements({
        agreements: [
          { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 100, pricePremium: 0 },
        ],
        contractSettlementByCorp: new Map([[S, new Map([[commodity, 10]])]]),
        producedByCorpCommodity: new Map([[S, new Map([[commodity, 10]])]]),
        eraUnitScale: 1,
        priceRatioByCommodity: ratio,
        corpInfo: makeInfo(),
        turn: 5,
        now,
      })
    ).toThrow(/plantsEnabled/);
  });
});

describe("C6 - damages are bounded and solvency-floored", () => {
  const solventInfo = (
    supplierAnchor: number,
    buyerAnchor = 1e15
  ): ((id: string) => SettleCorpInfo | undefined) => {
    return (id) =>
      id === S
        ? {
            _id: supId,
            name: "Sup",
            ccy: "USD" as CurrencyCode,
            fxRate: 1,
            liquidCapitalAnchor: supplierAnchor,
          }
        : id === B
          ? {
              _id: buyId,
              name: "Buy",
              ccy: "USD" as CurrencyCode,
              fxRate: 1,
              liquidCapitalAnchor: buyerAnchor,
            }
          : undefined;
  };

  /**
   * THE COLLUSION SCENARIO. Two players sign one contract for an absurd volume
   * - the pair that signs it also sets `volumeCap`, so nothing outside the deal
   * bounds it - and the supplier simply never produces. Uncapped, the supplier
   * wires `shortfall x price x 0.5` to the buyer every turn, for ever, with no
   * counterparty and no ceiling: an unlimited cash pump between two accounts.
   */
  it("bounds a colluding pair's per-turn wire to a fraction of the notional", () => {
    const absurdCap = 1_000_000_000;
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: absurdCap, pricePremium: 0 },
      ],
      contractSettlementByCorp: new Map(),
      producedByCorpCommodity: new Map(), // produced nothing
      plantsEnabled: true,
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: solventInfo(1e15),
      turn: 5,
      now,
    });
    const wired = r.deltaByCorp.get(B) ?? 0;
    const uncapped = absurdCap * base * CONTRACT_SHORTFALL_PENALTY;
    const ceiling = absurdCap * base * CONTRACT_DAMAGES_CAP_FRACTION;
    expect(wired).toBeLessThanOrEqual(ceiling);
    expect(wired).toBeLessThan(uncapped);
    // Still equal-and-opposite: the cap is a bound, not a leak.
    expect(r.deltaByCorp.get(S)).toBeCloseTo(-wired);
  });

  it("never wires more than the payer actually has", () => {
    const broke = 5_000;
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 1_000_000, pricePremium: 0 },
      ],
      contractSettlementByCorp: new Map(),
      producedByCorpCommodity: new Map(),
      plantsEnabled: true,
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: solventInfo(broke),
      turn: 5,
      now,
    });
    expect(r.deltaByCorp.get(S)).toBeCloseTo(-broke);
    expect(r.deltaByCorp.get(B)).toBeCloseTo(broke);
  });

  describe("NPP buyer premium reserve", () => {
    const run = (buyerAnchor: number, reserve: number | undefined) =>
      computeSupplyAgreementSettlements({
        agreements: [
          { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 100, pricePremium: 0.1 },
        ],
        contractSettlementByCorp: new Map([[S, new Map([[commodity, 100]])]]),
        eraUnitScale: 1,
        priceRatioByCommodity: ratio,
        corpInfo: (id) =>
          id === S
            ? { _id: supId, name: "Sup", ccy: "USD" as CurrencyCode, fxRate: 1 }
            : id === B
              ? {
                  _id: buyId,
                  name: "Buy",
                  ccy: "USD" as CurrencyCode,
                  fxRate: 1,
                  liquidCapitalAnchor: buyerAnchor,
                  ...(reserve === undefined ? {} : { premiumReserveAnchor: reserve }),
                }
              : undefined,
        turn: 5,
        now,
      });
    const premium = 100 * base * 0.1;

    it("pays nothing while the buyer sits under its reserve", () => {
      const r = run(premium * 10, premium * 10);
      expect(r.deltaByCorp.get(B) ?? 0).toBeCloseTo(0);
      expect(r.deltaByCorp.get(S) ?? 0).toBeCloseTo(0);
    });

    it("pays only half of the cash above the reserve and conserves money", () => {
      const reserve = 1_000_000;
      const excess = premium; // half of this is below the premium owed
      const r = run(reserve + excess, reserve);
      const paid = -(r.deltaByCorp.get(B) ?? 0);
      expect(paid).toBeCloseTo(excess * 0.5);
      expect(r.deltaByCorp.get(S)).toBeCloseTo(paid);
    });

    it("pays the full premium once the buyer holds ample cash above the reserve", () => {
      const r = run(1e12, 1_000_000);
      expect(-(r.deltaByCorp.get(B) ?? 0)).toBeCloseTo(premium);
    });

    it("leaves a buyer without a reserve (player) paying from all its cash", () => {
      const r = run(premium * 2, undefined);
      expect(-(r.deltaByCorp.get(B) ?? 0)).toBeCloseTo(premium);
    });
  });

  it("shares one payer's balance across its contracts instead of paying it twice", () => {
    const broke = 5_000;
    const B2 = new ObjectId();
    const info = (id: string): SettleCorpInfo | undefined =>
      id === S
        ? {
            _id: supId,
            name: "Sup",
            ccy: "USD" as CurrencyCode,
            fxRate: 1,
            liquidCapitalAnchor: broke,
          }
        : id === B
          ? { _id: buyId, name: "Buy", ccy: "USD" as CurrencyCode, fxRate: 1 }
          : id === B2.toString()
            ? { _id: B2, name: "Buy2", ccy: "USD" as CurrencyCode, fxRate: 1 }
            : undefined;
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 1_000_000, pricePremium: 0 },
        {
          supplierCorpId: S,
          buyerCorpId: B2.toString(),
          commodity,
          volumeCap: 1_000_000,
          pricePremium: 0,
        },
      ],
      contractSettlementByCorp: new Map(),
      producedByCorpCommodity: new Map(),
      plantsEnabled: true,
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: info,
      turn: 5,
      now,
    });
    expect(r.deltaByCorp.get(S)).toBeCloseTo(-broke);
    const paidOut = (r.deltaByCorp.get(B) ?? 0) + (r.deltaByCorp.get(B2.toString()) ?? 0);
    expect(paidOut).toBe(broke);
  });

  it("keeps the pre-C6 behaviour when no balance is supplied", () => {
    // Callers/tests that do not resolve balances must not have every settlement
    // silently floored to zero.
    const r = computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 100, pricePremium: 0 },
      ],
      contractSettlementByCorp: new Map(),
      producedByCorpCommodity: new Map(),
      plantsEnabled: true,
      eraUnitScale: 1,
      priceRatioByCommodity: ratio,
      corpInfo: makeInfo(),
      turn: 5,
      now,
    });
    expect(r.deltaByCorp.get(B)).toBeCloseTo(100 * base * CONTRACT_DAMAGES_CAP_FRACTION);
  });
});

describe("ticket #1147 - shortfall damage visibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createNotifications.mockResolvedValue(undefined);
  });

  function corpRow(userId?: string) {
    return {
      _id: supId,
      name: "Sup",
      // Solvent payer so damages actually wire and are reported as paid.
      liquidCapital: 1_000_000_000,
      ...(userId !== undefined ? { userId: new ObjectId(userId) } : {}),
    };
  }

  function lookupsWith(userId?: string): CorporationLookups {
    return {
      eraUnitScale: 1,
      corpById: new Map([
        [S, corpRow(userId)],
        [B, { _id: buyId, name: "Buy", liquidCapital: 1_000_000_000 }],
      ]),
      exchangeRatesByCurrency: new Map([["USD", 1]]),
    } as unknown as CorporationLookups;
  }

  async function settle(
    lookups: CorporationLookups,
    opts: { turn?: number; lastDamagesNoticeTurn?: number } = {}
  ) {
    const db = createMockDb();
    db.collection("corporations");
    db.collectionMocks.corporations.bulkWrite.mockImplementation(async (ops: unknown[]) => ({
      matchedCount: ops.length,
    }));
    db.collection("supplyAgreements");
    db.collectionMocks.corporations.find.mockReturnValue(
      createAsyncIterableCursor([...lookups.corpById.values()])
    );
    return settleSupplyAgreements({
      db: db as unknown as Db,
      lookups,
      agreements: [
        {
          agreementId: new ObjectId().toString(),
          supplierCorpId: S,
          buyerCorpId: B,
          commodity,
          volumeCap: 100,
          pricePremium: 0,
          ...(opts.lastDamagesNoticeTurn !== undefined
            ? { lastDamagesNoticeTurn: opts.lastDamagesNoticeTurn }
            : {}),
        },
      ],
      contractSettlementByCorp: new Map(),
      producedByCorpCommodity: new Map([[S, new Map([[commodity, 60]])]]),
      plantsEnabled: true,
      priceRatioByCommodity: ratio,
      turn: opts.turn ?? 5,
      now,
      thresholds: {} as never,
    });
  }

  it("reports assessed damages so the paying CEO's owner can be notified", async () => {
    const r = await settle(lookupsWith(new ObjectId().toString()));
    expect(r.damages).toHaveLength(1);
    expect(r.damages[0]).toMatchObject({
      supplierCorpId: S,
      buyerCorpId: B,
      commodity,
      contractedUnits: 100,
      shortfallUnits: 40,
    });
    expect(r.damages[0]!.penaltyAnchor).toBeGreaterThan(0);
    expect(r.damages[0]!.unpaidAnchor).toBe(0);
  });

  it("notifies the player-owned supplier about recurring damages", async () => {
    await settle(lookupsWith(new ObjectId().toString()));
    expect(createNotifications).toHaveBeenCalledTimes(1);
    const [notes] = createNotifications.mock.calls[0] as unknown as [
      Array<{ userId: ObjectId; type: string; message: string }>,
    ];
    expect(notes).toHaveLength(1);
    expect(notes[0]!.type).toBe("corp_supply_agreement_damages");
    expect(notes[0]!.message).toContain("shortfall damages");
  });

  it("does not notify for NPP/state corps without a real user", async () => {
    await settle(lookupsWith("000000000000000000000000"));
    expect(createNotifications).not.toHaveBeenCalled();
  });

  it("stays quiet inside the cooldown, so an oversized contract is not a daily notice", async () => {
    // Damages are a LEVEL condition: an oversized cap charges every turn until
    // the owner resizes it. Notifying on every charge would file the same line
    // daily, per agreement, forever.
    await settle(lookupsWith(new ObjectId().toString()), { turn: 8, lastDamagesNoticeTurn: 5 });
    expect(createNotifications).not.toHaveBeenCalled();
    // Damages themselves are still reported to the caller - only the inbox
    // notice is on a cooldown.
    const r = await settle(lookupsWith(new ObjectId().toString()), {
      turn: 8,
      lastDamagesNoticeTurn: 5,
    });
    expect(r.damages).toHaveLength(1);
  });

  it("notifies again once the cooldown has elapsed", async () => {
    await settle(lookupsWith(new ObjectId().toString()), { turn: 30, lastDamagesNoticeTurn: 5 });
    expect(createNotifications).toHaveBeenCalledTimes(1);
  });
});

describe("computeSupplyAgreementSettlements - state-scoped agreements", () => {
  const TX = "TX";
  const stateKey = "freight@TX";

  it("books a located plant's local service demand under state keys as well as bare totals", () => {
    const demand = computeSupplyAgreementBuyerDemand({
      sectors: [
        {
          corporationId: B,
          sectorType: "extraction",
          revenueAnchor: 30_000,
          strategyId: "standard",
          productionPolicyLevel: 0,
          producedUnits: 100,
          capacityUnits: 100,
          mothballed: false,
          isNatcorp: false,
          stateId: TX,
        },
        {
          corporationId: B,
          sectorType: "extraction",
          revenueAnchor: 30_000,
          strategyId: "standard",
          productionPolicyLevel: 0,
          producedUnits: 100,
          capacityUnits: 100,
          mothballed: false,
          isNatcorp: false,
          stateId: "NY",
        },
      ],
      currentTurn: 5,
      unitScale: 1,
      plantsEnabled: true,
    });
    const byKey = demand.get(B)!;
    expect(byKey.get("freight")).toBeGreaterThan(0);
    expect(byKey.get(stateKey)).toBeCloseTo(byKey.get("freight")! / 2, 6);
    expect(byKey.get("freight@NY")).toBeCloseTo(byKey.get("freight")! / 2, 6);
    expect(byKey.get("construction_services")).toBeGreaterThan(0);
    for (const stateId of [TX, "NY"]) {
      expect(byKey.get(`construction_services@${stateId}`)).toBeCloseTo(
        byKey.get("construction_services")! / 2,
        6
      );
    }
    // Physical inputs remain reachable; only this recipe's local services get state keys.
    expect([...byKey.keys()].filter((key) => key.includes("@")).sort()).toEqual(
      ["construction_services@NY", "construction_services@TX", "freight@NY", "freight@TX"].sort()
    );
  });

  it("reserves a state contract under its state key, capped by the buyer's demand in that state", () => {
    const reservations = computeDemandCappedContractReservations({
      agreements: [
        {
          supplierCorpId: S,
          buyerCorpId: B,
          commodity: "freight",
          stateId: TX,
          volumeCap: 100,
          pricePremium: 0,
        },
      ],
      buyerDemandByCorpCommodity: new Map([
        [
          B,
          new Map([
            ["freight", 1_000],
            [stateKey, 40],
          ]),
        ],
      ]),
    });
    expect(reservations.get(S)?.get(stateKey)).toBe(40);
    expect(reservations.get(S)?.has("freight")).toBe(false);
  });

  it("settles a state contract only off units cleared in that state", () => {
    const freightRatio: ReadonlyMap<CommodityType, number> = new Map([["freight", 1]]);
    const agreement = {
      agreementId: new ObjectId().toString(),
      supplierCorpId: S,
      buyerCorpId: B,
      commodity: "freight" as CommodityType,
      stateId: TX,
      volumeCap: 100,
      pricePremium: 0.2,
    };
    const offState = computeSupplyAgreementSettlements({
      agreements: [agreement],
      // Cleared under the bare key (some other book), nothing in Texas.
      contractSettlementByCorp: new Map([[S, new Map([["freight", 100]])]]),
      eraUnitScale: 1,
      priceRatioByCommodity: freightRatio,
      corpInfo: makeInfo(),
      turn: 5,
      now,
    });
    expect(offState.settledCount).toBe(0);

    const inState = computeSupplyAgreementSettlements({
      agreements: [agreement],
      contractSettlementByCorp: new Map([[S, new Map([[stateKey, 100]])]]),
      buyerDemandByCorpCommodity: new Map([[B, new Map([[stateKey, 100]])]]),
      eraUnitScale: 1,
      priceRatioByCommodity: freightRatio,
      corpInfo: makeInfo(),
      turn: 5,
      now,
    });
    const expected = 100 * (COMMODITY_BASE_PRICES.freight / TURNS_PER_DAY) * 0.2;
    expect(inState.settledCount).toBe(1);
    expect(inState.deltaByCorp.get(S)).toBeCloseTo(expected);
    expect(inState.deliveries[0]?.deliveredUnits).toBeCloseTo(100, 6);
  });

  it("charges shortfall damages against the state's own production, not the corporation's", () => {
    const freightRatio: ReadonlyMap<CommodityType, number> = new Map([["freight", 1]]);
    const r = computeSupplyAgreementSettlements({
      agreements: [
        {
          supplierCorpId: S,
          buyerCorpId: B,
          commodity: "freight",
          stateId: TX,
          volumeCap: 100,
          pricePremium: 0,
        },
      ],
      contractSettlementByCorp: new Map([[S, new Map([[stateKey, 40]])]]),
      // Corporation made plenty overall, but only 40 in Texas.
      producedByCorpCommodity: new Map([
        [
          S,
          new Map([
            ["freight", 1_000],
            [stateKey, 40],
          ]),
        ],
      ]),
      plantsEnabled: true,
      eraUnitScale: 1,
      priceRatioByCommodity: freightRatio,
      corpInfo: makeInfo(),
      turn: 5,
      now,
    });
    expect(r.damages).toHaveLength(1);
    expect(r.damages[0]?.shortfallUnits).toBeCloseTo(60, 6);
  });
});

describe("computeSupplyAgreementSettlements: premium sizing", () => {
  const info = (id: string): SettleCorpInfo | undefined =>
    id === S
      ? { _id: supId, name: "Sup", ccy: "USD" as CurrencyCode, fxRate: 1 }
      : id === B
        ? { _id: buyId, name: "Buy", ccy: "USD" as CurrencyCode, fxRate: 1 }
        : undefined;
  const settle = (priceRatio: number, consumedDaily: number) =>
    computeSupplyAgreementSettlements({
      agreements: [
        { supplierCorpId: S, buyerCorpId: B, commodity, volumeCap: 1000, pricePremium: 0.1 },
      ],
      contractSettlementByCorp: new Map([[S, new Map([[commodity, 1000]])]]),
      buyerDemandByCorpCommodity: new Map([[B, new Map([[commodity, consumedDaily]])]]),
      eraUnitScale: 1,
      priceRatioByCommodity: new Map([[commodity, priceRatio]]),
      corpInfo: info,
      turn: 5,
      now,
    });

  it("settles one turn of the daily-basis volume, not the whole day", () => {
    const r = settle(1, 200);
    // 200 units/day consumed => 200 / 24 units' worth this turn at a 10% premium.
    expect(r.deltaByCorp.get(S)).toBeCloseTo(200 * base * 0.1);
    expect(r.deltaByCorp.get(S)).toBeLessThan(COMMODITY_BASE_PRICES[commodity] * 200 * 0.1);
  });

  it("prices off the damped realization factor, not the raw price ratio", () => {
    const damped = settle(4, 200).deltaByCorp.get(S) ?? 0;
    const raw = settle(1, 200).deltaByCorp.get(S) ?? 0;
    // ratio 4 realizes at most PRICE_REALIZATION_MAX, never 4x.
    expect(damped / raw).toBeLessThanOrEqual(PRICE_REALIZATION_MAX + 1e-6);
    expect(damped).toBeGreaterThan(raw);
  });

  it("never lets a premium notional exceed the buyer's real turn spend on the input", () => {
    const r = settle(3, 200);
    const buyerSpendAtMarket =
      (200 * COMMODITY_BASE_PRICES[commodity] * priceRealizationFactor(3)) / TURNS_PER_DAY;
    expect(Math.abs(r.deltaByCorp.get(S) ?? 0)).toBeLessThanOrEqual(
      Math.ceil(buyerSpendAtMarket * 0.1)
    );
  });
});

describe("computeSupplyAgreementSettlements: funded deliveries", () => {
  const agreement = {
    agreementId: new ObjectId().toString(),
    supplierCorpId: S,
    buyerCorpId: B,
    commodity,
    volumeCap: 100,
    pricePremium: 0.2,
  };
  // The clearing pass believes all 100 contracted units were delivered.
  const legacy = {
    agreements: [agreement],
    contractSettlementByCorp: new Map([[S, new Map([[commodity, 100]])]]),
    eraUnitScale: 1,
    priceRatioByCommodity: ratio,
    corpInfo: makeInfo(),
    turn: 5,
    now,
  };
  const pairFlow = (perTurnUnits: number) =>
    new Map([[fundedPairFlowKey(S, B, commodity), perTurnUnits]]);

  it("prices the premium on the pair's real funded trade, not the clearing pass", () => {
    // 1 unit a turn is 24 on the daily basis the contract is written in.
    const r = computeSupplyAgreementSettlements({ ...legacy, fundedPairFlows: pairFlow(1) });
    const expected = 24 * base * 0.2;
    expect(r.deltaByCorp.get(S)).toBeCloseTo(expected);
    expect(r.deltaByCorp.get(B)).toBeCloseTo(-expected);
    expect(r.deliveries[0]).toMatchObject({ deliveredUnits: 24, deliveryBasis: "funded" });
    expect(r.txEntries[0]!.meta).toMatchObject({ unitsSettled: 24 });
  });

  it("caps the credited delivery at the contracted volume", () => {
    const r = computeSupplyAgreementSettlements({ ...legacy, fundedPairFlows: pairFlow(50) });
    expect(r.deliveries[0]!.deliveredUnits).toBe(100);
    expect(r.deltaByCorp.get(S)).toBeCloseTo(100 * base * 0.2);
  });

  it("settles no premium or discount when the pair never traded directly", () => {
    for (const pricePremium of [0.2, -0.2]) {
      const r = computeSupplyAgreementSettlements({
        ...legacy,
        agreements: [{ ...agreement, pricePremium }],
        fundedPairFlows: new Map([[fundedPairFlowKey(S, "someone-else", commodity), 40]]),
      });
      expect(r.settledCount).toBe(0);
      expect(r.deltaByCorp.size).toBeCloseTo(0);
      expect(r.txEntries).toHaveLength(0);
      expect(r.settledPremiums).toHaveLength(0);
      expect(r.deliveries[0]).toMatchObject({ deliveredUnits: 0, deliveryBasis: "funded" });
    }
  });

  it("leaves the shortfall penalty on production, exactly as before", () => {
    const damagesOnly = {
      ...legacy,
      agreements: [{ ...agreement, pricePremium: 0 }],
      producedByCorpCommodity: new Map([[S, new Map([[commodity, 60]])]]),
      plantsEnabled: true,
    };
    const before = computeSupplyAgreementSettlements(damagesOnly);
    const after = computeSupplyAgreementSettlements({
      ...damagesOnly,
      fundedPairFlows: pairFlow(0),
    });
    const penalty = 40 * base * CONTRACT_SHORTFALL_PENALTY;
    expect(before.deltaByCorp.get(S)).toBeCloseTo(-penalty);
    expect(after.deltaByCorp.get(S)).toBeCloseTo(-penalty);
    expect(after.deltaByCorp.get(B)).toBeCloseTo(penalty);
    expect(after.damages).toEqual(before.damages);
    expect(after.deliveries[0]!.shortfallUnits).toBe(before.deliveries[0]!.shortfallUnits);
    expect(after.deliveries[0]!.penaltyAnchor).toBe(before.deliveries[0]!.penaltyAnchor);
  });

  it("still limits the payer to the cash it has", () => {
    const poorBuyer = (id: string): SettleCorpInfo | undefined =>
      id === S
        ? { _id: supId, name: "Sup", ccy: "USD" as CurrencyCode, fxRate: 1 }
        : id === B
          ? {
              _id: buyId,
              name: "Buy",
              ccy: "USD" as CurrencyCode,
              fxRate: 1,
              liquidCapitalAnchor: 3,
            }
          : undefined;
    const r = computeSupplyAgreementSettlements({
      ...legacy,
      corpInfo: poorBuyer,
      fundedPairFlows: pairFlow(1),
    });
    expect(r.deltaByCorp.get(S)).toBeCloseTo(3);
    expect(r.deltaByCorp.get(B)).toBeCloseTo(-3);
    expect(r.deliveries[0]!.unpaidSettlementAnchor).toBeCloseTo(24 * base * 0.2 - 3);
  });

  it("is unchanged without funded flows (legacy and single-player worlds)", () => {
    const withoutKey = computeSupplyAgreementSettlements(legacy);
    const withUndefined = computeSupplyAgreementSettlements({
      ...legacy,
      fundedPairFlows: undefined,
    });
    expect(withUndefined).toEqual(withoutKey);
    expect(withoutKey.deliveries[0]).not.toHaveProperty("deliveryBasis");
    expect(withoutKey.deliveries[0]!.deliveredUnits).toBe(100);
    expect(withoutKey.deltaByCorp.get(S)).toBeCloseTo(100 * base * 0.2);
  });
});
