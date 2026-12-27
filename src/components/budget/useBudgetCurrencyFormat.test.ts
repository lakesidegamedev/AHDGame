import { describe, expect, it } from "vitest";
import { resolveBudgetDisplayConversion } from "./useBudgetCurrencyFormat";

const RATES = {
  USD: 1,
  EUR: 0.92,
  IRR: 42_000,
  RUB: 92.5,
  UAH: 41.5,
};

describe("resolveBudgetDisplayConversion", () => {
  it("converts IRR budget amounts into Base (internal) units", () => {
    const res = resolveBudgetDisplayConversion({
      nativeCurrencyCode: "IRR",
      displayCurrencyPreference: "internal",
      homeCurrency: "USD",
      forexEnabled: true,
      forexRates: RATES,
      baseRates: null,
      preset: "2027-default",
      eurozoneEnabled: true,
    });
    expect(res.displaySymbol).toBe("₳");
    expect(res.displayCode).toBe("internal");
    expect(res.isConverted).toBe(true);
    expect(42_000_000_000 * res.scaleFactor).toBeCloseTo(1_000_000, 4);
  });

  it("converts IRR budget amounts into a pinned display currency (USD)", () => {
    const res = resolveBudgetDisplayConversion({
      nativeCurrencyCode: "IRR",
      displayCurrencyPreference: "USD",
      homeCurrency: "EUR",
      forexEnabled: true,
      forexRates: RATES,
      baseRates: null,
      preset: "2027-default",
      eurozoneEnabled: true,
    });
    expect(res.displaySymbol).toBe("$");
    expect(res.displayCode).toBe("USD");
    expect(res.isConverted).toBe(true);
    expect(42_000_000 * res.scaleFactor).toBeCloseTo(1_000, 4);
  });

  it("converts RUB budget amounts into home currency EUR", () => {
    const res = resolveBudgetDisplayConversion({
      nativeCurrencyCode: "RUB",
      displayCurrencyPreference: "home",
      homeCurrency: "EUR",
      forexEnabled: true,
      forexRates: RATES,
      baseRates: null,
      preset: "2027-default",
      eurozoneEnabled: true,
    });
    expect(res.displaySymbol).toBe("€");
    expect(res.displayCode).toBe("EUR");
    expect(res.isConverted).toBe(true);
    expect(92_500 * res.scaleFactor).toBeCloseTo(920, 4);
  });

  it("keeps the budget native currency unchanged when preference is local", () => {
    const res = resolveBudgetDisplayConversion({
      nativeCurrencyCode: "IRR",
      displayCurrencyPreference: "local",
      homeCurrency: "USD",
      forexEnabled: true,
      forexRates: RATES,
      baseRates: null,
      preset: "2027-default",
      eurozoneEnabled: true,
    });
    expect(res.scaleFactor).toBe(1);
    expect(res.displayCode).toBe("IRR");
    expect(res.isConverted).toBe(false);
  });

  it("falls back to baseRates when live forexRates lack the budget currency", () => {
    const res = resolveBudgetDisplayConversion({
      nativeCurrencyCode: "UAH",
      displayCurrencyPreference: "internal",
      homeCurrency: "USD",
      forexEnabled: true,
      forexRates: { USD: 1 },
      baseRates: { UAH: 41.5 },
      preset: "2027-default",
      eurozoneEnabled: true,
    });
    expect(res.displaySymbol).toBe("₳");
    expect(res.isConverted).toBe(true);
    expect(41_500 * res.scaleFactor).toBeCloseTo(1_000, 4);
  });

  it("keeps native currency instead of relabeling 1:1 when rates are unavailable", () => {
    const res = resolveBudgetDisplayConversion({
      nativeCurrencyCode: "IRR",
      displayCurrencyPreference: "internal",
      homeCurrency: "USD",
      forexEnabled: true,
      forexRates: { USD: 1 },
      baseRates: null,
      preset: "2027-default",
      eurozoneEnabled: true,
    });
    expect(res.scaleFactor).toBe(1);
    expect(res.displayCode).toBe("IRR");
    expect(res.isConverted).toBe(false);
  });
});
