import { getNationalDocId } from "@/lib/constants/nationalScope";
import { taxSliderRateLabel } from "@/lib/politicalLegislation/taxSlider";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ObjectId } from "mongodb";
import { onBillEnacted } from "./billEnactment";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { getCatalog } from "@/lib/politicalLegislation/catalog";
import { projectLawToLegislationType } from "@/lib/politicalLegislation/project";
import type { Db } from "mongodb";

vi.mock("@/lib/db/runRequiredTransaction", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db/runRequiredTransaction")>()),
  runRequiredTransaction: vi.fn(async (body) => body({})),
}));

vi.mock("@/lib/mongodb", () => ({
  getDb: vi.fn(),
}));

vi.mock("@/lib/budget/enactedLaws", () => ({
  recordEnactedLaw: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/discordWebhooks", () => ({
  sendCountryGameEvent: vi.fn().mockResolvedValue(undefined),
  DISCORD_COLORS: { billEnacted: 0x00ff00 },
}));

vi.mock("@/lib/discord/eventCard", () => ({
  generateDiscordEventCard: vi.fn().mockResolvedValue("https://cdn.test/event.png"),
}));

vi.mock("@/lib/policyShiftImpacts", () => ({
  calculateShiftImpacts: vi.fn().mockReturnValue({}),
}));

vi.mock("@/lib/budget/revenue", () => ({
  calculateFederalRevenue: vi.fn().mockResolvedValue({ total: 1000 }),
  calculateStateRevenue: vi.fn().mockResolvedValue({
    incomeTax: 0,
    salesTax: 0,
    domesticCorporateTax: 300,
    foreignCorporateTax: 200,
    propertyTax: 0,
    federalGrants: 0,
    other: 0,
    total: 500,
  }),
  normalizeFederalTaxRates: vi.fn((taxRates) => taxRates ?? null),
  normalizeStateTaxRates: vi.fn((taxRates) => taxRates ?? null),
}));

vi.mock("@/lib/budget/costs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/budget/costs")>()),
  getSelectedPolicyOption: vi.fn().mockReturnValue(undefined),
}));

import { getDb } from "@/lib/mongodb";
import { recordEnactedLaw } from "@/lib/budget/enactedLaws";
import { calculateShiftImpacts } from "@/lib/policyShiftImpacts";
import { sendCountryGameEvent } from "@/lib/discordWebhooks";
import { generateDiscordEventCard } from "@/lib/discord/eventCard";

