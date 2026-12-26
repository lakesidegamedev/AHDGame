import { describe, expect, it } from "vitest";
import { sectorPageReducer, type SectorDetailPayload } from "./useSectorPageState";

function makePayload(): SectorDetailPayload {
  return {
    sector: {
      _id: "sector-1",
      stateId: "CA",
      stateName: "California",
      sectorType: "manufacturing",
      sectorLabel: "Manufacturing",
      displayName: "Bay Plant",
      targetGrowthRate: 2,
      currentGrowthRate: 1.5,
      currentGrowthCost: 100,
      revenue: 5000,
      workers: 120,
      productionPolicy: 10,
      productionPolicyLevel: 1,
      wageLevel: 1.2,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    corporation: {
      _id: "corp-1",
      sequentialId: 7,
      name: "Alder Works",
    },
    ceo: { name: "Jane Doe" },
    margins: null,
    financials: null,
    market: null,
    plantsEnabled: true,
    isCeo: true,
    isOperationsOfficer: false,
    labourEnabled: true,
    labourFullEnabled: false,
    prospectingEnabled: true,
  };
}

describe("sectorPageReducer HYDRATE_PAYLOAD", () => {
  it("hydrates payload fields synchronously and clears loading/error state", () => {
    const initial = sectorPageReducer(
      {
        sector: null,
        corporation: null,
        ceo: null,
        margins: null,
        financials: null,
        financialVisibility: { hidden: false, reason: "visible" },
        market: null,
        commodities: null,
        pricing: null,
        capital: null,
        plants: null,
        plantsEnabled: false,
        isCeo: false,
        isOperationsOfficer: false,
        parentDirection: null,
        labourEnabled: false,
        labourFullEnabled: false,
        prospectingEnabled: false,
        strategy: null,
        loading: true,
        error: "stale error",
        growthUpdating: false,
        growthMessage: "",
        strategyUpdating: false,
        cancelTransitionLoading: false,
        abandonConfirm: false,
        abandoning: false,
        attackInfo: null,
        attacking: false,
        attackMsg: "",
        attackError: "",
        splitting: false,
        splitMsg: "",
        splitError: "",
        policyDraft: 0,
        policySaving: false,
        policyMessage: "",
        wageDraft: 1,
        wageSaving: false,
        wageMessage: "",
        wageError: false,
        nameDraft: "",
        nameSaving: false,
        nameMessage: "",
        stateResources: null,
        extractionProspectingContext: null,
        extractionCapacity: null,
        extractionOpportunities: null,
        forexEnabled: false,
        exchangeRates: {},
        forSaleInfo: null,
        listingForSale: false,
        unlistingForSale: false,
        buyingSector: false,
        forSaleMessage: null,
      },
      { type: "HYDRATE_PAYLOAD", payload: makePayload() }
    );

    expect(initial.loading).toBe(false);
    expect(initial.error).toBe("");
    expect(initial.sector?._id).toBe("sector-1");
    expect(initial.corporation?.name).toBe("Alder Works");
    expect(initial.nameDraft).toBe("Bay Plant");
    expect(initial.policyDraft).toBe(10);
    expect(initial.wageDraft).toBe(1.2);
    expect(initial.plantsEnabled).toBe(true);
    expect(initial.isCeo).toBe(true);
    expect(initial.labourEnabled).toBe(true);
    expect(initial.prospectingEnabled).toBe(true);
  });
});
