import { describe, expect, it } from "vitest";
import type { ClientSession, Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { bookRegionalLawDemand } from "./regionalEnactmentBudget";
import { regionalStateBudgetCategory } from "./rules/regionalBudgetCategory";
import type { ResetLawProgramDocument } from "./program";

describe("bookRegionalLawDemand", () => {
  it("maps reset law families to real state budget categories", () => {
    expect(regionalStateBudgetCategory("L10")).toBe("education");
    expect(regionalStateBudgetCategory("L18")).toBe("healthcare");
    expect(regionalStateBudgetCategory("L25")).toBe("transportation");
    expect(regionalStateBudgetCategory("L34")).toBe("publicSafety");
    expect(regionalStateBudgetCategory("L22")).toBe("welfareAndHousing");
    expect(regionalStateBudgetCategory("L64")).toBe("welfareAndHousing");
    expect(regionalStateBudgetCategory("L67")).toBe("pensionsAndBenefits");
    expect(regionalStateBudgetCategory("L30")).toBe("environmentAndEnergy");
    expect(regionalStateBudgetCategory("L63")).toBe("environmentAndEnergy");
    expect(regionalStateBudgetCategory("L58")).toBe("other");
  });

  it("books US state v2 spending changes under real categories instead of resetLegislation", async () => {
    const db = createMockDb();
    db.collection("stateBudgets").findOne.mockResolvedValue({
      _id: "CA",
      countryId: "US",
      authorizedSpending: { total: 100_000, byCategory: {} },
      regionalProgramSettlements: {},
    });
    db.collection("stateBudgets").updateOne.mockResolvedValue({ matchedCount: 1 });

    const programs = [
      {
        _id: "w:US:CA:L10",
        worldId: "w",
        country: "US",
        scope: "regional",
        regionId: "CA",
        familyId: "L10",
        choice: "far_right",
        annualAgencyAllocation: 400,
      },
      {
        _id: "w:US:CA:L63",
        worldId: "w",
        country: "US",
        scope: "regional",
        regionId: "CA",
        familyId: "L63",
        choice: "far_left",
        annualAgencyAllocation: 900,
      },
    ] as unknown as ResetLawProgramDocument[];

    await bookRegionalLawDemand(db as unknown as Db, {
      country: "US",
      regionId: "CA",
      delta: -200,
      programs,
      categoryDeltas: {
        education: -500,
        environmentAndEnergy: 300,
      },
      session: {} as ClientSession,
    });

    const update = db.collectionMocks.stateBudgets!.updateOne.mock.calls[0]![1] as {
      $inc: Record<string, number>;
      $set: { regionalProgramSettlements: Record<string, { budgetCategory?: string }> };
    };
    expect(update.$inc["spending.total"]).toBe(-200);
    expect(update.$inc["spending.byCategory.education"]).toBe(-500);
    expect(update.$inc["spending.byCategory.environmentAndEnergy"]).toBe(300);
    expect(update.$inc["authorizedSpending.byCategory.education"]).toBe(-500);
    expect(update.$inc["authorizedSpending.byCategory.environmentAndEnergy"]).toBe(300);
    expect(update.$inc["spending.byCategory.resetLegislation"]).toBeUndefined();
    expect(update.$set.regionalProgramSettlements["w:US:CA:L10"]!.budgetCategory).toBe("education");
    expect(update.$set.regionalProgramSettlements["w:US:CA:L63"]!.budgetCategory).toBe(
      "environmentAndEnergy"
    );
  });
});
