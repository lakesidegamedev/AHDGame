import { expect, it } from "vitest";
import { groupManagementSchema } from "./managementSchema";
it("accepts the supply objective for a subsidiary mandate", () => {
  expect(
    groupManagementSchema.safeParse({
      action: "direction",
      memberId: "123456789012345678901234",
      objective: "supply",
      regions: [],
      allowInvestment: true,
    }).success
  ).toBe(true);
});
it("accepts optional boolean primary-only mandates and rejects non-booleans", () => {
  const command = {
    action: "direction",
    memberId: "123456789012345678901234",
    objective: "balanced",
    regions: [],
    allowInvestment: true,
  };
  for (const primaryIndustryOnly of [undefined, false, true])
    expect(groupManagementSchema.safeParse({ ...command, primaryIndustryOnly }).success).toBe(true);
  for (const primaryIndustryOnly of ["true", 1, null, []])
    expect(groupManagementSchema.safeParse({ ...command, primaryIndustryOnly }).success).toBe(
      false
    );
});
it("accepts 0% through 100% free transfers and rejects malformed or out-of-band inputs", () => {
  for (const discount of [0, 0.025, 0.1, 0.35, 0.5, 0.75, 1])
    expect(groupManagementSchema.safeParse({ action: "discount", discount }).success).toBe(true);
  for (const discount of [-0.01, 1.0001, NaN, Infinity, "0.1", null, undefined])
    expect(groupManagementSchema.safeParse({ action: "discount", discount }).success).toBe(false);
  expect(
    groupManagementSchema.safeParse({ action: "discount", discount: 0.1, memberId: "other" })
      .success
  ).toBe(false);
});
it("validates unified mandate, bulkMandate, and ceoPayRespond commands", () => {
  const memberId = "123456789012345678901234";
  expect(
    groupManagementSchema.safeParse({
      action: "mandate",
      memberId,
      direction: {
        objective: "profit",
        regions: [],
        allowInvestment: false,
        primaryIndustryOnly: true,
      },
      operatorPolicy: {
        actions: { found: "never", pricing: "allow", treasury: "allow", equity: "never" },
        ceoPayAutoAcceptShare: 0.1,
      },
      dividendFloorPct: 40,
    }).success
  ).toBe(true);
  expect(
    groupManagementSchema.safeParse({
      action: "mandate",
      memberId,
      clearDirection: true,
      operatorPolicy: null,
    }).success
  ).toBe(true);
  expect(
    groupManagementSchema.safeParse({
      action: "bulkMandate",
      memberIds: [memberId],
      direction: { objective: "expansion", regions: [], allowInvestment: true },
    }).success
  ).toBe(true);
  expect(
    groupManagementSchema.safeParse({
      action: "ceoPayRespond",
      memberId,
      decision: "counter",
    }).success
  ).toBe(false);
  expect(
    groupManagementSchema.safeParse({
      action: "ceoPayRespond",
      memberId,
      decision: "counter",
      counterSalary: 5000,
    }).success
  ).toBe(true);
});

it("enforces per-kind KPI target bounds", () => {
  const memberId = "123456789012345678901234";
  const make = (kind: "margin" | "growth" | "dividends" | "stability", targetValue: number) =>
    groupManagementSchema.safeParse({
      action: "mandate",
      memberId,
      direction: {
        objective: "profit",
        regions: [],
        allowInvestment: true,
        kpi: { kind, targetValue, durationTurns: 24 },
      },
    }).success;

  expect(make("margin", 25)).toBe(true);
  expect(make("margin", 100)).toBe(true);
  expect(make("margin", 101)).toBe(false);
  expect(make("margin", 500)).toBe(false);
  expect(make("dividends", 50)).toBe(true);
  expect(make("dividends", 101)).toBe(false);
  expect(make("stability", 250)).toBe(true);
  expect(make("stability", 301)).toBe(false);
  expect(make("growth", 0)).toBe(false);
  expect(make("growth", 1)).toBe(true);
  expect(make("growth", 500)).toBe(true);
  expect(make("growth", 501)).toBe(false);
});
