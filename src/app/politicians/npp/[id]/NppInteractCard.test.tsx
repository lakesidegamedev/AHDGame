/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NppInteractCard } from "./NppInteractCard";
import { NppExecutiveSection } from "./NppExecutiveSection";

const push = vi.fn();
const refresh = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  push.mockReset();
  refresh.mockReset();
});

describe("NppInteractCard", () => {
  it("renders actions without developer RNG jargon and reveals Deals tab when enabled", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("view=deals")) {
        return Response.json({
          enabled: true,
          currentTurn: 809,
          activeDeal: null,
          openDealCount: 0,
          maxActiveDeals: 3,
          reliability: { score: 10, kept: 2, broken: 0 },
          eligibleBills: [{ id: "b1", title: "Clean Water Act" }],
        });
      }
      return Response.json({
        balance: { current: 8, funds: 50000 },
        homeCurrency: "USD",
        currencySymbol: "$",
        relationship: { score: 15 },
        isRetired: false,
        actions: [
          {
            type: "private_meeting",
            label: "Private meeting",
            description: "Build relationship one-on-one.",
            actionCost: 3,
            fundCost: 0,
            minRelationship: -50,
            effectBlurb: "+5 relationship",
            enabled: true,
            meetsActions: true,
            meetsFunds: true,
            meetsRelationship: true,
            availabilityNote: null,
          },
        ],
        pickerOptions: { candidacies: [] },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<NppInteractCard nppId="507f1f77bcf86cd799439011" nppName="Senator Vance" />);

    expect(await screen.findByText("Private meeting")).toBeTruthy();
    expect(screen.queryByText(/NO RNG/i)).toBeNull();
    expect(screen.getByText("8 actions · $50,000")).toBeTruthy();

    const dealsTab = await screen.findByRole("tab", { name: "Deals" });
    fireEvent.click(dealsTab);

    await waitFor(() => {
      expect(screen.getByText("Propose political deal (1 action)")).toBeTruthy();
    });
  });
});

describe("NppExecutiveSection", () => {
  it("hides technical operating coefficients behind an optional toggle", () => {
    render(
      <NppExecutiveSection
        ceoStyleLabel="Innovator"
        primaryCeoLevel={4}
        profitShareCapPct={7}
        nextGateSummary="Advances toward Tier 5 with tenure, margin vs peers, and met mandate goals."
        overheadDiscountDisplay="-0.3 pp"
        pricingSpeedPct={67}
        logisticsLabel="Standard"
        cadenceLabel="Standard"
        ledCorporation={{
          name: "Acme Steel",
          sequentialId: 12,
          tenureStartTurn: 700,
          tenureTiming: "Since Turn 700 · 109 turns ago",
          ceoSalaryDisplay: "12,000/day",
          alignment: 72,
          alignmentBand: "steady",
          compensationTier: "market",
          governanceGrade: "B",
        }}
        trackRows={[
          {
            lane: "steel",
            laneLabel: "steel",
            level: 4,
            turns: 109,
            relMarginPp: 3.2,
            kpisMet: 2,
            kpisMissed: 0,
            isActive: true,
          },
        ]}
      />
    );

    expect(screen.getByRole("link", { name: "Acme Steel" }).getAttribute("href")).toBe(
      "/corporation/12"
    );
    expect(screen.queryByText("Pricing pace")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Executive tier & bonuses" }));
    expect(screen.getByText("Pricing pace")).toBeTruthy();
    expect(screen.getByText("67%")).toBeTruthy();
  });
});
