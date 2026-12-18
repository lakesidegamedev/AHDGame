// @vitest-environment happy-dom

import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import SectorAttentionBanner from "./SectorAttentionBanner";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (n: number) => `$${Math.round(n).toLocaleString("en-US")}`,
    formatPrice: (n: number) => `$${n.toFixed(2)}`,
    toInternalFrom: (n: number) => n,
  }),
}));

function renderBanner(ui: ReactElement) {
  return render(ui);
}

describe("SectorAttentionBanner", () => {
  it("renders nothing when output is selling, profit is non-negative, and no rival dominates", () => {
    const { container } = renderBanner(
      <SectorAttentionBanner
        unsoldUnits={0}
        operatingProfitDaily={2400}
        market={{
          totalMarket: 10_000,
          competitors: [
            { corporationName: "Rival A", revenue: 3000, marketShare: 30 },
            { corporationName: "Rival B", revenue: 2000, marketShare: 20 },
          ],
        }}
      />
    );
    expect(container.firstChild).toBeNull();
  });

  it("shows ask vs market summary and invokes Adjust pricing for unsold output", () => {
    const onOpenPricing = vi.fn();
    renderBanner(
      <SectorAttentionBanner
        unsoldUnits={500}
        supplies={[
          {
            commodity: "network_services",
            label: "Network Services",
            category: "service",
            role: "supply",
            unit: "units",
            units: 1000,
            netPriceImpact: 0,
            unsold: {
              reason: "ask_above_market",
              askUnitPrice: 28,
              marketUnitPrice: 22,
              unsoldShare: 0.5,
              marketReach: "national",
              elsewhere: null,
            },
          } as never,
        ]}
        operatingProfitDaily={-4800}
        onOpenPricing={onOpenPricing}
      />
    );
    const banner = screen.getByTestId("sector-overview-attention");
    expect(banner.textContent).toContain("Network Services: 50% unsold.");
    expect(banner.textContent).toContain("Asked $28.00 vs $22.00 market.");
    expect(banner.textContent).toContain("Operating loss: $-200/turn.");

    fireEvent.click(screen.getByRole("button", { name: "Adjust pricing" }));
    expect(onOpenPricing).toHaveBeenCalledTimes(1);
  });

  it("surfaces concentrated rival warning and invokes View market", () => {
    const onOpenMarket = vi.fn();
    renderBanner(
      <SectorAttentionBanner
        unsoldUnits={0}
        operatingProfitDaily={1200}
        market={{
          totalMarket: 50_000,
          competitors: [{ corporationName: "MegaTel", revenue: 43_500, marketShare: 87 }],
        }}
        onOpenMarket={onOpenMarket}
      />
    );
    const banner = screen.getByTestId("sector-overview-attention");
    expect(banner.textContent).toContain("MegaTel supplies 87% of this market.");
    fireEvent.click(screen.getByRole("button", { name: "View market" }));
    expect(onOpenMarket).toHaveBeenCalledTimes(1);
  });
});
