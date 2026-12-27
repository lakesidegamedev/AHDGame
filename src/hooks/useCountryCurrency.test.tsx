// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useCountryCurrencyPrefix } from "./useCountryCurrency";
import { usePartyCountryMoney } from "./usePartyCountryMoney";

let preset = "2027-default";
vi.mock("@/hooks/useWorldPreset", () => ({
  useWorldPreset: () => preset,
}));

describe("useCountryCurrency", () => {
  it("shows the euro for Italy in a euro-adopted world", () => {
    preset = "2027-default";
    const { result } = renderHook(() => ({
      prefix: useCountryCurrencyPrefix(),
      partyMoney: usePartyCountryMoney(),
    }));
    expect(result.current.prefix("IT")).toBe("€");
    expect(result.current.partyMoney(1_000_000, "IT")).toContain("€");
    expect(result.current.partyMoney(1_000_000, "IT")).not.toContain("ITL");
  });

  it("keeps the legacy lira display in a pre-euro world", () => {
    preset = "1991-default";
    const { result } = renderHook(() => ({
      prefix: useCountryCurrencyPrefix(),
      partyMoney: usePartyCountryMoney(),
    }));
    expect(result.current.prefix("IT")).not.toBe("€");
    expect(result.current.partyMoney(1_000_000, "IT")).toContain("ITL");
  });
});
