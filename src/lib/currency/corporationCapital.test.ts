import { describe, it, expect } from "vitest";
import type { CurrencyCode } from "@/lib/constants/currencies";
import {
  anchorToCorpCapital,
  anchorToCorpLiquidCapital,
  corpCapitalToAnchor,
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
  resolveCorpLiquidCurrencyCode,
  resolveSectorHostCurrencyCode,
} from "./corporationCapital";

describe("anchorToCorpCapital", () => {
  it("returns the amount unchanged for pre-forex corps (no liquidCurrencyCode)", () => {
    expect(anchorToCorpCapital(1000, undefined, 106)).toBe(1000);
    expect(anchorToCorpCapital(1000, null, 106)).toBe(1000);
  });

  it("multiplies by FX rate for USD (USD floats against ₳ under forex)", () => {
    expect(anchorToCorpCapital(1000, "USD", 0.8877)).toBe(887.7);
    expect(anchorToCorpCapital(1000, "USD", 1.0)).toBe(1000);
  });

  it("multiplies by FX rate for non-USD home currencies", () => {
    expect(anchorToCorpCapital(1000, "JPY", 106)).toBe(106_000);
    expect(anchorToCorpCapital(1000, "GBP", 0.75)).toBe(750);
  });

  it("refuses conversion when a named currency quote is invalid", () => {
    expect(() => anchorToCorpCapital(1000, "JPY", 0)).toThrow(/Exchange rate unavailable/);
    expect(() => anchorToCorpCapital(1000, "JPY", -5)).toThrow(/Exchange rate unavailable/);
    expect(() => anchorToCorpCapital(1000, "JPY", Number.NaN)).toThrow(/Exchange rate unavailable/);
  });
});

describe("corpCapitalToAnchor", () => {
  it("is the inverse of anchorToCorpCapital for non-USD corps", () => {
    const original = 41_400_000; // ₳
    const asLocal = anchorToCorpCapital(original, "JPY", 106);
    expect(corpCapitalToAnchor(asLocal, "JPY", 106)).toBeCloseTo(original);
  });

  it("is the inverse of anchorToCorpCapital for USD corps", () => {
    const original = 500_000; // ₳
    const asLocal = anchorToCorpCapital(original, "USD", 0.8877);
    expect(corpCapitalToAnchor(asLocal, "USD", 0.8877)).toBeCloseTo(original);
  });

  it("returns the amount unchanged for pre-forex corps", () => {
    expect(corpCapitalToAnchor(500_000, undefined, 106)).toBe(500_000);
  });

  it("divides by FX rate for USD (USD floats against ₳ under forex)", () => {
    // 420,223 USD at rate 0.8877 (USD per ₳) ≈ 473,384 ₳
    expect(corpCapitalToAnchor(420_223, "USD", 0.8877)).toBeCloseTo(473_384.03, 0);
    expect(corpCapitalToAnchor(500_000, "USD", 1.0)).toBe(500_000);
  });

  it("divides by FX rate for non-USD home currencies", () => {
    expect(corpCapitalToAnchor(750, "GBP", 0.75)).toBe(1000);
    expect(corpCapitalToAnchor(106_000, "JPY", 106)).toBe(1000);
  });

  it("refuses conversion when a named currency quote is invalid", () => {
    expect(() => corpCapitalToAnchor(1000, "JPY", 0)).toThrow(/Exchange rate unavailable/);
    expect(() => corpCapitalToAnchor(1000, "JPY", -5)).toThrow(/Exchange rate unavailable/);
  });
});

describe("resolveCorpLiquidCurrencyCode", () => {
  it("prefers explicit liquidCurrencyCode when set", () => {
    expect(resolveCorpLiquidCurrencyCode({ liquidCurrencyCode: "JPY", countryId: "US" })).toBe(
      "JPY"
    );
  });

  it("infers from countryId when liquidCurrencyCode is absent", () => {
    expect(resolveCorpLiquidCurrencyCode({ countryId: "JP" })).toBe("JPY");
    expect(resolveCorpLiquidCurrencyCode({ countryId: "UK" })).toBe("GBP");
  });

  it("returns undefined when there is no explicit code and no mappable country", () => {
    expect(resolveCorpLiquidCurrencyCode({})).toBeUndefined();
  });
});

describe("fxRateForCorpFromMap", () => {
  const fullMap = new Map<CurrencyCode, number>([
    ["JPY", 106],
    ["USD", 0.8877],
    ["GBP", 0.75],
  ]);

  it("returns 1 only when no currency code can be resolved", () => {
    expect(fxRateForCorpFromMap({}, fullMap)).toBe(1);
  });

  it("looks up USD via the live map (USD floats under forex)", () => {
    expect(fxRateForCorpFromMap({ liquidCurrencyCode: "USD" }, fullMap)).toBe(0.8877);
    expect(fxRateForCorpFromMap({ countryId: "US" }, fullMap)).toBe(0.8877);
  });

  it("resolves rate by liquidCurrencyCode or country fallback", () => {
    expect(fxRateForCorpFromMap({ liquidCurrencyCode: "JPY" }, fullMap)).toBe(106);
    expect(fxRateForCorpFromMap({ countryId: "JP" }, fullMap)).toBe(106);
  });

  it("refuses a missing named-currency quote", () => {
    const empty = new Map<CurrencyCode, number>();
    expect(() => fxRateForCorpFromMap({ liquidCurrencyCode: "JPY" }, empty)).toThrow(
      /Exchange rate unavailable/
    );
    expect(() => fxRateForCorpFromMap({ liquidCurrencyCode: "USD" }, empty)).toThrow(
      /Exchange rate unavailable/
    );
  });
});

