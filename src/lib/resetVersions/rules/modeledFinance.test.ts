import { describe, expect, it } from "vitest";
import { openingLawReferences } from "@/lib/resetLegislation/openingLaw";
import { resetLawFamilyById } from "@/lib/resetLegislation/catalog";
import profiles from "@/lib/resetLegislation/provisionalBalanceProfiles.json";
import { buildReviewedOptionCatalog } from "@/lib/resetLegislation/rules/reviewCatalog";
import { regionalOpeningBoardPayload } from "@/lib/resetFinance/rules/regionalOpeningBoard";
import { regionalOpeningServiceClaims } from "@/lib/resetFinance/rules/regionalServiceClaims";
import { buildModeledFiscalOpening } from "./modeledFinance";

describe("buildModeledFiscalOpening regional opening boards", () => {
  const spendingByCategory = {
    education: 35_000_000_000,
    healthcare: 25_000_000_000,
    transportation: 15_000_000_000,
    publicSafety: 12_000_000_000,
    other: 13_000_000_000,
  };
  const totalSpending = Object.values(spendingByCategory).reduce((s, n) => s + n, 0);

  it("gives regional law families real proportional allocations that reconcile with existingServicesByCategory", () => {
    const result = buildModeledFiscalOpening({
      worldId: "world-2027",
      turn: 1,
      preset: "2027-default",
      year: 2027,
      references: openingLawReferences,
      countries: [
        {
          country: "US",
          operating: 5_000_000_000_000,
          grants: 500_000_000_000,
          sources: [],
          regions: [
            {
              id: "TX",
              spending: totalSpending,
              spendingByCategory,
            },
          ],
        },
      ],
    });

    const regionalFiscal = result.regional.find((board) => board._id === "US:TX")!;
    expect(regionalFiscal.familyOwned).toBeGreaterThan(0);
    expect(regionalFiscal.allocatedClaims.length).toBeGreaterThan(40);
    expect(regionalFiscal.familyOwned + regionalFiscal.otherExistingServices).toBeCloseTo(
      totalSpending,
      2
    );
    expect(() => regionalOpeningBoardPayload([regionalFiscal])).not.toThrow();

    // Opening service claims (remaining baseline + unreplaced family claims) conserve 100% of spending.
    const claims = regionalOpeningServiceClaims(regionalFiscal);
    expect(claims.reduce((s, c) => s + c.authorizedCost, 0)).toBeCloseTo(totalSpending, 2);

    // Enacting a conservative far_right state law produces a genuine spending cut (negative delta).
    const lawBoard = result.laws.find((board) => board._id === "US:TX")!;
    const l10Ref = lawBoard.references.L10!;
    expect(l10Ref.status).toBe("modeled-game-seed");
    expect(l10Ref.sourceComponents).toHaveLength(1);
    expect(l10Ref.sourceComponents[0]!.annualBooked).toBeGreaterThan(0);

    const family = resetLawFamilyById("L10")!;
    const profile = profiles.find((p) => p.familyId === "L10")!;
    const options = buildReviewedOptionCatalog({
      family,
      reference: l10Ref,
      profile,
      country: "US",
      scope: "regional",
      year: 2027,
      jurisdictionGdp: 2_500_000_000_000,
      fundingAccountId: "regional_budget",
      legalAuthorityId: "US:regional:L10",
      serviceDelivererId: "US:TX:regional_services",
    });
    const farRight = options.find((o) => o.option.choice === "far_right")!;
    const farLeft = options.find((o) => o.option.choice === "far_left")!;
    expect(farRight.annualAllocationDelta).toBeLessThan(0);
    expect(farLeft.annualAllocationDelta).toBeGreaterThan(0);

    // Superseding L10's source claim removes it from opening service claims.
    const afterSupersede = regionalOpeningServiceClaims(
      regionalFiscal,
      new Set([l10Ref.sourceComponents[0]!.sourceId])
    );
    expect(afterSupersede.reduce((s, c) => s + c.authorizedCost, 0)).toBeCloseTo(
      totalSpending - l10Ref.sourceComponents[0]!.annualBooked,
      2
    );
  });
});
