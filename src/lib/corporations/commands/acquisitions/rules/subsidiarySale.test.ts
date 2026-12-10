import { describe, expect, it } from "vitest";
import {
  estimateSubsidiarySaleProceeds,
  isEligiblePlayerBuyerCorp,
  isSellerInitiatedOffer,
  resolveBuyerSaleOutcome,
  subsidiarySaleBlock,
  wouldControlEdgeCreateCycle,
  type SubsidiarySaleFacts,
} from "./subsidiarySale";
import { subsidiaryAcquisitionBlock, type SubsidiaryAcquisitionFacts } from "./subsidiaryOutcome";

const VALID_SALE_FACTS: SubsidiarySaleFacts = {
  sellerStateOwned: false,
  sellerIsFormalizedSubsidiary: false,
  sellerSuspended: false,
  sellerCeoVacant: false,
  targetEqualsSeller: false,
  buyerEqualsSeller: false,
  buyerEqualsTarget: false,
  targetStateOwned: false,
  targetIsFormalizedSubsidiary: true,
  sellerControlsTarget: true,
  targetHasActiveGroupTransition: false,
  targetControlsOtherCorporations: false,
  buyerStateOwned: false,
  buyerIsPlayerRun: true,
  buyerIsFormalizedSubsidiary: false,
  buyerInSellersGroup: false,
  wouldCreateOwnershipCycle: false,
};

const VALID_SUBSIDIARY_FACTS: SubsidiaryAcquisitionFacts = {
  acquirerStateOwned: false,
  acquirerIsFormalizedSubsidiary: false,
  targetStateOwned: false,
  targetHasOtherControllingParent: true,
  targetIsFormalizedSubsidiary: true,
  targetControlsOtherCorporations: false,
  wouldCreateOwnershipCycle: false,
  ceoConflict: null,
  sellingParentAuthorized: true,
};