describe("onBillEnacted", () => {
  let db: MockDb;
  const _NOW = new Date("2025-06-15T12:00:00Z");

  beforeEach(async () => {
    vi.clearAllMocks();
    db = Object.assign(createMockDb(), { client: {} });
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);
  });

  const createBill = (
    overrides?: Partial<{
      _id: ObjectId;
      title: string;
      legislationTypeId: string;
      effectDirection: number;
      stateId?: string;
      countryId?: string;
      provisions?: Array<{
        legislationTypeId: string;
        policyOptionId?: string;
        effectDirection: number;
        economic?: number;
        social?: number;
      }>;
      votes?: Record<string, "for" | "against" | "abstain">;
    }>
  ) => ({
    _id: new ObjectId(),
    title: "Test Bill",
    legislationTypeId: "tax-cut-act",
    effectDirection: 1,
    ...overrides,
  });

  it.each([true, false])(
    "refunds the requesting chair or legacy sponsor (explicit payer=%s)",
    async (explicitPayer) => {
      const chairId = new ObjectId(),
        legacySponsorId = new ObjectId();
      const expectedId = explicitPayer ? chairId : legacySponsorId;
      db.collection("characters").findOne.mockResolvedValue({
        actions: 1,
        nationalInfluence: 2,
        stats: { energy: 100 },
      });
      const bill = {
        ...createBill({ stateId: "SCO", countryId: "UK" }),
        provisions: [{ type: "end_subsidy" as const, scopeType: "economy_wide" as const }],
        legislationTypeId: undefined,
        sponsorId: legacySponsorId,
        ...(explicitPayer ? { proposalPayerId: chairId } : {}),
        proposalActionCost: 10,
        proposalNpiCost: 5,
      };
      await onBillEnacted(db as unknown as Db, bill as Parameters<typeof onBillEnacted>[1], 100);
      expect(db.collection("characters").updateOne).toHaveBeenCalledWith(
        { _id: expectedId },
        expect.objectContaining({
          $inc: { nationalInfluence: 5 },
          $set: expect.objectContaining({ actions: 11 }),
        })
      );
    }
  );

  it("refunds influence without modifying actions if no actions were paid", async () => {
    const chairId = new ObjectId();
    db.collection("characters").findOne.mockResolvedValue({
      actions: 200,
      nationalInfluence: 2,
      stats: { energy: 1 },
    });
    const bill = {
      ...createBill({ stateId: "SCO", countryId: "UK" }),
      legislationTypeId: undefined,
      provisions: [{ type: "end_subsidy" as const, scopeType: "economy_wide" as const }],
      proposalPayerId: chairId,
      proposalActionCost: 0,
      proposalNpiCost: 5,
    };
    await onBillEnacted(db as unknown as Db, bill as Parameters<typeof onBillEnacted>[1], 100);
    expect(db.collection("characters").updateOne).toHaveBeenCalledWith(
      { _id: chairId },
      { $set: { updatedAt: expect.any(Date) }, $inc: { nationalInfluence: 5 } }
    );
  });

  it.each([false, true])(
    "refunds governor-queued bills (explicit payer=%s)",
    async (explicitPayer) => {
      const governorId = new ObjectId();
      const explicitId = new ObjectId();
      db.collection("characters").findOne.mockResolvedValue({
        actions: 30,
        nationalInfluence: 45,
        stats: { energy: 1 },
      });
      const bill = {
        ...createBill({ stateId: "SCO", countryId: "UK" }),
        countryId: "UK" as const,
        legislationTypeId: undefined,
        provisions: [{ type: "end_subsidy" as const, scopeType: "economy_wide" as const }],
        sponsorId: null,
        proposedByGovernor: { characterId: governorId, name: "Governor" },
        ...(explicitPayer ? { proposalPayerId: explicitId } : {}),
        proposalActionCost: 10,
        proposalNpiCost: 5,
      };
      await onBillEnacted(db as unknown as Db, bill, 100);
      expect(db.collection("characters").updateOne).toHaveBeenCalledWith(
        { _id: explicitPayer ? explicitId : governorId },
        expect.objectContaining({
          $inc: { nationalInfluence: 5 },
          $set: expect.objectContaining({ actions: 40 }),
        })
      );
    }
  );

  const createLegislationType = (
    id: string,
    policyDomain: string = "economy",
    policyOptions?: Array<{
      id: string;
      effectDirection: number;
      economic?: number;
      social?: number;
      rate?: number;
    }>
  ) => ({
    _id: id,
    policyDomain,
    policyOptions: policyOptions ?? [
      { id: "strong-left", effectDirection: -2, economic: -2 },
      { id: "left", effectDirection: -1, economic: -1 },
      { id: "center", effectDirection: 0, economic: 0 },
      { id: "right", effectDirection: 1, economic: 1 },
      { id: "strong-right", effectDirection: 2, economic: 2 },
    ],
  });

  function setupCollection<T>(name: string, data: T[]) {
    db.collection(name);
    db.collectionMocks[name]!.find = vi.fn().mockReturnValue({
      toArray: vi.fn().mockResolvedValue(data),
    });
    // Also set up findOne for collections that need it (e.g., gameState)
    if (name === "gameState") {
      db.collectionMocks[name]!.findOne = vi.fn().mockResolvedValue(data[0] ?? null);
    }
  }

  it("returns early when bill has no provisions", async () => {
    const bill = createBill({ provisions: [], legislationTypeId: undefined as unknown as string });

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    expect(recordEnactedLaw).not.toHaveBeenCalled();
  });

  it("still applies an international withdrawal bill even when it has no policy provisions", async () => {
    const agreementId = new ObjectId();
    db.collection("organizationLegislation");
    db.collection("countryHistory");
    db.collectionMocks["organizationLegislation"]!.findOne = vi.fn().mockResolvedValue({
      _id: agreementId,
      organizationId: "EU",
      title: "Single Market Accord",
      parties: ["UK", "DE", "JP"],
      status: "active",
    });

    await onBillEnacted(
      db as unknown as Db,
      {
        _id: new ObjectId(),
        title: "Resolution to Withdraw the UK from the Single Market Accord",
        countryId: "UK",
        provisions: [],
        internationalAction: {
          type: "leave_free_trade_agreement",
          targetCountryId: "UK",
          organizationId: "EU",
          organizationName: "European Union",
          organizationLegislationId: agreementId,
          organizationLegislationTitle: "Single Market Accord",
        },
      } as any,
      144
    );

    expect(db.collectionMocks["organizationLegislation"]!.updateOne).toHaveBeenCalledWith(
      { _id: agreementId },
      {
        $set: {
          parties: ["DE", "JP"],
        },
      }
    );
    expect(recordEnactedLaw).not.toHaveBeenCalled();
  });

  it("processes legacy-style bill with single legislationTypeId and effectDirection", async () => {
    const bill = createBill({ legislationTypeId: "healthcare-reform", effectDirection: 1 });
    const legType = createLegislationType("healthcare-reform", "healthcare");

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    expect(recordEnactedLaw).toHaveBeenCalled();
  });

  it("processes modern-style bill with provisions array", async () => {
    const bill = createBill({
      provisions: [
        { legislationTypeId: "tax-cut", effectDirection: 1, economic: 1 },
        { legislationTypeId: "spending-increase", effectDirection: -1, economic: -1 },
      ],
    });
    const legType1 = createLegislationType("tax-cut", "economy");
    const legType2 = createLegislationType("spending-increase", "spending");

    setupCollection("legislationTypes", [legType1, legType2]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    expect(recordEnactedLaw).toHaveBeenCalledTimes(2);
  });

  it("updates statePolicies collection with new policy option", async () => {
    const bill = createBill({
      provisions: [
        { legislationTypeId: "healthcare-reform", effectDirection: 1, economic: 1, social: 0 },
      ],
    });
    const legType = createLegislationType("healthcare-reform", "healthcare", [
      { id: "status-quo", effectDirection: 0, economic: 0, social: 0 },
      { id: "reform-lite", effectDirection: 1, economic: 1, social: 0 },
      { id: "full-reform", effectDirection: 2, economic: 2, social: 1 },
    ]);

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);
    setupCollection("statePolicies", []);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    const updateCall = db.collectionMocks["statePolicies"]!.updateOne.mock.calls[0];
    expect(updateCall[0]).toEqual({
      stateId: "federal",
      legislationTypeId: "healthcare-reform",
    });
    expect(updateCall[1].$set).toMatchObject({
      scope: "national",
      policyOptionId: "reform-lite",
      policyOptionIndex: 1,
      economic: 1,
      social: 0,
      effectDirection: 1,
    });
  });

  it("sets scope='national' on statePolicies when stateId is a national pseudo-id", async () => {
    const bill = createBill({
      stateId: "jp_national",
      provisions: [
        { legislationTypeId: "jp_gender_equality", effectDirection: 0, economic: -3, social: -3 },
      ],
    });
    const legType = createLegislationType("jp_gender_equality", "social", [
      { id: "opt", effectDirection: 0, economic: -3, social: -3 },
    ]);

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);

    await onBillEnacted(db as unknown as Db, bill as any, 219);

    const updateCall = db.collectionMocks["statePolicies"]!.updateOne.mock.calls[0];
    expect(updateCall[0]).toEqual({
      stateId: "jp_national",
      legislationTypeId: "jp_gender_equality",
    });
    // Regression: this field was missing, which hid JP enacted policies from
    // /api/country/jp/policy (it queries by scope="national").
    expect(updateCall[1].$set.scope).toBe("national");
  });

  it("sets scope='state' on statePolicies when bill has a real state stateId", async () => {
    const bill = createBill({
      stateId: "US_CA",
      provisions: [{ legislationTypeId: "ca-bill", effectDirection: 1 }],
    });
    const legType = createLegislationType("ca-bill", "economy");

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    const updateCall = db.collectionMocks["statePolicies"]!.updateOne.mock.calls[0];
    expect(updateCall[1].$set.scope).toBe("state");
  });

  // Ticket 1102: the Poon Choi Economic Act enacted VAT/customs sliders but never wrote
  // federalBudget.taxRates, because its stored legislationType carried `taxSlider` alone
  // (no `taxRateChange`) and the applier required the latter. A slider provision must apply
  // its rate from `taxSlider` regardless.
  it("applies a slider tax provision that has taxSlider but no taxRateChange", async () => {
    const bill = createBill({
      provisions: [
        {
          legislationTypeId: "uk.tax.salesTax",
          effectDirection: 1,
          proposedRate: 5,
        } as any,
      ],
    });
    const legType = {
      _id: "uk.tax.salesTax",
      policyDomain: "tax",
      countryScope: "uk",
      policyOptions: [],
      // Deliberately NO taxRateChange — the exact shape that dropped the rate on prod.
      taxSlider: {
        scope: "federal",
        taxType: "salesTax",
        minRate: 0,
        maxRate: 30,
        step: 1,
        baselineRate: 0,
        waypoints: [],
      },
    };

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 1955 } as any]);
    setupCollection("statePolicies", []);
    db.collection("federalBudget");
    db.collectionMocks["federalBudget"]!.findOne = vi.fn().mockResolvedValue({
      _id: "UK",
      countryId: "UK",
      taxRates: { incomeTax: 36, salesTax: 0, tariffs: 0 },
      spending: { total: 100 },
    });

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    const updateCall = db.collectionMocks["federalBudget"]!.updateOne.mock.calls[0];
    expect(updateCall, "federalBudget.updateOne should have been called").toBeTruthy();
    // Ramped: 0 to 5 is a large move, so it steps one point this turn and
    // records 5 as the destination. The regression this guards is that the
    // provision applies AT ALL, which it now demonstrably does.
    expect(updateCall[1].$set.taxRates.salesTax).toBe(1);
    expect(updateCall[1].$set["taxRatePhaseIn.salesTax"]).toBe(5);
  });

  it("applies an exact-rate provision on a reviewed legacy JP tax type", async () => {
    const bill = createBill({
      stateId: "jp_national",
      provisions: [
        {
          legislationTypeId: "jp_foreign_corporation_tax",
          policyOptionId: "rate:27.25",
          policyOptionNameSnapshot: "Rate: 27.25%",
          currentPolicyOptionNameSnapshot: "Rate: 23%",
          effectDirection: 1,
          proposedRate: 27.25,
        } as any,
      ],
    });
    const legType = {
      _id: "jp_foreign_corporation_tax",
      policyDomain: "tax",
      countryScope: "jp",
      taxRateChange: { scope: "federal", taxType: "foreignCorporateTax" },
      policyOptions: [
        { id: "zero", name: "0%", rate: 0 },
        { id: "maximum", name: "65%", rate: 65 },
      ],
    };

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 1991 } as any]);
    setupCollection("statePolicies", []);
    db.collection("federalBudget");
    db.collectionMocks.federalBudget.findOne = vi.fn().mockResolvedValue({
      _id: "JP",
      countryId: "JP",
      taxRates: {
        incomeTax: 20,
        domesticCorporateTax: 23,
        foreignCorporateTax: 23,
        payrollTax: 15,
        tariffs: 0,
        salesTax: 3,
      },
      spending: { total: 100 },
    });

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    expect(db.collectionMocks.statePolicies.updateOne.mock.calls[0][1].$set).toMatchObject({
      policyOptionId: "rate:27.25",
      policyOptionIndex: 0,
    });
    const updateCall = db.collectionMocks.federalBudget.updateOne.mock.calls[0];
    expect(updateCall[0]).toMatchObject({ _id: "JP" });
    expect(updateCall[0].taxRates).toBeDefined();
    expect(updateCall[1].$set.taxRates.foreignCorporateTax).toBe(24);
    expect(updateCall[1].$set["taxRatePhaseIn.foreignCorporateTax"]).toBe(27.25);
  });

  it("does not enact an unvalidated exact rate on a legacy tax type", async () => {
    const bill = createBill({
      stateId: "jp_national",
      provisions: [
        {
          legislationTypeId: "jp_foreign_corporation_tax",
          policyOptionId: "zero",
          effectDirection: -1,
          proposedRate: 99,
        } as any,
      ],
    });
    const legType = {
      _id: "jp_foreign_corporation_tax",
      policyDomain: "tax",
      countryScope: "jp",
      taxRateChange: { scope: "federal", taxType: "foreignCorporateTax" },
      policyOptions: [
        { id: "zero", name: "0%", rate: 0 },
        { id: "maximum", name: "65%", rate: 65 },
      ],
    };

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 1991 } as any]);
    setupCollection("statePolicies", []);
    db.collection("federalBudget");
    db.collectionMocks.federalBudget.findOne = vi.fn().mockResolvedValue({
      _id: "JP",
      countryId: "JP",
      taxRates: {
        incomeTax: 20,
        domesticCorporateTax: 23,
        foreignCorporateTax: 23,
        payrollTax: 15,
        tariffs: 0,
        salesTax: 3,
      },
      spending: { total: 100 },
    });

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    const updateCall = db.collectionMocks.federalBudget.updateOne.mock.calls[0];
    expect(updateCall[1].$set.taxRates.foreignCorporateTax).toBe(22);
    expect(updateCall[1].$set["taxRatePhaseIn.foreignCorporateTax"]).toBe(0);
  });

  it("uses policyOptionId for matching when provided", async () => {
    const bill = createBill({
      provisions: [
        {
          legislationTypeId: "tax-policy",
          policyOptionId: "aggressive-cut",
          effectDirection: 1,
        },
      ],
    });
    const legType = createLegislationType("tax-policy", "economy", [
      { id: "status-quo", effectDirection: 0 },
      { id: "moderate-cut", effectDirection: 1 },
      { id: "aggressive-cut", effectDirection: 2 },
    ]);

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    const updateCall = db.collectionMocks["statePolicies"]!.updateOne.mock.calls[0];
    // Should match by policyOptionId, not effectDirection
    expect(updateCall[1].$set.policyOptionId).toBe("aggressive-cut");
    expect(updateCall[1].$set.policyOptionIndex).toBe(2);
  });

  it("falls back to center option when no match found", async () => {
    const bill = createBill({
      provisions: [
        {
          legislationTypeId: "mystery-policy",
          policyOptionId: "nonexistent",
          effectDirection: 999,
        },
      ],
    });
    const legType = createLegislationType("mystery-policy", "mystery", [
      { id: "left", effectDirection: -1 },
      { id: "center", effectDirection: 0 },
      { id: "right", effectDirection: 1 },
    ]);

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    const updateCall = db.collectionMocks["statePolicies"]!.updateOne.mock.calls[0];
    // Should fall back to center (index 1 for 3 options)
    expect(updateCall[1].$set.policyOptionId).toBe("center");
    expect(updateCall[1].$set.policyOptionIndex).toBe(1);
  });

  it("uses provision economic/social overrides over policy option values", async () => {
    const bill = createBill({
      provisions: [
        {
          legislationTypeId: "eco-policy",
          effectDirection: 1,
          economic: 5,
          social: -3,
        },
      ],
    });
    const legType = createLegislationType("eco-policy", "economy", [
      { id: "option", effectDirection: 1, economic: 1, social: 1 },
    ]);

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    const updateCall = db.collectionMocks["statePolicies"]!.updateOne.mock.calls[0];
    expect(updateCall[1].$set.economic).toBe(5);
    expect(updateCall[1].$set.social).toBe(-3);
  });

  it("uses policy option economic/social when provision has no overrides", async () => {
    const bill = createBill({
      provisions: [
        {
          legislationTypeId: "eco-policy",
          effectDirection: 1,
        },
      ],
    });
    const legType = createLegislationType("eco-policy", "economy", [
      { id: "option", effectDirection: 1, economic: 2, social: -1 },
    ]);

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    const updateCall = db.collectionMocks["statePolicies"]!.updateOne.mock.calls[0];
    expect(updateCall[1].$set.economic).toBe(2);
    expect(updateCall[1].$set.social).toBe(-1);
  });

  it("defaults to economic: 0, social: 0 when no values provided", async () => {
    const bill = createBill({
      provisions: [
        {
          legislationTypeId: "bare-policy",
          effectDirection: 0,
        },
      ],
    });
    const legType = createLegislationType("bare-policy", "general", [
      { id: "option", effectDirection: 0 },
    ]);

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    const updateCall = db.collectionMocks["statePolicies"]!.updateOne.mock.calls[0];
    expect(updateCall[1].$set.economic).toBe(0);
    expect(updateCall[1].$set.social).toBe(0);
  });

  it("records policy reaction for enacted bill", async () => {
    const bill = createBill({ title: "Climate Action Act" });
    const legType = createLegislationType("tax-cut-act", "environment");

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);

    await onBillEnacted(db as unknown as Db, bill as any, 10);
  });

  it("records enacted law with fiscal year from game state", async () => {
    const bill = createBill();
    const legType = createLegislationType("tax-cut-act", "economy");

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2026 } as any]);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    expect(recordEnactedLaw).toHaveBeenCalled();
    const call = vi.mocked(recordEnactedLaw).mock.calls[0];
    expect(call[3]).toBe(2026); // fiscalYear
    expect(call[4]).toBe("national"); // scope
    expect(call[5]).toBeUndefined(); // stateId
  });

  it("uses stateId for state bills", async () => {
    const bill = createBill({ stateId: "US-CA" });
    const legType = createLegislationType("tax-cut-act", "economy");

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2026 } as any]);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    expect(recordEnactedLaw).toHaveBeenCalled();
    const call = vi.mocked(recordEnactedLaw).mock.calls[0];
    expect(call[3]).toBe(2026); // fiscalYear
    expect(call[4]).toBe("state"); // scope
    expect(call[5]).toBe("US-CA"); // stateId
  });

  it("labels national bill Discord embeds as federal enactments", async () => {
    const bill = createBill({ title: "Federal Test Act" });
    const legType = createLegislationType("tax-cut-act", "economy");

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2026 } as any]);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    expect(sendCountryGameEvent).toHaveBeenCalledWith(
      "US",
      expect.objectContaining({ title: "Federal bill enacted: Federal Test Act" })
    );
  });

  it("labels state and regional bill Discord embeds as regional enactments", async () => {
    const bill = createBill({ title: "Regional Test Act", stateId: "US-CA" });
    const legType = createLegislationType("tax-cut-act", "economy");

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2026 } as any]);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    expect(sendCountryGameEvent).toHaveBeenCalledWith(
      "US",
      expect.objectContaining({ title: "Regional bill enacted: Regional Test Act" })
    );
  });

  it.each([
    {
      name: "ordinary national enactment",
      stateId: "federal",
      scope: "national",
      presidentAction: undefined,
      originChamber: "house",
      currentChamber: "senate",
      expected: [
        { label: "House", seats: 435, votesFor: 232, votesAgainst: 198, votesAbstain: 5 },
        { label: "Senate", seats: 100, votesFor: 62, votesAgainst: 35, votesAbstain: 3 },
      ],
    },
    {
      name: "ordinary regional enactment",
      stateId: "US-CA",
      scope: "regional",
      presidentAction: undefined,
      originChamber: "senate",
      currentChamber: undefined,
      expected: [{ label: "State Senate", votesFor: 30, votesAgainst: 12, votesAbstain: 2 }],
    },
    {
      name: "national veto override",
      stateId: "federal",
      scope: "national",
      presidentAction: "override",
      originChamber: "house",
      currentChamber: "senate",
      expected: [
        { label: "House", seats: 435, votesFor: 300, votesAgainst: 135, votesAbstain: 0 },
        { label: "Senate", seats: 100, votesFor: 70, votesAgainst: 30, votesAbstain: 0 },
      ],
    },
  ] as const)("renders the exact stable branded vote card for $name", async (scenario) => {
    const billId = new ObjectId("507f1f77bcf86cd799439011");
    const bill: Parameters<typeof onBillEnacted>[1] = {
      _id: billId,
      title: "Synthetic Test Act",
      legislationTypeId: undefined,
      effectDirection: undefined,
      stateId: scenario.stateId,
      countryId: "US",
      originChamber: scenario.originChamber,
      currentChamber: scenario.currentChamber,
      presidentAction: scenario.presidentAction,
      provisions: [{ type: "tariff", scopeType: "economy_wide", rate: 5 }],
      voteSnapshot: {
        votes: {},
        weights: {},
        totals:
          scenario.scope === "regional"
            ? { for: 30, against: 12, abstain: 2 }
            : { for: 232, against: 198, abstain: 5 },
        resolvedAtTurn: 10,
      },
      otherChamberVoteSnapshot:
        scenario.scope === "national"
          ? {
              votes: {},
              weights: {},
              totals: { for: 62, against: 35, abstain: 3 },
              resolvedAtTurn: 11,
            }
          : undefined,
      overrideDisplaySnapshot:
        scenario.presidentAction === "override"
          ? {
              house: { for: 300, against: 135, seats: 435 },
              senate: { for: 70, against: 30, seats: 100 },
            }
          : undefined,
    };
    setupCollection("gameState", [{ _id: "current", currentYear: 2026 }]);

    await onBillEnacted(db as unknown as Db, bill, 10);

    expect(generateDiscordEventCard).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Synthetic Test Act",
        summary: "Signed into law",
        voteSplit: scenario.expected,
        tone: "positive",
      }),
      `bill-enacted-${billId.toString()}`
    );
    expect(sendCountryGameEvent).toHaveBeenCalledWith(
      "US",
      expect.objectContaining({
        title: `${scenario.scope === "national" ? "Federal" : "Regional"} bill enacted: Synthetic Test Act`,
        image: { url: "https://cdn.test/event.png" },
        fields: undefined,
      })
    );
    expect(sendCountryGameEvent).not.toHaveBeenCalledWith(
      "US",
      expect.objectContaining({ cardVoteSplit: expect.anything() })
    );
  });

  it("uses uk_national for UK bills", async () => {
    const bill = createBill({ stateId: "uk_national" });
    const legType = createLegislationType("tax-cut-act", "economy");

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    expect(sendCountryGameEvent).toHaveBeenCalled();
  });

  it("applies archetype impacts to voters who voted FOR the bill", async () => {
    const bill = createBill({
      provisions: [{ legislationTypeId: "archetype-bill", effectDirection: 1 }],
      votes: {
        "507f1f77bcf86cd799439011": "for",
        "507f1f77bcf86cd799439012": "against",
        "507f1f77bcf86cd799439013": "for",
        "507f1f77bcf86cd799439014": "abstain",
      },
    });
    const legType = createLegislationType("archetype-bill", "social");
    vi.mocked(calculateShiftImpacts).mockReturnValue({ "worker-archetype": 5 });

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);
    setupCollection("characters", []);
    setupCollection("npps", []);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    expect(calculateShiftImpacts).toHaveBeenCalledWith(
      "social",
      2, // no prior policy → center of THIS type's 5 options = floor(5/2) = 2
      // (#2899: was the hardcoded 3, which is out of bounds for <4-option
      // types and pointed at "right" here, biasing every fresh enactment)
      expect.any(Number),
      expect.anything(), // resolvedCountry — "US" for US bills, "UK" for UK, etc.
      expect.anything() // per-option position scores (econ+social) for correct shift direction
    );
  });

  it("scores a region bill's shift from level 0 for a new-generation `both` law", async () => {
    // The region default is level 0 and the propose modal now previews the
    // shift from there. Falling through to the ladder centre scored the
    // approval swing as 2 -> 3 instead of 0 -> 3, so the outcome disagreed
    // with the preview the voters were shown.
    const bothLaw = getCatalog("RU").find(
      (law) => law.kind !== "tax" && law.allowedScope === "both"
    )!;
    const projected = projectLawToLegislationType(bothLaw);
    const bill = createBill({
      stateId: "MOW",
      provisions: [{ legislationTypeId: bothLaw.id, policyOptionId: "l3", effectDirection: 1 }],
      votes: { "507f1f77bcf86cd799439011": "for" },
    });
    vi.mocked(calculateShiftImpacts).mockReturnValue({});

    setupCollection("legislationTypes", [projected]);
    setupCollection("gameState", [{ _id: "current", currentYear: 1962 } as any]);
    setupCollection("characters", []);
    setupCollection("npps", []);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    expect(calculateShiftImpacts).toHaveBeenCalledWith(
      projected.policyDomain,
      0,
      3,
      expect.anything(),
      expect.anything()
    );
  });

  it("keeps the ladder centre for a NATIONAL bill on the same law", async () => {
    // National rows are seeded, so a missing one is a different problem and
    // must not be silently rewritten to 0.
    const bothLaw = getCatalog("RU").find(
      (law) => law.kind !== "tax" && law.allowedScope === "both"
    )!;
    const projected = projectLawToLegislationType(bothLaw);
    const bill = createBill({
      stateId: "su_national",
      provisions: [{ legislationTypeId: bothLaw.id, policyOptionId: "l3", effectDirection: 1 }],
      votes: { "507f1f77bcf86cd799439011": "for" },
    });
    vi.mocked(calculateShiftImpacts).mockReturnValue({});

    setupCollection("legislationTypes", [projected]);
    setupCollection("gameState", [{ _id: "current", currentYear: 1962 } as any]);
    setupCollection("characters", []);
    setupCollection("npps", []);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    expect(calculateShiftImpacts).toHaveBeenCalledWith(
      projected.policyDomain,
      2,
      3,
      expect.anything(),
      expect.anything()
    );
  });

  it.each(["US", "UK", "JP", "IE", "SCO", "WAL"] as const)(
    "routes %s corporate tax enactment and both ballots through the actual tax writer",
    async (countryId) => {
      const forId = new ObjectId().toString(),
        againstId = new ObjectId().toString();
      const definition = { scope: "federal" as const, taxType: "domesticCorporateTax" as const };
      const legacy = countryId === "JP" || countryId === "IE";
      const type = {
        _id: "test-corporate-tax",
        policyDomain: "tax",
        // Older UK metadata may omit scope; the bill country remains authoritative.
        ...(countryId === "UK" ? {} : { countryScope: countryId.toLowerCase() }),
        ...(legacy
          ? { taxRateChange: definition }
          : {
              taxSlider: {
                ...definition,
                minRate: 0,
                maxRate: 100,
                step: 1,
                baselineRate: 30,
                waypoints: [],
              },
            }),
        policyOptions: legacy
          ? [{ id: "cut", rate: 20, economic: 2, social: 0, effectDirection: -1 }]
          : [],
      };
      setupCollection("legislationTypes", [type]);
      setupCollection("gameState", [
        { _id: "current", currentYear: 1991, resetWorldId: "test-world" },
      ]);
      db.collection("federalBudget").findOne.mockResolvedValue({
        _id: countryId,
        countryId,
        taxRates: { incomeTax: 20, domesticCorporateTax: 30, foreignCorporateTax: 30 },
        spending: { total: 100 },
      });
      const bill = createBill({
        stateId: getNationalDocId(countryId),
        countryId,
        provisions: [
          {
            legislationTypeId: type._id,
            policyOptionId: "rate:20",
            proposedRate: 20,
            policyOptionNameSnapshot: taxSliderRateLabel(20),
            currentPolicyOptionNameSnapshot: taxSliderRateLabel(30),
            effectDirection: -1,
          } as any,
        ],
        votes: { [forId]: "for", [againstId]: "against" },
      });
      await onBillEnacted(db as unknown as Db, bill as any, 10);
      const budgetWrite = db.collectionMocks.federalBudget!.updateOne.mock.calls[0]!;
      expect(budgetWrite[1].$set.taxRates.domesticCorporateTax).toBe(29);
      expect(budgetWrite[1].$set["taxRatePhaseIn.domesticCorporateTax"]).toBe(20);
      expect(budgetWrite[2]).toMatchObject({ session: expect.anything() });
      const reactions = db.collectionMocks.characters!.bulkWrite.mock.calls[0]![0];
      expect(reactions).toHaveLength(2);
      const dimension = countryId === "US" ? "wealth" : "income";
      const delta = (operation: any) =>
        operation.updateOne.update[0].$set[`bucketApprovals.${dimension}:low`].$min[1].$max[1]
          .$add[1];
      expect(
        delta(
          reactions.find((operation: any) => operation.updateOne.filter._id.toString() === forId)
        )
      ).toBe(-1);
      expect(
        delta(
          reactions.find(
            (operation: any) => operation.updateOne.filter._id.toString() === againstId
          )
        )
      ).toBe(0.5);
      expect(calculateShiftImpacts).not.toHaveBeenCalled();
    }
  );

  describe("tax rate change enactment", () => {
    it("updates state budget taxRates and recalculates revenue for state-scope domestic corp tax bills", async () => {
      const { calculateStateRevenue } = await import("@/lib/budget/revenue");
      const bill = createBill({
        stateId: "US_CA",
        provisions: [
          {
            legislationTypeId: "us_state_domestic_corporate_tax_rate",
            policyOptionId: "rate_10",
            effectDirection: 1,
          },
        ],
      });
      const legType = {
        _id: "us_state_domestic_corporate_tax_rate",
        policyDomain: "tax",
        taxRateChange: { scope: "state", taxType: "domesticCorporateTax" },
        policyOptions: [{ id: "rate_10", effectDirection: 1, economic: 1, rate: 10 }],
      };
      const existingBudget = {
        _id: "US_CA",
        stateId: "US_CA",
        taxRates: {
          incomeTax: 5,
          salesTax: 7,
          domesticCorporateTax: 21,
          foreignCorporateTax: 21,
          propertyTax: 1.5,
        },
        revenue: { federalGrants: 100, total: 2000 },
        spending: { total: 1800 },
      };

      setupCollection("legislationTypes", [legType]);
      setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);
      db.collection("stateBudgets");
      db.collectionMocks["stateBudgets"]!.findOne = vi.fn().mockResolvedValue(existingBudget);

      await onBillEnacted(db as unknown as Db, bill as any, 10);

      // Only the domestic rate was changed; foreign stays at 21.
      expect(calculateStateRevenue).toHaveBeenCalledWith(
        expect.anything(),
        "US_CA",
        "US",
        expect.objectContaining({ domesticCorporateTax: 10, foreignCorporateTax: 21 }),
        100
      );

      const updateCall = db.collectionMocks["stateBudgets"]!.updateOne.mock.calls[0];
      expect(updateCall[0]).toMatchObject({ _id: "US_CA", countryId: "US" });
      expect(updateCall[0].taxRates).toBeDefined();
      expect(updateCall[1].$set).toMatchObject({
        taxRates: expect.objectContaining({ domesticCorporateTax: 10, foreignCorporateTax: 21 }),
        revenue: expect.objectContaining({ total: 500 }),
        surplus: 500 - 1800,
      });
    });

    it("updates only the foreign rate when a foreign-scope state corp tax bill enacts", async () => {
      const { calculateStateRevenue } = await import("@/lib/budget/revenue");
      const bill = createBill({
        stateId: "US_CA",
        provisions: [
          {
            legislationTypeId: "us_state_foreign_corporate_tax_rate",
            policyOptionId: "rate_30",
            effectDirection: 1,
          },
        ],
      });
      const legType = {
        _id: "us_state_foreign_corporate_tax_rate",
        policyDomain: "tax",
        taxRateChange: { scope: "state", taxType: "foreignCorporateTax" },
        policyOptions: [{ id: "rate_30", effectDirection: 1, economic: -2, rate: 30 }],
      };
      const existingBudget = {
        _id: "US_CA",
        stateId: "US_CA",
        taxRates: {
          incomeTax: 5,
          salesTax: 7,
          domesticCorporateTax: 15,
          foreignCorporateTax: 15,
          propertyTax: 1.5,
        },
        revenue: { federalGrants: 100, total: 2000 },
        spending: { total: 1800 },
      };

      setupCollection("legislationTypes", [legType]);
      setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);
      db.collection("stateBudgets");
      db.collectionMocks["stateBudgets"]!.findOne = vi.fn().mockResolvedValue(existingBudget);

      await onBillEnacted(db as unknown as Db, bill as any, 10);

      // Only foreign rate moved; domestic untouched.
      expect(calculateStateRevenue).toHaveBeenCalledWith(
        expect.anything(),
        "US_CA",
        "US",
        expect.objectContaining({ domesticCorporateTax: 15, foreignCorporateTax: 30 }),
        100
      );
      const updateCall = db.collectionMocks["stateBudgets"]!.updateOne.mock.calls[0];
      expect(updateCall[1].$set).toMatchObject({
        taxRates: expect.objectContaining({ domesticCorporateTax: 15, foreignCorporateTax: 30 }),
      });
    });

    it("skips state tax-rate writes when the state budget has no taxRates payload", async () => {
      const { calculateStateRevenue } = await import("@/lib/budget/revenue");
      const bill = createBill({
        stateId: "US_CA",
        provisions: [
          {
            legislationTypeId: "us_state_domestic_corporate_tax_rate",
            policyOptionId: "rate_10",
            effectDirection: 1,
          },
        ],
      });
      const legType = {
        _id: "us_state_domestic_corporate_tax_rate",
        policyDomain: "tax",
        taxRateChange: { scope: "state", taxType: "domesticCorporateTax" },
        policyOptions: [{ id: "rate_10", effectDirection: 1, economic: 1, rate: 10 }],
      };

      setupCollection("legislationTypes", [legType]);
      setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);
      db.collection("stateBudgets");
      db.collectionMocks["stateBudgets"]!.findOne = vi.fn().mockResolvedValue({
        _id: "US_CA",
        stateId: "US_CA",
        taxRates: undefined,
        revenue: { federalGrants: 100, total: 2000 },
        spending: { total: 1800 },
      });

      await onBillEnacted(db as unknown as Db, bill as any, 10);

      expect(calculateStateRevenue).not.toHaveBeenCalled();
      expect(db.collectionMocks["stateBudgets"]!.updateOne).not.toHaveBeenCalled();
    });

    it("skips state-scope tax changes when stateId is a national pseudo-id", async () => {
      const { calculateStateRevenue } = await import("@/lib/budget/revenue");
      const bill = createBill({
        stateId: "uk_national",
        provisions: [
          {
            legislationTypeId: "uk_bad_state_bill",
            policyOptionId: "rate_20",
            effectDirection: 1,
          },
        ],
      });
      const legType = {
        _id: "uk_bad_state_bill",
        policyDomain: "tax",
        taxRateChange: { scope: "state", taxType: "domesticCorporateTax" },
        policyOptions: [{ id: "rate_20", effectDirection: 1, rate: 20 }],
      };

      setupCollection("legislationTypes", [legType]);
      setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);
      db.collection("stateBudgets");
      db.collectionMocks["stateBudgets"]!.findOne = vi.fn().mockResolvedValue(null);

      await onBillEnacted(db as unknown as Db, bill as any, 10);

      expect(calculateStateRevenue).not.toHaveBeenCalled();
      expect(db.collectionMocks["stateBudgets"]!.updateOne).not.toHaveBeenCalled();
    });

    it("still handles federal-scope domestic corp tax bills via the federal branch", async () => {
      const { calculateFederalRevenue, calculateStateRevenue } =
        await import("@/lib/budget/revenue");
      const bill = createBill({
        provisions: [
          {
            legislationTypeId: "us_federal_domestic_corporate_tax_rate",
            policyOptionId: "rate_15",
            effectDirection: 1,
          },
        ],
      });
      const legType = {
        _id: "us_federal_domestic_corporate_tax_rate",
        policyDomain: "tax",
        countryScope: "us",
        taxRateChange: { scope: "federal", taxType: "domesticCorporateTax" },
        policyOptions: [{ id: "rate_15", effectDirection: 1, rate: 15 }],
      };
      const existingBudget = {
        _id: "federal",
        taxRates: {
          incomeTax: 22,
          domesticCorporateTax: 21,
          foreignCorporateTax: 21,
          payrollTax: 15.3,
          tariffs: 3,
          salesTax: 0,
        },
        spending: { total: 5_000_000_000_000 },
      };

      setupCollection("legislationTypes", [legType]);
      setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);
      db.collection("federalBudget");
      db.collectionMocks["federalBudget"]!.findOne = vi.fn().mockResolvedValue(existingBudget);

      await onBillEnacted(db as unknown as Db, bill as any, 10);

      expect(calculateFederalRevenue).toHaveBeenCalled();
      expect(calculateStateRevenue).not.toHaveBeenCalled();
      const updateCall = db.collectionMocks["federalBudget"]!.updateOne.mock.calls[0];
      // Domestic rate moved (21 toward 15, one point this turn); foreign stays at 21.
      expect(updateCall[1].$set.taxRates).toMatchObject({
        domesticCorporateTax: 20,
        foreignCorporateTax: 21,
      });
      expect(updateCall[1].$set["taxRatePhaseIn.domesticCorporateTax"]).toBe(15);
    });

    it("enacting a federal foreign corp tax bill moves only the foreign rate", async () => {
      const { calculateFederalRevenue } = await import("@/lib/budget/revenue");
      const bill = createBill({
        provisions: [
          {
            legislationTypeId: "us_federal_foreign_corporate_tax_rate",
            policyOptionId: "rate_40",
            effectDirection: 1,
          },
        ],
      });
      const legType = {
        _id: "us_federal_foreign_corporate_tax_rate",
        policyDomain: "tax",
        countryScope: "us",
        taxRateChange: { scope: "federal", taxType: "foreignCorporateTax" },
        policyOptions: [{ id: "rate_40", effectDirection: 1, rate: 40 }],
      };
      const existingBudget = {
        _id: "federal",
        taxRates: {
          incomeTax: 22,
          domesticCorporateTax: 21,
          foreignCorporateTax: 21,
          payrollTax: 15.3,
          tariffs: 3,
          salesTax: 0,
        },
        spending: { total: 5_000_000_000_000 },
      };

      setupCollection("legislationTypes", [legType]);
      setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);
      db.collection("federalBudget");
      db.collectionMocks["federalBudget"]!.findOne = vi.fn().mockResolvedValue(existingBudget);

      await onBillEnacted(db as unknown as Db, bill as any, 10);

      expect(calculateFederalRevenue).toHaveBeenCalled();
      const updateCall = db.collectionMocks["federalBudget"]!.updateOne.mock.calls[0];
      expect(updateCall[1].$set.taxRates).toMatchObject({
        domesticCorporateTax: 21,
        foreignCorporateTax: 22, // 21 toward 40, one point per turn
      });
    });

    it("skips federal tax-rate writes when the national budget has no taxRates payload", async () => {
      const { calculateFederalRevenue } = await import("@/lib/budget/revenue");
      const bill = createBill({
        provisions: [
          {
            legislationTypeId: "us_federal_domestic_corporate_tax_rate",
            policyOptionId: "rate_15",
            effectDirection: 1,
          },
        ],
      });
      const legType = {
        _id: "us_federal_domestic_corporate_tax_rate",
        policyDomain: "tax",
        countryScope: "us",
        taxRateChange: { scope: "federal", taxType: "domesticCorporateTax" },
        policyOptions: [{ id: "rate_15", effectDirection: 1, rate: 15 }],
      };

      setupCollection("legislationTypes", [legType]);
      setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);
      db.collection("federalBudget");
      db.collectionMocks["federalBudget"]!.findOne = vi.fn().mockResolvedValue({
        _id: "federal",
        taxRates: undefined,
        spending: { total: 5_000_000_000_000 },
      });

      await onBillEnacted(db as unknown as Db, bill as any, 10);

      expect(calculateFederalRevenue).not.toHaveBeenCalled();
      expect(db.collectionMocks["federalBudget"]!.updateOne).not.toHaveBeenCalled();
    });

    it("enacting uk_foreign_corporation_tax writes foreignCorporateTax to UK national budget", async () => {
      const { calculateFederalRevenue } = await import("@/lib/budget/revenue");
      const bill = createBill({
        stateId: "uk_national",
        provisions: [
          {
            legislationTypeId: "uk_foreign_corporation_tax",
            policyOptionId: "rate_45",
            effectDirection: 1,
          },
        ],
      });
      const legType = {
        _id: "uk_foreign_corporation_tax",
        policyDomain: "tax",
        countryScope: "uk",
        taxRateChange: { scope: "federal", taxType: "foreignCorporateTax" },
        policyOptions: [{ id: "rate_45", effectDirection: 1, rate: 45 }],
      };
      const existingBudget = {
        _id: "UK",
        taxRates: {
          incomeTax: 20,
          domesticCorporateTax: 19,
          foreignCorporateTax: 19,
          payrollTax: 12,
          tariffs: 0,
          salesTax: 20,
        },
        spending: { total: 1_000_000_000_000 },
      };

      setupCollection("legislationTypes", [legType]);
      setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);
      db.collection("federalBudget");
      db.collectionMocks["federalBudget"]!.findOne = vi.fn().mockResolvedValue(existingBudget);

      await onBillEnacted(db as unknown as Db, bill as any, 10);

      expect(calculateFederalRevenue).toHaveBeenCalled();
      const updateCall = db.collectionMocks["federalBudget"]!.updateOne.mock.calls[0];
      expect(updateCall[0]).toMatchObject({ _id: "UK" });
      expect(updateCall[0].taxRates).toBeDefined();
      expect(updateCall[1].$set.taxRates).toMatchObject({
        domesticCorporateTax: 19,
        foreignCorporateTax: 20, // 19 toward 45, one point per turn
      });
    });

    // Ticket #1102 — a UK bill set VAT to 5% and customs duties to 2%, both
    // through tax-SLIDER provisions (no options ladder, the rate lives only on
    // `provision.proposedRate`). `onBillEnacted` rebuilt its provision list
    // without `proposedRate`, so the slider branch never fired and the country
    // collected nothing on either line for weeks.
    it("enacting a tax-slider provision writes the slider rate to the national budget", async () => {
      const { calculateFederalRevenue } = await import("@/lib/budget/revenue");
      const bill = createBill({
        provisions: [
          {
            legislationTypeId: "uk.tax.salesTax",
            policyOptionId: "rate:5",
            proposedRate: 5,
            effectDirection: 1,
            economic: -1,
            social: 0,
          },
        ] as never,
      });
      const legType = {
        _id: "uk.tax.salesTax",
        policyDomain: "tax",
        countryScope: "uk",
        taxRateChange: { scope: "federal", taxType: "salesTax" },
        taxSlider: {
          scope: "federal",
          taxType: "salesTax",
          minRate: 0,
          maxRate: 30,
          step: 1,
          baselineRate: 0,
          waypoints: [],
        },
      };
      const existingBudget = {
        _id: "UK",
        taxRates: {
          incomeTax: 36,
          domesticCorporateTax: 35,
          foreignCorporateTax: 39,
          payrollTax: 7.2,
          tariffs: 0,
          salesTax: 0,
        },
        spending: { total: 6_000_000_000 },
      };

      setupCollection("legislationTypes", [legType]);
      setupCollection("gameState", [{ _id: "current", currentYear: 1954 } as any]);
      db.collection("federalBudget");
      db.collectionMocks["federalBudget"]!.findOne = vi.fn().mockResolvedValue(existingBudget);

      await onBillEnacted(db as unknown as Db, bill as any, 10);

      expect(calculateFederalRevenue).toHaveBeenCalled();
      const updateCall = db.collectionMocks["federalBudget"]!.updateOne.mock.calls[0];
      expect(updateCall[0]).toMatchObject({ _id: "UK" });
      expect(updateCall[0].taxRates).toBeDefined();
      expect(updateCall[1].$set.taxRates).toMatchObject({
        salesTax: 1, // 0 toward 5, one point per turn
        // Unrelated lines are untouched.
        incomeTax: 36,
        tariffs: 0,
      });
    });

    it("enacting jp_foreign_corporation_tax writes foreignCorporateTax to JP national budget", async () => {
      const { calculateFederalRevenue } = await import("@/lib/budget/revenue");
      const bill = createBill({
        stateId: "jp_national",
        provisions: [
          {
            legislationTypeId: "jp_foreign_corporation_tax",
            policyOptionId: "rate_52",
            effectDirection: 1,
          },
        ],
      });
      const legType = {
        _id: "jp_foreign_corporation_tax",
        policyDomain: "tax",
        countryScope: "jp",
        taxRateChange: { scope: "federal", taxType: "foreignCorporateTax" },
        policyOptions: [{ id: "rate_52", effectDirection: 1, rate: 52 }],
      };
      const existingBudget = {
        _id: "JP",
        taxRates: {
          incomeTax: 20,
          domesticCorporateTax: 23,
          foreignCorporateTax: 23,
          payrollTax: 15,
          tariffs: 0,
          salesTax: 10,
        },
        spending: { total: 100_000_000_000_000 },
      };

      setupCollection("legislationTypes", [legType]);
      setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);
      db.collection("federalBudget");
      db.collectionMocks["federalBudget"]!.findOne = vi.fn().mockResolvedValue(existingBudget);

      await onBillEnacted(db as unknown as Db, bill as any, 10);

      expect(calculateFederalRevenue).toHaveBeenCalled();
      const updateCall = db.collectionMocks["federalBudget"]!.updateOne.mock.calls[0];
      expect(updateCall[0]).toMatchObject({ _id: "JP" });
      expect(updateCall[0].taxRates).toBeDefined();
      expect(updateCall[1].$set.taxRates).toMatchObject({
        domesticCorporateTax: 23,
        foreignCorporateTax: 24, // 23 toward 52, one point per turn
      });
    });

    it.each(["capitalGainsTaxLow", "capitalGainsTaxMiddle", "capitalGainsTaxHigh"])(
      "enacts %s as an independent provision and preserves other tax rates",
      async (taxType) => {
        const typeId = "synthetic_" + taxType;
        const optionId = "rate:17";
        const rates = {
          incomeTax: 20,
          incomeTaxLow: 10,
          incomeTaxMiddle: 20,
          incomeTaxHigh: 30,
          capitalGainsTaxLow: 8,
          capitalGainsTaxMiddle: 12,
          capitalGainsTaxHigh: 18,
        };
        setupCollection("legislationTypes", [
          {
            _id: typeId,
            policyDomain: "tax",
            countryScope: "br",
            taxRateChange: { scope: "federal", taxType },
            policyOptions: [{ id: optionId, rate: 17, effectDirection: 1 }],
          },
        ]);
        db.collection("federalBudget");
        db.collectionMocks.federalBudget.findOne.mockResolvedValue({
          _id: "BR",
          countryId: "BR",
          taxRates: rates,
          spending: { total: 100 },
        });
        await onBillEnacted(
          db as unknown as Db,
          createBill({
            countryId: "BR",
            stateId: "br_national",
            provisions: [
              { legislationTypeId: typeId, policyOptionId: optionId, effectDirection: 1 },
            ],
          }) as never,
          10
        );
        const update = db.collectionMocks.federalBudget.updateOne.mock.calls[0][1];
        expect(update.$set.taxRates).toMatchObject({
          ...rates,
          [taxType]:
            rates[taxType as keyof typeof rates] +
            Math.sign(17 - rates[taxType as keyof typeof rates]),
        });
        expect(
          db.collectionMocks.statePolicies.updateOne.mock.calls.some(
            (call) => call[1].$set?.policyOptionId === optionId
          )
        ).toBe(true);
        if (taxType !== "capitalGainsTaxHigh")
          expect(update.$set["taxRatePhaseIn." + taxType]).toBe(17);
        else expect(update.$unset["taxRatePhaseIn." + taxType]).toBe("");
      }
    );

    it.each([
      {
        countryId: "BR",
        stateId: "br_national",
        typeId: "br_income_tax_rate",
        current: 22,
        target: 24,
      },
      {
        countryId: "NG",
        stateId: "ng_national",
        typeId: "ng_personal_income_tax",
        current: 24,
        target: 19,
      },
    ])(
      "keeps $countryId income-tax policy targets and budget phase-ins in sync",
      async ({ countryId, stateId, typeId, current, target }) => {
        const optionId = `${typeId}_chosen`;
        const bill = createBill({
          countryId,
          stateId,
          provisions: [{ legislationTypeId: typeId, policyOptionId: optionId, effectDirection: 1 }],
        });
        setupCollection("legislationTypes", [
          {
            _id: typeId,
            policyDomain: "tax",
            countryScope: countryId.toLowerCase(),
            taxRateChange: { scope: "federal", taxType: "incomeTax" },
            policyOptions: [{ id: optionId, rate: target, effectDirection: 1 }],
          },
        ]);
        db.collection("federalBudget");
        db.collectionMocks.federalBudget.findOne = vi.fn().mockResolvedValue({
          _id: countryId,
          taxRates: { incomeTax: current },
          spending: { total: 100 },
        });
        await onBillEnacted(db as unknown as Db, bill as any, 10);
        const policyWrite = db.collectionMocks.statePolicies.updateOne.mock.calls.find(
          (call) => call[1].$set?.policyOptionId === optionId
        );
        expect(policyWrite).toBeDefined();
        const budgetWrite = db.collectionMocks.federalBudget.updateOne.mock.calls[0];
        expect(budgetWrite[0]).toMatchObject({ _id: countryId, taxRates: { incomeTax: current } });
        expect(budgetWrite[1].$set.taxRates.incomeTax).toBe(current + Math.sign(target - current));
        expect(budgetWrite[1].$set["taxRatePhaseIn.incomeTaxLow"]).toBe(target);
        expect(budgetWrite[1].$set["taxRatePhaseIn.incomeTaxMiddle"]).toBe(target);
        expect(budgetWrite[1].$set["taxRatePhaseIn.incomeTaxHigh"]).toBe(target);
        expect(budgetWrite[1].$unset["taxRatePhaseIn.incomeTax"]).toBe("");
      }
    );

    it("enacting de_income_tax_rate writes to the DE national budget", async () => {
      const { calculateFederalRevenue } = await import("@/lib/budget/revenue");
      const bill = createBill({
        stateId: "de_national",
        provisions: [
          {
            legislationTypeId: "de_income_tax_rate",
            policyOptionId: "rate_48",
            effectDirection: 1,
          },
        ],
      });
      const legType = {
        _id: "de_income_tax_rate",
        policyDomain: "tax",
        countryScope: "de",
        taxRateChange: { scope: "federal", taxType: "incomeTax" },
        policyOptions: [{ id: "rate_48", effectDirection: 1, rate: 48 }],
      };
      const existingBudget = {
        _id: "DE",
        taxRates: {
          incomeTax: 42,
          domesticCorporateTax: 15,
          foreignCorporateTax: 15,
          payrollTax: 20,
          tariffs: 0,
          salesTax: 19,
        },
        spending: { total: 900_000_000_000 },
      };

      setupCollection("legislationTypes", [legType]);
      setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);
      db.collection("federalBudget");
      db.collectionMocks["federalBudget"]!.findOne = vi.fn().mockResolvedValue(existingBudget);

      await onBillEnacted(db as unknown as Db, bill as any, 10);

      expect(calculateFederalRevenue).toHaveBeenCalled();
      const updateCall = db.collectionMocks["federalBudget"]!.updateOne.mock.calls[0];
      expect(updateCall[0]).toMatchObject({ _id: "DE" });
      expect(updateCall[1].$set.taxRates).toMatchObject({
        incomeTax: 43, // 42 toward 48, one point per turn
        domesticCorporateTax: 15,
        foreignCorporateTax: 15,
      });
    });
  });

  it("handles UK countryId for archetype routing", async () => {
    const bill = createBill({
      stateId: "uk_national",
      provisions: [{ legislationTypeId: "uk-bill", effectDirection: 1 }],
      votes: { "507f1f77bcf86cd799439011": "for" },
    });
    const legType = createLegislationType("uk-bill", "healthcare");
    vi.mocked(calculateShiftImpacts).mockReturnValue({ "nhs-defender": 5 });

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);
    setupCollection("characters", []);
    setupCollection("npps", []);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    expect(calculateShiftImpacts).toHaveBeenCalledWith(
      "healthcare",
      2, // center of the 5-option default type (#2899 — was hardcoded 3)
      expect.any(Number),
      "UK",
      expect.anything() // per-option position scores
    );
  });

  it("fires the Discord webhook for a tariff-only bill (no policy provisions)", async () => {
    const bill = {
      _id: new ObjectId(),
      title: "Universal Tariff Act",
      countryId: "US",
      provisions: [
        {
          type: "tariff" as const,
          scopeType: "economy_wide" as const,
          rate: 25,
        },
      ],
    };

    setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    // Webhook fires even though no policy provisions exist; previously the
    // function returned early at the policy-provision filter, dropping the event.
    expect(sendCountryGameEvent).toHaveBeenCalledWith(
      "US",
      expect.objectContaining({
        title: expect.stringContaining("Universal Tariff Act"),
        image: { url: "https://cdn.test/event.png" },
      })
    );
    // No policy work — no statePolicies upsert, no enacted-law record.
    expect(recordEnactedLaw).not.toHaveBeenCalled();
  });

  it("applies inverted bucket approval impacts at 50% weight to Nay voters and 0 to abstainers", async () => {
    const ayeId = new ObjectId("507f1f77bcf86cd799439011");
    const nayId = new ObjectId("507f1f77bcf86cd799439012");
    const otherChamberNayId = new ObjectId("507f1f77bcf86cd799439013");
    const abstainId = new ObjectId("507f1f77bcf86cd799439014");

    const bill = {
      ...createBill({
        provisions: [{ legislationTypeId: "symmetric-nay-bill", effectDirection: 1 }],
        votes: {
          [ayeId.toHexString()]: "for" as const,
          [nayId.toHexString()]: "against" as const,
          [abstainId.toHexString()]: "abstain" as const,
        },
      }),
      otherChamberVotes: {
        [otherChamberNayId.toHexString()]: "against" as const,
      },
    };
    const legType = createLegislationType("symmetric-nay-bill", "social");
    vi.mocked(calculateShiftImpacts).mockReturnValue({
      "wealth:low": 6,
      "wealth:high": -4,
    });

    setupCollection("legislationTypes", [legType]);
    setupCollection("gameState", [{ _id: "current", currentYear: 2025 } as any]);
    setupCollection("characters", [
      {
        _id: nayId,
        bucketApprovals: { "wealth:low": -102, "wealth:high": 103 },
      } as any,
    ]);
    setupCollection("npps", []);

    await onBillEnacted(db as unknown as Db, bill as any, 10);

    const updateManyCalls = db.collection("characters").updateMany.mock.calls;
    expect(updateManyCalls).toEqual(
      expect.arrayContaining([
        [
          { _id: { $in: [ayeId] } },
          {
            $inc: {
              "bucketApprovals.wealth:low": 6,
              "bucketApprovals.wealth:high": -4,
            },
          },
        ],
        [
          { _id: { $in: [nayId, otherChamberNayId] } },
          {
            $inc: {
              "bucketApprovals.wealth:low": -3,
              "bucketApprovals.wealth:high": 2,
            },
          },
        ],
      ])
    );

    // Abstainer must not appear in either Aye or Nay approval write
    const allTargetedIds = updateManyCalls.flatMap((call: [{ _id: { $in: ObjectId[] } }]) =>
      call[0]._id.$in.map((id) => id.toHexString())
    );
    expect(allTargetedIds).not.toContain(abstainId.toHexString());

    // Bounds clamping to [-100, 100] still runs after Nay updates
    expect(db.collection("characters").bulkWrite).toHaveBeenCalledWith([
      {
        updateOne: {
          filter: { _id: nayId },
          update: {
            $set: {
              bucketApprovals: { "wealth:low": -100, "wealth:high": 100 },
            },
          },
        },
      },
    ]);
  });

  it("updates stateBudgets.unionLawBias for state-scope union_law provisions without touching federalBudget", async () => {
    db.collection("stateBudgets").updateOne.mockResolvedValue({ matchedCount: 1 });
    const bill = {
      _id: new ObjectId(),
      title: "Texas Right to Work Act",
      stateId: "TX",
      countryId: "US" as const,
      category: "industry",
      provisions: [{ type: "union_law" as const, bias: -35 }],
    };

    await onBillEnacted(db as unknown as Db, bill as Parameters<typeof onBillEnacted>[1], 25);

    expect(db.collection("stateBudgets").updateOne).toHaveBeenCalledWith(
      { _id: "TX", $or: [{ countryId: "US" }, { countryId: { $exists: false } }] },
      { $set: { unionLawBias: -35, updatedAt: expect.any(Date) } }
    );
    expect(db.collection("federalBudget").updateOne).not.toHaveBeenCalled();
  });

  it("immediately syncs stateBudgets.spending when a non-tax state policy bill is enacted", async () => {
    const stateLawType = {
      _id: "tx_roads_act",
      name: "Texas Roads Act",
      policyDomain: "infrastructure",
      budgetCategory: "transportation",
      policyOptions: [
        {
          id: "opt_expand",
          name: "Expand Highways",
          effectDirection: 1,
          annualCostUsd: 500_000_000,
        },
      ],
    };
    db.collection("legislationTypes").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([stateLawType]),
    });
    db.collection("statePolicies").findOne.mockResolvedValue(null);
    db.collection("stateBudgets").findOne.mockResolvedValue({
      _id: "TX",
      stateId: "TX",
      countryId: "US",
      revenue: { total: 10_000_000_000 },
      spending: { byCategory: {}, total: 0 },
      stateGdp: 2_000_000_000_000,
    });
    db.collection("enactedLaws").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([
        {
          _id: new ObjectId(),
          legislationTypeId: "tx_roads_act",
          scope: "state",
          stateId: "TX",
          budgetCategory: "transportation",
          gdpPerCapitaMultiplier: 0.00025,
          budgetCost: 0,
        },
      ]),
    });
    db.collection("states").findOne.mockResolvedValue({ _id: "TX", population: 30_000_000 });

    const bill = {
      _id: new ObjectId(),
      title: "Texas Roads Expansion Act",
      stateId: "TX",
      countryId: "US" as const,
      provisions: [
        {
          legislationTypeId: "tx_roads_act",
          policyOptionId: "opt_expand",
          effectDirection: 1,
        },
      ],
    };

    await onBillEnacted(db as unknown as Db, bill as Parameters<typeof onBillEnacted>[1], 25);

    expect(db.collection("stateBudgets").updateOne).toHaveBeenCalledWith(
      { _id: "TX", countryId: "US" },
      {
        $set: expect.objectContaining({
          spending: expect.objectContaining({
            total: 500_000_000,
            byCategory: expect.objectContaining({ transportation: 500_000_000 }),
          }),
          surplus: 9_500_000_000,
        }),
      }
    );
  });
});
