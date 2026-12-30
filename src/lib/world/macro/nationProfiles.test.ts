import { describe, expect, it } from "vitest";
import { getSupportedBackgroundFlagCodes, resolveBackgroundNationProfile } from "./nationProfiles";

describe("background nationProfiles", () => {
  it("resolves flag, capital, currency, and government for 2-letter and 3-letter ids", () => {
    const ar = resolveBackgroundNationProfile("AR");
    const arg = resolveBackgroundNationProfile("ARG");
    expect(ar).toEqual(arg);
    expect(ar?.flagCode).toBe("AR");
    expect(ar?.capital).toBe("Buenos Aires");
    expect(ar?.currencyCode).toBe("ARS");

    const ie = resolveBackgroundNationProfile("IE");
    expect(ie?.capital).toBe("Dublin");
    expect(ie?.flagCode).toBe("IE");
    expect(ie?.currencyCode).toBe("EUR");
  });

  it("exposes deduplicated 2-letter ISO flag codes for the flag API allowlist", () => {
    const codes = getSupportedBackgroundFlagCodes();
    expect(codes.length).toBeGreaterThan(30);
    expect(codes).toContain("AR");
    expect(codes).toContain("IE");
    expect(codes).toContain("ES");
    expect(new Set(codes).size).toBe(codes.length);
  });
});
