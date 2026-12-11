/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CentralBankSupervisionTab } from "./CentralBankSupervisionTab";

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CentralBankSupervisionTab", () => {
  it("loads reserve requirement and deposit insurance in a single currency request", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        privateBankingEnabled: true,
        currency: "USD",
        reserveRatio: 0.1,
        reserveMin: 0.05,
        reserveMax: 0.3,
        canEditReserve: true,
        insuranceFund: {
          balance: 500_000,
          insuredCap: 250_000,
          premiumsCollectedLifetime: 600_000,
          payoutsLifetime: 100_000,
          treasuryBackstopLifetime: 0,
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CentralBankSupervisionTab currency="USD" />);
    await screen.findByText("Chartered banks in USD");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("tab", { name: "Reserves & facilities" }));
    expect(screen.getByText("Commercial bank reserve requirement")).toBeTruthy();
    expect(screen.getByText("10.0%")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "20%" }));
    expect((screen.getByLabelText("Reserve requirement percent") as HTMLInputElement).value).toBe(
      "20.0"
    );

    fireEvent.click(screen.getByRole("tab", { name: "Insurance & liquidity" }));
    expect(screen.getByText("Deposit insurance fund")).toBeTruthy();
  });

  it("renders chartered bank health telemetry, corridors, and emergency liquidity injection", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          privateBankingEnabled: true,
          currency: "USD",
          reserveRatio: 0.1,
          reserveMin: 0.05,
          reserveMax: 0.3,
          canEditReserve: true,
          insuranceFund: {
            balance: 2_500_000,
            insuredCap: 250_000,
            premiumsCollectedLifetime: 3_000_000,
            payoutsLifetime: 500_000,
            treasuryBackstopLifetime: 0,
          },
          policyCorridors: {
            primeRate: 4.25,
            discountWindowRate: 6.25,
            discountWindowSpreadPp: 2,
            depositCorridor: { minOffset: -4, maxOffset: 0 },
            lendingCorridor: { minOffset: 0.25, maxOffset: 6 },
          },
          systemSummary: {
            activeBanks: 2,
            inactiveBanks: 0,
            totalDeposits: 20_000_000,
            totalLoans: 14_000_000,
            totalCashReserves: 2_800_000,
            totalDiscountWindowDebt: 500_000,
            aggregateReserveRatio: 0.14,
            atRiskBanks: 1,
            stressedBanks: 1,
            undercapitalizedBanks: 0,
            insuranceCoverageRatio: 0.125,
          },
          banks: [
            {
              id: "bank-distressed",
              sequentialId: 12,
              name: "First Metro Bank",
              charterType: "retail",
              status: "active",
              deposits: 8_000_000,
              loans: 6_500_000,
              cashReserves: 700_000,
              liquidSecurities: 0,
              postedCapital: 400_000,
              requiredReserves: 800_000,
              reserveCoverRatio: 0.875,
              reserveRatioActual: 0.0875,
              capitalStanding: "stressed",
              capitalRatio: 0.06,
              stressedCapitalRatio: 0.045,
              undercapitalizedSinceTurn: null,
              confidence: 0.52,
              warningBand: "red",
              panicTurns: 2,
              discountWindowDebt: 500_000,
              depositRate: 3.25,
              lendingRate: 7.25,
              verdict: "Under the reserve requirement.",
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ operation: { amount: 1_000_000 } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          privateBankingEnabled: true,
          currency: "USD",
          reserveRatio: 0.1,
          reserveMin: 0.05,
          reserveMax: 0.3,
          canEditReserve: true,
          insuranceFund: {
            balance: 2_500_000,
            insuredCap: 250_000,
            premiumsCollectedLifetime: 3_000_000,
            payoutsLifetime: 500_000,
            treasuryBackstopLifetime: 0,
          },
          banks: [],
        }),
      });
    vi.stubGlobal("fetch", fetchMock);

    render(<CentralBankSupervisionTab countryId="US" currency="USD" />);
    await screen.findByText("First Metro Bank");

    expect(screen.getByText("1 at risk")).toBeTruthy();
    expect(screen.getByText("0.88x")).toBeTruthy();
    expect(screen.getByText("Panic 2t")).toBeTruthy();
    expect(screen.getByText("Under the reserve requirement.")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Reserves & facilities" }));
    expect(screen.getByText(/6\.25% \(Prime \+2%\)/)).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "Insurance & liquidity" }));
    fireEvent.change(screen.getByPlaceholderText("Amount (USD)"), {
      target: { value: "1000000" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Inject" }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe("/api/country/US/central-bank/monetary-operation");
    const parsed = JSON.parse(String(init.body)) as { type: string; amount: number };
    expect(parsed.type).toBe("liquidity_injection");
    expect(parsed.amount).toBe(1_000_000);
  });

  it("expands a bank supervision drawer to run a stress test and apply a PCA order", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          privateBankingEnabled: true,
          currency: "USD",
          reserveRatio: 0.1,
          reserveMin: 0.05,
          reserveMax: 0.3,
          canEditReserve: true,
          insuranceFund: {
            balance: 1_000_000,
            insuredCap: 250_000,
            premiumsCollectedLifetime: 1_000_000,
            payoutsLifetime: 0,
            treasuryBackstopLifetime: 0,
          },
          banks: [
            {
              id: "bank-1",
              sequentialId: 7,
              name: "Atlantic Trust",
              charterType: "retail",
              status: "active",
              deposits: 5_000_000,
              loans: 3_000_000,
              cashReserves: 600_000,
              liquidSecurities: 0,
              postedCapital: 500_000,
              requiredReserves: 500_000,
              reserveCoverRatio: 1.2,
              reserveRatioActual: 0.12,
              capitalStanding: "adequate",
              capitalRatio: 0.15,
              stressedCapitalRatio: 0.1,
              undercapitalizedSinceTurn: null,
              confidence: 0.85,
              warningBand: "green",
              panicTurns: 0,
              discountWindowDebt: 0,
              depositRate: 3.0,
              lendingRate: 6.5,
              verdict: "Healthy",
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          stressTest: {
            passed: false,
            preShockEquity: 500_000,
            postShockEquity: 50_000,
            loanShockLoss: 450_000,
            runOutflow: 1_250_000,
            postShockCash: -650_000,
            postShockRequiredReserves: 375_000,
            liquidityShortfall: 1_025_000,
            postShockCapitalRatio: 0.02,
            verdict: "Fails both capital solvency and reserve liquidity under severe stress.",
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          success: true,
          order: { dividendFreeze: true, lendingCapFraction: 0.5 },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          privateBankingEnabled: true,
          currency: "USD",
          reserveRatio: 0.1,
          reserveMin: 0.05,
          reserveMax: 0.3,
          canEditReserve: true,
          insuranceFund: {
            balance: 1_000_000,
            insuredCap: 250_000,
            premiumsCollectedLifetime: 1_000_000,
            payoutsLifetime: 0,
            treasuryBackstopLifetime: 0,
          },
          banks: [],
        }),
      });
    vi.stubGlobal("fetch", fetchMock);

    render(<CentralBankSupervisionTab countryId="US" currency="USD" />);
    await screen.findByText("Atlantic Trust");

    fireEvent.click(screen.getByRole("button", { name: "Supervise" }));
    fireEvent.click(screen.getByRole("button", { name: "Run stress test" }));
    await screen.findByText("STRESS FAIL");

    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "50%" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply PCA" }));

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    const [pcaUrl, pcaInit] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(pcaUrl).toBe("/api/banking/currency/usd/supervise");
    const pcaBody = JSON.parse(String(pcaInit.body));
    expect(pcaBody.action).toBe("set_pca_order");
    expect(pcaBody.dividendFreeze).toBe(true);
    expect(pcaBody.lendingCapFraction).toBe(0.5);
  });

  it("renders banks, reserve facilities, and deposit insurance together when showAllSubViews is enabled", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        privateBankingEnabled: true,
        currency: "USD",
        reserveRatio: 0.12,
        reserveMin: 0.05,
        reserveMax: 0.3,
        canEditReserve: true,
        insuranceFund: {
          balance: 1_500_000,
          insuredCap: 250_000,
          premiumsCollectedLifetime: 1_500_000,
          payoutsLifetime: 0,
          treasuryBackstopLifetime: 0,
        },
        banks: [],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CentralBankSupervisionTab countryId="US" currency="USD" embedded showAllSubViews />);

    await screen.findByText("Chartered banks in USD");
    expect(screen.queryByRole("tablist", { name: "Banking supervision sections" })).toBeNull();
    expect(screen.getByText("Commercial bank reserve requirement")).toBeTruthy();
    expect(screen.getByText("Deposit insurance fund")).toBeTruthy();
  });
});
