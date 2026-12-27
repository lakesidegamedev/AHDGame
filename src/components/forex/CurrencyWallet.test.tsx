// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CurrencyWallet } from "./CurrencyWallet";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    convert: (x: number) => x,
    convertFrom: (amount: number, fromCurrency: string) =>
      fromCurrency === "USD" ? amount * 0.8 : amount,
    formatAmount: (x: number) => String(x),
    baseRates: null,
    forexRates: { USD: 1, GBP: 0.8 },
    ratesLoading: false,
  }),
}));

afterEach(cleanup);

it("points a foreign-currency holder to the forex conversion flow", () => {
  render(
    <CurrencyWallet
      wallet={{ campaign: 0, personal: { GBP: 0, USD: 2500000 }, homeCurrency: "GBP" }}
      variant="card"
    />
  );

  expect(screen.getByText("Your cash is held in foreign currency")).toBeTruthy();
  expect(screen.getByText(/about £2M/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Convert to GBP" }).getAttribute("href")).toBe(
    "/country/us/forex?convert=1&from=USD&to=GBP"
  );
});

it("hides the foreign-currency prompt when home cash is available", () => {
  render(
    <CurrencyWallet
      wallet={{ campaign: 0, personal: { GBP: 100, USD: 2500000 }, homeCurrency: "GBP" }}
      variant="card"
    />
  );

  expect(screen.queryByText("Your cash is held in foreign currency")).toBeNull();
});