describe("subsidiary sale portable rules", () => {
  it("identifies seller-initiated offers only when both marker and seller id exist", () => {
    expect(isSellerInitiatedOffer({ initiatedBy: "seller", sellerCorporationId: "parent" })).toBe(
      true
    );
    expect(isSellerInitiatedOffer({ initiatedBy: "seller" })).toBe(false);
    expect(isSellerInitiatedOffer({ initiatedBy: "acquirer", sellerCorporationId: "parent" })).toBe(
      false
    );
    expect(isSellerInitiatedOffer({})).toBe(false);
  });

  it("allows only active player-run corporations as buyers", () => {
    expect(isEligiblePlayerBuyerCorp({ ceoType: "character", userId: "u1" })).toBe(true);
    expect(isEligiblePlayerBuyerCorp({ userId: "u1" })).toBe(true);
    expect(
      isEligiblePlayerBuyerCorp({ ceoType: "npp", caretakerCeo: { id: "c" }, userId: "u1" })
    ).toBe(true);

    expect(isEligiblePlayerBuyerCorp({ ceoType: "npp", userId: "u1" })).toBe(false);
    expect(isEligiblePlayerBuyerCorp({ ceoType: "imperial", userId: "u1" })).toBe(false);
    expect(
      isEligiblePlayerBuyerCorp({ ceoType: "character", userId: "000000000000000000000000" })
    ).toBe(false);
    expect(isEligiblePlayerBuyerCorp({ ceoType: "character", userId: null })).toBe(false);
    expect(
      isEligiblePlayerBuyerCorp({ ceoType: "character", userId: "u1", countryOwnerId: "US" })
    ).toBe(false);
    expect(
      isEligiblePlayerBuyerCorp({
        ceoType: "character",
        userId: "u1",
        ownershipState: "stateOwned",
      })
    ).toBe(false);
    expect(isEligiblePlayerBuyerCorp({ ceoType: "character", userId: "u1", suspended: true })).toBe(
      false
    );
    expect(isEligiblePlayerBuyerCorp({ ceoType: "character", userId: "u1", ceoVacant: true })).toBe(
      false
    );
  });

  it("permits a valid formalized subsidiary sale and blocks every invalid condition", () => {
    expect(subsidiarySaleBlock(VALID_SALE_FACTS)).toBeNull();

    const cases: Array<[Partial<SubsidiarySaleFacts>, number, RegExp]> = [
      [{ sellerStateOwned: true }, 403, /cannot sell/i],
      [{ sellerIsFormalizedSubsidiary: true }, 403, /cannot sell/i],
      [{ targetEqualsSeller: true }, 400, /distinct/i],
      [{ buyerEqualsSeller: true }, 400, /distinct/i],
      [{ buyerEqualsTarget: true }, 400, /distinct/i],
      [{ targetStateOwned: true }, 400, /state-owned/i],
      [{ targetIsFormalizedSubsidiary: false }, 400, /formalized/i],
      [{ sellerControlsTarget: false }, 403, /controlling parent/i],
      [{ targetHasActiveGroupTransition: true }, 409, /active group merger/i],
      [{ targetControlsOtherCorporations: true }, 400, /controls other/i],
      [{ buyerStateOwned: true }, 400, /state-owned/i],
      [{ buyerIsPlayerRun: false }, 400, /player-run/i],
      [{ buyerInSellersGroup: true }, 400, /own group/i],
      [{ buyerIsFormalizedSubsidiary: true }, 400, /formalized subsidiary/i],
      [{ wouldCreateOwnershipCycle: true }, 400, /circular ownership/i],
    ];

    for (const [override, status, pattern] of cases) {
      const result = subsidiarySaleBlock({ ...VALID_SALE_FACTS, ...override });
      expect(result).not.toBeNull();
      expect(result?.status).toBe(status);
      expect(result?.error).toMatch(pattern);
    }
  });

  it("reconciles parent proceeds plus minority payout to the exact total sale price", () => {
    for (const [priceAnchor, parentOwnershipPct] of [
      [10_000_000, 100],
      [10_000_000, 75],
      [12_345_679, 51.3],
      [999, 66.67],
      [0, 100],
    ] as const) {
      const breakdown = estimateSubsidiarySaleProceeds({ priceAnchor, parentOwnershipPct });
      expect(breakdown.parentProceedsAnchor + breakdown.minorityPayoutAnchor).toBe(
        breakdown.totalPriceAnchor
      );
      expect(breakdown.parentProceedsAnchor).toBeGreaterThanOrEqual(0);
      expect(breakdown.minorityPayoutAnchor).toBeGreaterThanOrEqual(0);
    }
    expect(
      estimateSubsidiarySaleProceeds({ priceAnchor: 1_000_000, parentOwnershipPct: 100 })
    ).toEqual({
      totalPriceAnchor: 1_000_000,
      parentProceedsAnchor: 1_000_000,
      minorityPayoutAnchor: 0,
    });
  });

  it("defaults buyer outcome to subsidiary and respects explicit merge", () => {
    expect(resolveBuyerSaleOutcome(undefined)).toBe("subsidiary");
    expect(resolveBuyerSaleOutcome("subsidiary")).toBe("subsidiary");
    expect(resolveBuyerSaleOutcome("merge")).toBe("merge");
  });

  it("allows parent-authorized subsidiary handover while keeping buyer constraints intact", () => {
    expect(subsidiaryAcquisitionBlock(VALID_SUBSIDIARY_FACTS)).toBeNull();
    expect(
      subsidiaryAcquisitionBlock({ ...VALID_SUBSIDIARY_FACTS, sellingParentAuthorized: false })
    ).not.toBeNull();
    expect(
      subsidiaryAcquisitionBlock({ ...VALID_SUBSIDIARY_FACTS, ceoConflict: "sibling" })?.error
    ).toMatch(/already operates another/i);
    expect(
      subsidiaryAcquisitionBlock({
        ...VALID_SUBSIDIARY_FACTS,
        acquirerIsFormalizedSubsidiary: true,
      })?.status
    ).toBe(403);
  });

  it("detects direct and transitive control cycles", () => {
    const parents = new Map<string, { corporationId: string }>([
      ["child", { corporationId: "parent" }],
      ["grandchild", { corporationId: "child" }],
    ]);
    expect(wouldControlEdgeCreateCycle("parent", "parent", parents)).toBe(true);
    expect(wouldControlEdgeCreateCycle("grandchild", "parent", parents)).toBe(true);
    expect(wouldControlEdgeCreateCycle("parent", "independent", parents)).toBe(false);
  });
});
