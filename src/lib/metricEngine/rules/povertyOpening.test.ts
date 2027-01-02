import { describe, expect, it } from "vitest";
import { openingLawReferences } from "@/lib/resetLegislation/openingLaw";
import { openingPovertyPrograms } from "./povertyOpening";
import { povertyDeliveredPressure, type PovertyProgram } from "./poverty";

describe("unreplaced opening poverty laws", () => {
  const reference = openingLawReferences.find(
    (row) => row.country === "US" && row.scope === "national" && row.familyId === "L02"
  )!;
  const board = {
    countryId: "US" as const,
    scope: "national" as const,
    sourceTurn: 1,
    references: { L02: reference },
  };
  const account = { _id: "account", countryId: "US", familyAnnualDemand: { L02: 100 } };

  it("keeps opening social insurance responsive to paid funding without a newly passed bill", () => {
    const programs = openingPovertyPrograms({
      worldId: "world",
      boards: [board],
      accounts: [account],
      replacements: [],
    });
    expect(programs).toHaveLength(1);
    expect(programs[0]!.familyId).toBe("L02");
    const pressure = (factor: number) =>
      povertyDeliveredPressure(
        programs,
        new Map([[programs[0]!._id, { implementationFactor: factor, lastSettledTurn: 10 }]]),
        10
      );
    expect(pressure(0)).toBe(0);
    expect(pressure(1)).toBeGreaterThan(0);
    expect(pressure(0.5)).toBeCloseTo(pressure(1) / 2);
  });

  it("suppresses the opening family even when its replacement provides no effects", () => {
    const replacement: PovertyProgram = {
      _id: "replacement",
      country: "US",
      scope: "national",
      familyId: "L02",
      effectiveTurn: 2,
      fundingAccountId: "account",
      choice: "leave_to_states",
      primaryMetricEffects: [],
    };
    expect(
      openingPovertyPrograms({
        worldId: "world",
        boards: [board],
        accounts: [account],
        replacements: [replacement],
      })
    ).toEqual([]);
  });

  it("apportions regional opening relief to its actual source-law settlements", () => {
    const programs = openingPovertyPrograms({
      worldId: "world",
      boards: [
        {
          ...board,
          scope: "regional",
          regionId: "CA",
          references: {
            L02: {
              ...reference,
              scope: "regional",
              sourceComponents: [
                { ...reference.sourceComponents[0]!, sourceId: "source-a", annualBooked: 75 },
                { ...reference.sourceComponents[0]!, sourceId: "source-b", annualBooked: 25 },
              ],
            },
          },
        },
      ],
      accounts: [],
      replacements: [],
    });
    expect(programs).toHaveLength(2);
    expect(programs.map((program) => program.settlementLawId)).toEqual(["source-a", "source-b"]);
    const [a, b] = programs;
    expect(a!.primaryMetricEffects[0]!.favorableNormalizedPoints).toBeCloseTo(
      b!.primaryMetricEffects[0]!.favorableNormalizedPoints * 3
    );
    expect(programs.every((program) => program.regionId === "CA")).toBe(true);
  });

  it("emits baseline opening programs for unmapped/modeled regional families so far_right laws produce negative net pressure", async () => {
    const { netMetricLawPressureByFamily } = await import("@/lib/resetMetrics/rules/lawDelivery");
    const { resetLawFamilyById } = await import("@/lib/resetLegislation/catalog");
    const { familyMetricEffects } =
      await import("@/lib/resetLegislation/rules/familyMetricEffects");
    const regionalBoard = {
      countryId: "US" as const,
      scope: "regional" as const,
      regionId: "TX",
      sourceTurn: 1,
      references: {
        L10: {
          key: "US:regional:L10",
          country: "US" as const,
          scope: "regional" as const,
          familyId: "L10",
          status: "modeled-unmapped",
          currentLaw: "2027-default: no mapped seed law for L10",
          legalNote: "Modeled baseline",
          sourceComponents: [],
        },
      },
    };
    const opening = openingPovertyPrograms({
      worldId: "world",
      boards: [regionalBoard],
      accounts: [],
      replacements: [],
      familyIds: ["L10"],
    });
    expect(opening).toHaveLength(1);
    expect(opening[0]!.choice).toBe("center");
    expect(opening[0]!.openingAnnualBooked).toBe(0);

    // Unreplaced regional opening stays at exact equilibrium (0 net pressure).
    expect(netMetricLawPressureByFamily(opening, opening, new Map(), 5)).toEqual({});

    // Replacing with far_right produces negative pressure on metric 11 and positive on metric 12.
    const l10 = resetLawFamilyById("L10")!;
    const farRightProgram: PovertyProgram = {
      _id: "world:US:TX:L10",
      country: "US",
      scope: "regional",
      regionId: "TX",
      familyId: "L10",
      fundingAccountId: "regional_budget",
      effectiveTurn: 5,
      choice: "far_right",
      primaryMetricEffects: familyMetricEffects(l10, "far_right")!,
    };
    const settlements = new Map([
      [farRightProgram._id, { implementationFactor: 1, lastSettledTurn: 5 }],
    ]);
    const net = netMetricLawPressureByFamily([farRightProgram], opening, settlements, 5);
    expect(net.L10!["11"]).toBeLessThan(0);
    expect(net.L10!["12"]).toBeGreaterThan(0);
  });
});
