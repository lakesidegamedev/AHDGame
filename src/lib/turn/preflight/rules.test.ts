import { describe, expect, it } from "vitest";
import { formatTurnPreflightBlocked } from "./blockedError";
import {
  BOND_MATURITY_WAVE_WARN_THRESHOLD,
  evaluateTurnPreflight,
  type PreflightCentralBank,
} from "./rules";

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
    turn: 60,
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

  it("blocks when the latest funded producer turn was frozen but never settled", () => {
    const findings = evaluate({
      lastProducerTurn: { turn: 59, status: "frozen" },
    });
    expect(findings).toEqual([
      expect.objectContaining({
        rule: "producer-turn-unsettled",
        severity: "block",
        subject: "producerEconomyTurns/59",
      }),
    ]);
    expect(findings[0]!.message).toContain("59");
    expect(findings[0]!.message).toContain("frozen");
  });

  it("allows a settled producer turn right up to the catch-up limit and blocks past it", () => {
    expect(
      evaluate({
        turn: 60,
        lastProducerTurn: { turn: 53, status: "settled" },
        maxCatchUpTurns: 6,
      })
    ).toEqual([]);

    const findings = evaluate({
      turn: 60,
      lastProducerTurn: { turn: 52, status: "settled" },
      maxCatchUpTurns: 6,
    });
    expect(findings).toEqual([
      expect.objectContaining({
        rule: "producer-turn-gap-too-wide",
        severity: "block",
        subject: "producerEconomyTurns/52",
      }),
    ]);
  });

  it("blocks when the stored opening marker is past the catch-up limit with no settled turns", () => {
    const findings = evaluate({
      turn: 60,
      lastProducerTurn: null,
      storedOpeningTurn: 50,
      maxCatchUpTurns: 6,
    });
    expect(findings).toEqual([
      expect.objectContaining({
        rule: "producer-turn-gap-too-wide",
        severity: "block",
        subject: "gameState/producerOpening",
      }),
    ]);
  });

  it("blocks invalid producer wallet cash and missing wallet currency rates", () => {
    const findings = evaluate({
      producerWallets: [
        { id: "w-neg", currency: "USD", cash: -1 },
        { id: "w-nan", currency: "USD", cash: Number.NaN },
        { id: "w-fx", currency: "ZZX", cash: 10 },
        { id: "w-ok", currency: "USD", cash: 0 },
      ],
    });
    expect(findings).toEqual([
      expect.objectContaining({
        rule: "producer-wallet-invalid-cash",
        severity: "block",
        subject: "producerEconomyAccounts/w-neg",
      }),
      expect.objectContaining({
        rule: "producer-wallet-invalid-cash",
        severity: "block",
        subject: "producerEconomyAccounts/w-nan",
      }),
      expect.objectContaining({
        rule: "producer-wallet-currency-no-rate",
        severity: "block",
        subject: "producerEconomyAccounts/w-fx",
      }),
    ]);
  });

  it("allows negative corporation cash but blocks missing currency, non-finite cash and unrated currency", () => {
    const findings = evaluate({
      corporations: [
        { id: "corp-debt", countryId: "US", liquidCurrencyCode: "USD", liquidCapital: -250 },
        { id: "corp-nocurr", countryId: "US", liquidCurrencyCode: null, liquidCapital: 10 },
        { id: "corp-nan", countryId: "US", liquidCurrencyCode: "USD", liquidCapital: Number.NaN },
        { id: "corp-fx", countryId: "US", liquidCurrencyCode: "ZZX", liquidCapital: 10 },
        { id: "corp-by", countryId: "BY", liquidCurrencyCode: "USD", liquidCapital: 10 },
      ],
    });
    expect(findings).toEqual([
      expect.objectContaining({
        rule: "corporation-invalid-cash",
        severity: "block",
        subject: "corporations/corp-nocurr",
      }),
      expect.objectContaining({
        rule: "corporation-invalid-cash",
        severity: "block",
        subject: "corporations/corp-nan",
      }),
      expect.objectContaining({
        rule: "corporation-currency-no-rate",
        severity: "block",
        subject: "corporations/corp-fx",
      }),
      expect.objectContaining({
        rule: "corporation-country-not-in-world",
        severity: "warn",
        subject: "corporations/corp-by",
      }),
    ]);
  });

  it("warns only when unpaid maturing bonds exceed the wave threshold", () => {
    expect(evaluate({ dueBondCount: BOND_MATURITY_WAVE_WARN_THRESHOLD })).toEqual([]);
    expect(evaluate({ dueBondCount: BOND_MATURITY_WAVE_WARN_THRESHOLD + 1 })).toEqual([
      expect.objectContaining({
        rule: "bond-maturity-wave-large",
        severity: "warn",
        subject: "bonds",
      }),
    ]);
  });
});

describe("formatTurnPreflightBlocked", () => {
  it("caps displayed blockers and notes how many more exist", () => {
    const findings = Array.from({ length: 11 }, (_, idx) => ({
      rule: "test-rule",
      severity: "block" as const,
      subject: `item/${idx}`,
      message: `Issue ${idx}.`,
    }));
    const message = formatTurnPreflightBlocked(60, findings);
    expect(message).toContain("11 record(s) would break the turn");
    expect(message).toContain("Issue 7.");
    expect(message).not.toContain("Issue 8.");
    expect(message).toContain("(+3 more)");
  });
});
