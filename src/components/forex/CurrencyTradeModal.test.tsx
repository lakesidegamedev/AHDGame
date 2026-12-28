/**
 * @vitest-environment happy-dom
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CurrencyTradeModal } from "./CurrencyTradeModal";

it("previews the whole-unit credit the market maker can settle", () => {
  render(
    <CurrencyTradeModal
      open
      rates={[
        {
          countryId: "US",
          currencyCode: "USD",
          rate: 1,
          baseRate: 1,
          rateHistory: [],
          strengthVsBase: 0,
        },
        {
          countryId: "JP",
          currencyCode: "JPY",
          rate: 1.75,
          baseRate: 1.75,
          rateHistory: [],
          strengthVsBase: 0,
        },
      ]}
      wallet={{ homeCurrency: "USD", campaign: 0, personal: { USD: 1 } }}
      initialFrom="USD"
      initialTo="JPY"
      onClose={vi.fn()}
      onTradeComplete={vi.fn()}
    />
  );
  fireEvent.click(screen.getByRole("button", { name: "Max: $1.00" }));
  const receipt = screen.getByText("Estimated receipt").parentElement;
  expect(receipt).not.toBeNull();
  expect(within(receipt!).getByText("¥1")).toBeTruthy();
});

it("never offers a planned economy's money for trade", () => {
  const quote = (countryId: "US" | "UK" | "PL", currencyCode: "USD" | "GBP" | "PLZ") => ({
    countryId,
    currencyCode,
    rate: 1,
    baseRate: 1,
    rateHistory: [],
    strengthVsBase: 0,
    tradable: currencyCode !== "PLZ",
  });
  render(
    <CurrencyTradeModal
      open
      rates={[quote("US", "USD"), quote("UK", "GBP"), quote("PL", "PLZ")]}
      wallet={{ homeCurrency: "PLZ", campaign: 0, personal: { PLZ: 100 } }}
      initialFrom="PLZ"
      initialTo="USD"
      onClose={vi.fn()}
      onTradeComplete={vi.fn()}
    />
  );
  expect(screen.queryByRole("option", { name: "PLZ" })).toBeNull();
  const [from, to] = screen.getAllByRole("combobox") as HTMLSelectElement[];
  expect(from.value).toBe("GBP");
  expect(to.value).toBe("USD");
});
