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
