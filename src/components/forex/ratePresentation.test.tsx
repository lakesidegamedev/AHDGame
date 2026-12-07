/** @vitest-environment happy-dom */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RateChart } from "./RateChart";
import { ExchangeRatesTable } from "./ExchangeRatesTable";
import { formatInternalRate, internalPerCurrencyUnit } from "./formatters";
import type { ExchangeRateDisplay } from "@/app/country/[code]/forex/types";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@/components/CountryFlag", () => ({ CountryFlag: () => null }));
const rates: ExchangeRateDisplay[] = [
  {
    countryId: "US",
    currencyCode: "USD",
    rate: 80,
    baseRate: 100,
    buyVolume24: 2,
    strengthVsBase: 25,
    rateHistory: [
      { turn: 1, value: 100 },
      { turn: 2, value: 80 },
    ],
  },
  {
    countryId: "UK",
    currencyCode: "GBP",
    rate: 2,
    baseRate: 2,
    strengthVsBase: 0,
    rateHistory: [
      { turn: 1, value: 2 },
      { turn: 2, value: 2 },
    ],
  },
];

describe("forex rate presentation", () => {
  it("shows one local unit valued in internal currency and retains volume conversion", () => {
    const { container } = render(<ExchangeRatesTable rates={rates} />);
    expect(screen.getByText("₳ per 1 currency unit")).toBeTruthy();
    const usd = container.querySelector("tbody tr")!;
    expect(within(usd as HTMLElement).getByText("0.0125")).toBeTruthy();
    expect(within(usd as HTMLElement).getByText("₳/USD")).toBeTruthy();
    expect(within(usd as HTMLElement).getByText("+25.00%")).toBeTruthy();
    expect(within(usd as HTMLElement).getByText("$160.00")).toBeTruthy();
  });
  it("keeps a strengthening currency rising when a comparison is added", () => {
    const { container } = render(<RateChart rates={rates} defaultCurrencyCodes={["USD"]} />);
    const points = () =>
      container
        .querySelector("polyline")!
        .getAttribute("points")!
        .split(" ")
        .map((p) => Number(p.split(",")[1]));
    expect(screen.getByText(/Value of one currency unit in ₳/)).toBeTruthy();
    expect(points()[1]).toBeLessThan(points()[0]);
    fireEvent.mouseEnter(container.querySelectorAll("svg rect")[1]);
    expect(screen.getByText("0.0125 ₳")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "£" }));
    expect(screen.getByText(/Strength change from start/)).toBeTruthy();
    expect(points()[1]).toBeLessThan(points()[0]);
  });
  it("handles invalid and very small displayed rates", () => {
    expect(internalPerCurrencyUnit(0)).toBeNull();
    expect(internalPerCurrencyUnit(Number.NaN)).toBeNull();
    expect(internalPerCurrencyUnit(Number.MIN_VALUE)).toBeNull();
    expect(formatInternalRate(0.00001234)).toBe("0.00001234");
  });
});
