import { describe, it, expect } from "vitest";
import { proposeBillSchema, stateBillProvisionSchema } from "./congress";

const base = { title: "T", summary: "S", chamber: "house" as const };

describe("proposeBillSchema — custom category", () => {
  it("accepts a custom bill with no provisions", () => {
    const r = proposeBillSchema.safeParse({ ...base, category: "custom", provisions: [] });
    expect(r.success).toBe(true);
  });

  it("preserves a long Unicode custom message with paragraphs as plain text", () => {
    const summary = "友好と協力\n\n".repeat(1000);
    const result = proposeBillSchema.parse({
      ...base,
      summary,
      category: "custom",
      provisions: [],
    });
    expect(result.summary).toBe(summary);
    expect(result.provisions).toEqual([]);
  });

  it("accepts funding only as the sole plan on an appropriations bill", () => {
    const filing = {
      ...base,
      category: "appropriations",
      provisions: [],
      supplyPlan: {
        kind: "annual",
        periodStart: 49,
        lines: [{ programId: "health", percent: 125 }],
      },
    };
    expect(proposeBillSchema.safeParse(filing).success).toBe(true);
    expect(proposeBillSchema.safeParse({ ...filing, category: "custom" }).success).toBe(false);
    expect(proposeBillSchema.safeParse({ ...filing, supplyPlan: undefined }).success).toBe(false);
    expect(
      proposeBillSchema.safeParse({
        ...filing,
        provisions: [{ legislationTypeId: "health", effectDirection: 1 }],
      }).success
    ).toBe(false);
    expect(
      proposeBillSchema.safeParse({
        ...filing,
        supplyPlan: {
          ...filing.supplyPlan,
          lines: [{ programId: "health", percent: 125, title: "Misleading label" }],
        },
      }).success
    ).toBe(false);
    expect(
      proposeBillSchema.safeParse({
        ...filing,
        supplyPlan: {
          kind: "omnibus",
          durationYears: 4,
          periodStart: 40,
          escalation: { mode: "economic" },
          lines: [{ programId: "health", percent: 150 }],
        },
      }).success
    ).toBe(true);
    expect(
      proposeBillSchema.safeParse({
        ...filing,
        supplyPlan: {
          kind: "omnibus",
          durationYears: 4,
          periodStart: 40,
          escalation: { mode: "preset", annualPercent: 5 },
          lines: [],
        },
      }).success
    ).toBe(true);
    expect(
      proposeBillSchema.safeParse({
        ...filing,
        supplyPlan: {
          kind: "omnibus",
          durationYears: 4,
          periodStart: 40,
          escalation: { mode: "preset", annualPercent: 0 },
          lines: [],
        },
      }).success
    ).toBe(false);
  });

  it("rejects a non-custom bill with no provisions", () => {
    const r = proposeBillSchema.safeParse({ ...base, category: "economy", provisions: [] });
    expect(r.success).toBe(false);
  });

  it("still rejects more than MAX_PROVISIONS for a custom bill", () => {
    const policy = { legislationTypeId: "x", effectDirection: 0 };
    const r = proposeBillSchema.safeParse({
      ...base,
      category: "custom",
      provisions: [policy, policy, policy, policy],
    });
    expect(r.success).toBe(false);
  });

  it("does not accept a proposal-selected responsibility model", () => {
    const r = proposeBillSchema.safeParse({
      ...base,
      category: "economy",
      jurisdictionMode: "regional_discretion",
      provisions: [{ legislationTypeId: "x", effectDirection: 0 }],
    });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data).not.toHaveProperty("jurisdictionMode");
  });
});

describe("proposeBillSchema — central bank independence", () => {
  // #1250: the provision had a UI, a validator and an enactment path, but no
  // member of the body-schema union, so every bill carrying one was rejected by
  // the parser before any of that ran. Players read it as "the bill is bugged".
  it("accepts a bill whose only provision returns rate-setting to the government", () => {
    const r = proposeBillSchema.safeParse({
      ...base,
      category: "economy",
      provisions: [{ type: "central_bank_independence", action: "revoke" }],
    });
    expect(r.success).toBe(true);
  });

  it("accepts a grant alongside an ordinary policy provision", () => {
    const r = proposeBillSchema.safeParse({
      ...base,
      category: "economy",
      provisions: [
        { legislationTypeId: "x", effectDirection: 0 },
        { type: "central_bank_independence", action: "grant" },
      ],
    });
    expect(r.success).toBe(true);
  });

  it("rejects an action that is neither grant nor revoke", () => {
    const r = proposeBillSchema.safeParse({
      ...base,
      category: "economy",
      provisions: [{ type: "central_bank_independence", action: "abolish" }],
    });
    expect(r.success).toBe(false);
  });
});

describe("stateBillProvisionSchema — strict governor-queue provisions (audit S6)", () => {
  it("accepts a policy provision", () => {
    const r = stateBillProvisionSchema.safeParse({
      legislationTypeId: "min_wage",
      effectDirection: 1,
      policyOptionId: "opt-2",
    });
    expect(r.success).toBe(true);
  });

  it("accepts a tax-slider policy provision with proposedRate", () => {
    expect(
      stateBillProvisionSchema.safeParse({
        legislationTypeId: "us.tax.stateIncomeTax",
        effectDirection: 1,
        proposedRate: 7,
        policyOptionId: "rate:7",
      }).success
    ).toBe(true);
  });

  it("accepts subsidy and end_subsidy provisions", () => {
    expect(
      stateBillProvisionSchema.safeParse({
        type: "subsidy",
        scopeType: "economy_wide",
        domesticOnly: true,
      }).success
    ).toBe(true);
    expect(
      stateBillProvisionSchema.safeParse({ type: "end_subsidy", scopeType: "economy_wide" }).success
    ).toBe(true);
  });

  it("rejects national-only provision types (tariff, nationalize)", () => {
    expect(
      stateBillProvisionSchema.safeParse({
        type: "tariff",
        scopeType: "economy_wide",
        rate: 25,
      }).success
    ).toBe(false);
    expect(
      stateBillProvisionSchema.safeParse({
        type: "nationalize",
        targetCorporationId: "a".repeat(24),
      }).success
    ).toBe(false);
  });

  it("rejects unknown/garbage provisions and policy provisions missing required fields", () => {
    expect(
      stateBillProvisionSchema.safeParse({ type: "treasury_drain", amount: 1e12 }).success
    ).toBe(false);
    expect(stateBillProvisionSchema.safeParse({ legislationTypeId: "" }).success).toBe(false);
    expect(stateBillProvisionSchema.safeParse({ effectDirection: 1 }).success).toBe(false);
  });
});

describe("euro-adoption proposal schema", () => {
  it("accepts a standalone adoption provision and preserves its discriminant", () => {
    const result = proposeBillSchema.parse({
      ...base,
      category: "economy",
      provisions: [{ type: "euro_adoption" }],
    });
    expect(result.provisions).toEqual([{ type: "euro_adoption" }]);
  });
  it("does not admit the national currency decision through a state bill", () => {
    expect(stateBillProvisionSchema.safeParse({ type: "euro_adoption" }).success).toBe(false);
  });
});