describe("anchorToCorpLiquidCapital / corpLiquidCapitalToAnchor", () => {
  it("converts using country when liquidCurrencyCode is missing (matches issuance / API paths)", () => {
    const corp = { countryId: "JP" as const };
    expect(anchorToCorpLiquidCapital(1000, corp, 106)).toBe(106_000);
    expect(corpLiquidCapitalToAnchor(106_000, corp, 106)).toBeCloseTo(1000);
  });
});

describe("resolveSectorHostCurrencyCode euro handling (#2291)", () => {
  it("denominates a domestic sector in the corp's stamped EUR, not the legacy map code", () => {
    expect(
      resolveSectorHostCurrencyCode(
        { countryId: "FR" },
        { countryId: "FR", liquidCurrencyCode: "EUR" }
      )
    ).toBe("EUR");
  });

  it("uses the stamped EUR when the sector carries no explicit host", () => {
    expect(resolveSectorHostCurrencyCode({}, { countryId: "FR", liquidCurrencyCode: "EUR" })).toBe(
      "EUR"
    );
  });

  it("passes an unstamped (1991) domestic corp through the legacy map untouched", () => {
    expect(resolveSectorHostCurrencyCode({ countryId: "FR" }, { countryId: "FR" })).toBe("FRF");
    expect(resolveSectorHostCurrencyCode({ countryId: "FR" }, null)).toBe("FRF");
  });

  it("ignores a blank stamp and falls back to the map", () => {
    expect(
      resolveSectorHostCurrencyCode(
        { countryId: "FR" },
        { countryId: "FR", liquidCurrencyCode: " " }
      )
    ).toBe("FRF");
  });

  it("resolves a cross-border sector through the map even for a stamped euro corp", () => {
    expect(
      resolveSectorHostCurrencyCode(
        { countryId: "US" },
        { countryId: "FR", liquidCurrencyCode: "EUR" }
      )
    ).toBe("USD");
  });
});

describe("resolveSectorHostCurrencyCode (era-aware & budget currency)", () => {
  it("resolves foreign-owned 2027-default sectors to active era currencies instead of legacy codes", () => {
    const usCorp = { countryId: "US", liquidCurrencyCode: "USD" as const };
    expect(
      resolveSectorHostCurrencyCode({ countryId: "TR" }, usCorp, { preset: "2027-default" })
    ).toBe("TRY");
    expect(
      resolveSectorHostCurrencyCode({ countryId: "RU" }, usCorp, { preset: "2027-default" })
    ).toBe("RUB");
    expect(
      resolveSectorHostCurrencyCode({ countryId: "PL" }, usCorp, { preset: "2027-default" })
    ).toBe("PLN");
    expect(
      resolveSectorHostCurrencyCode({ countryId: "RO" }, usCorp, { preset: "2027-default" })
    ).toBe("RON");
    expect(
      resolveSectorHostCurrencyCode({ countryId: "FR" }, usCorp, { preset: "2027-default" })
    ).toBe("EUR");
    expect(
      resolveSectorHostCurrencyCode({ countryId: "IT" }, usCorp, { preset: "2027-default" })
    ).toBe("EUR");
    expect(
      resolveSectorHostCurrencyCode({ countryId: "ES" }, usCorp, { preset: "2027-default" })
    ).toBe("EUR");
    expect(
      resolveSectorHostCurrencyCode({ countryId: "IE" }, usCorp, { preset: "2027-default" })
    ).toBe("EUR");
    expect(
      resolveSectorHostCurrencyCode({ countryId: "FI" }, usCorp, { preset: "2027-default" })
    ).toBe("EUR");
    expect(
      resolveSectorHostCurrencyCode({ countryId: "AT" }, usCorp, { preset: "2027-default" })
    ).toBe("EUR");
    expect(
      resolveSectorHostCurrencyCode({ countryId: "GR" }, usCorp, { preset: "2027-default" })
    ).toBe("EUR");
    expect(
      resolveSectorHostCurrencyCode({ countryId: "BG" }, usCorp, { preset: "2027-default" })
    ).toBe("EUR");
  });

  it("prefers active federal budget currency over preset and era-blind map", () => {
    const usCorp = { countryId: "US", liquidCurrencyCode: "USD" as const };
    const budgetCurrencyByCountry = new Map([
      ["TR", "TRY" as const],
      ["BG", "BGN" as const],
    ]);
    expect(
      resolveSectorHostCurrencyCode({ countryId: "TR" }, usCorp, {
        preset: "1991-default",
        budgetCurrencyByCountry,
      })
    ).toBe("TRY");
    expect(
      resolveSectorHostCurrencyCode({ countryId: "BG" }, usCorp, {
        preset: "2027-default",
        budgetCurrencyByCountry,
      })
    ).toBe("BGN");
  });
});
