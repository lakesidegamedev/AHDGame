/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MarketsStrip } from "./MarketsStrip";

const markets = {
  chairName: "J. Whitmore",
  stockMarketCap: 4_200_000_000_000,
  exchangeName: "NYSE",
  forexRate: 1.042,
  surplus: -800_000_000_000,
  deficitToGdp: -3.1,
};

describe("MarketsStrip", () => {
  it("renders the Stock market and Forex handoff cards", () => {
    render(<MarketsStrip countryId="US" markets={markets} />);

    const stock = screen.getByRole("link", { name: /Stock market/ });
    expect(stock.getAttribute("href")).toBe("/market?tab=stocks&exchange=US");
    // `stockMarketCap` is anchor-denominated (lib/stockExchange/aggregate), so it
    // renders through formatAmount exactly as the same figure does in the market
    // hub this card links to. It previously carried the country's local
    // "$" prefix, which labelled an anchored total as local currency.
    expect(stock.textContent).toContain("₳4.2T");
    expect(stock.textContent).toContain("NYSE");

    const forex = screen.getByRole("link", { name: /Forex/ });
    expect(forex.getAttribute("href")).toBe("/country/us/forex");
    // the single deliberate anchor-unit appearance, matching the Forex page
    expect(forex.textContent).toContain("₳1 = $1.04");
  });

  it("does not duplicate the Central Bank or National budget cards (those live in the pulse strip)", () => {
    render(<MarketsStrip countryId="US" markets={markets} />);
    expect(screen.queryByRole("link", { name: /Central Bank/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /National budget/ })).toBeNull();
  });

  it("renders dashes when market stats are missing", () => {
    render(
      <MarketsStrip
        countryId="US"
        markets={{
          chairName: null,
          stockMarketCap: null,
          exchangeName: null,
          forexRate: null,
          surplus: null,
          deficitToGdp: null,
        }}
      />
    );
    expect(screen.getAllByText("-").length).toBeGreaterThanOrEqual(2);
  });
});
