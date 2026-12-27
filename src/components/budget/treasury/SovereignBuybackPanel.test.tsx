/** @vitest-environment happy-dom */
import { describe, expect, it, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SovereignBuybackPanel } from "./SovereignBuybackPanel";
import type { SovereignBuybackOverview } from "@/lib/bonds/sovereignBuyback";

const SAMPLE_OVERVIEW: SovereignBuybackOverview = {
  countryId: "US",
  currencyCode: "USD",
  currentTurn: 12,
  canExecute: true,
  ledgerKind: "resetNationalTreasuries",
  treasuryCashLocal: 250_000,
  cashFloorLocal: 40_000,
  maxSpendableCashLocal: 210_000,
  annualPrimarySpendingLocal: 480_000,
  totalNationalDebtLocal: 400_000,
  ratioGdpLocal: 500_000,
  turnRetirementCapFaceLocal: 100_000,
  alreadyRetiredFaceThisTurn: 0,
  remainingTurnCapFaceLocal: 100_000,
  tranches: [
    {
      bondId: "65a111111111111111111111",
      issuerName: "US Treasury",
      couponRate: 4.8,
      maturityTurn: 60,
      remainingTurns: 48,
      totalUnits: 50,
      outstandingFaceLocal: 50_000,
      publicFloatUnits: 50,
      centralBankUnits: 0,
      holderUnits: 0,
      currencyCode: "USD",
      callPremiumRate: 0.005,
      pricePerUnit: 1_006,
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("SovereignBuybackPanel", () => {
  it("renders live buyback preview metrics and submits confirmed buybacks", async () => {
    const onComplete = vi.fn();
    const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              success: true,
              receipt: {
                retiredFaceLocal: 50_000,
                totalCashCostLocal: 50_300,
                annualInterestSavingsLocal: 2_400,
              },
            }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(SAMPLE_OVERVIEW),
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <SovereignBuybackPanel
        countryId="US"
        sym="$"
        reloadNonce={0}
        onBuybackComplete={onComplete}
      />
    );

    await waitFor(() => {
      expect(screen.getByText("Early sovereign debt buyback")).toBeTruthy();
    });

    expect(screen.getByText("80.0% → 70.0%")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Preview & retire debt" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm sovereign buyback" }));

    await waitFor(() => {
      expect(onComplete).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByRole("status").textContent).toContain("Retired");
  });

  it("shows read-only preview note for viewers without executive/treasury authority", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ ...SAMPLE_OVERVIEW, canExecute: false }),
      })
    );

    render(<SovereignBuybackPanel countryId="US" sym="$" reloadNonce={0} />);

    await waitFor(() => {
      expect(screen.getByText("Early sovereign debt buyback")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Preview & retire debt" })).toBeNull();
    expect(screen.getByText("Preview only", { exact: false })).toBeTruthy();
  });
});
