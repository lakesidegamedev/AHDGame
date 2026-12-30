import { describe, expect, it } from "vitest";
import { evaluateTurnPreflight, type PreflightCentralBank } from "./rules";

const rates = new Map<string, number>([
  ["USD", 1],
  ["EUR", 1.1],
]);
const countryCurrency = new Map<string, string>([
  ["US", "USD"],
  ["DE", "EUR"],
]);

function bank(overrides: Partial<PreflightCentralBank> = {}): PreflightCentralBank {
  return { id: "bank-1", countryId: "US", externalBroadMoney: 500, ...overrides };
}

function evaluate(overrides: Partial<Parameters<typeof evaluateTurnPreflight>[0]> = {}) {
  return evaluateTurnPreflight({
    fundedTurn: true,
    countryCurrency,
    rates,
    centralBanks: [bank()],
    ...overrides,
  });
}

describe("evaluateTurnPreflight", () => {
  it("returns nothing for a healthy funded world", () => {
    expect(evaluate()).toEqual([]);
  });

  it("blocks when a bank holds money for a country this world does not have", () => {
    const findings = evaluate({
      centralBanks: [bank({ id: "mx-orphan", countryId: "MX", externalBroadMoney: 12000 })],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: "central-bank-country-not-in-world",
      severity: "block",
      subject: "centralBanks/mx-orphan",
    });
    expect(findings[0]!.message).toContain("MX");
    expect(findings[0]!.message).toContain("12000");
  });

  it("only warns about an empty bank for a country this world does not have", () => {
    const findings = evaluate({
      centralBanks: [bank({ id: "mx-orphan", countryId: "MX", externalBroadMoney: 0 })],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]!.severity).toBe("warn");
  });

  it("does not block a non-funded turn on a bank for a country this world does not have", () => {
    const findings = evaluate({
      fundedTurn: false,
      centralBanks: [bank({ id: "mx-orphan", countryId: "MX", externalBroadMoney: 12000 })],
    });
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.every((finding) => finding.severity === "warn")).toBe(true);
  });

  it("blocks when a bank holds a currency with no observed rate", () => {
    const findings = evaluate({
      rates: new Map<string, number>([["USD", 1]]),
      centralBanks: [bank({ id: "de-bank", countryId: "DE", externalBroadMoney: 900 })],
    });
    const noRate = findings.find((finding) => finding.rule === "central-bank-currency-no-rate");
    expect(noRate).toMatchObject({
      severity: "block",
      subject: "centralBanks/de-bank",
    });
    expect(noRate!.message).toContain("EUR");
  });

  it("blocks every federal budget country whose currency has no observed rate", () => {
    const findings = evaluate({
      rates: new Map<string, number>([["USD", 1]]),
      centralBanks: [],
    });
    expect(findings).toEqual([
      expect.objectContaining({
        rule: "budget-country-currency-no-rate",
        severity: "block",
        subject: "federalBudget/DE",
      }),
    ]);
    expect(findings[0]!.message).toContain("DE");
    expect(findings[0]!.message).toContain("EUR");
  });

  it("treats zero, negative and non-finite rates as no observed rate", () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const findings = evaluate({ rates: new Map<string, number>([["USD", bad]]) });
      expect(
        findings.some(
          (finding) =>
            finding.rule === "budget-country-currency-no-rate" &&
            finding.subject === "federalBudget/US"
        )
      ).toBe(true);
    }
  });

  it("warns when a bank holds money but names no country", () => {
    const findings = evaluate({
      centralBanks: [bank({ id: "no-country", countryId: null, externalBroadMoney: 50 })],
    });
    expect(findings).toEqual([
      expect.objectContaining({
        rule: "central-bank-no-country",
        severity: "warn",
        subject: "centralBanks/no-country",
      }),
    ]);
  });

  it("stays quiet about an empty bank that names no country", () => {
    expect(
      evaluate({ centralBanks: [bank({ id: "empty", countryId: null, externalBroadMoney: 0 })] })
    ).toEqual([]);
  });
});
