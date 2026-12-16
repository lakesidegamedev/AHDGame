/**
 * @vitest-environment happy-dom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import english from "../../../messages/en/corporations.json";
import { BankingHubClient } from "./BankingHubClient";

const { showToast } = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ showToast }),
}));

vi.mock("@/components/CountryFlag", () => ({
  CountryFlag: ({ country }: { country: string }) => (
    <span data-testid={`country-flag-${country}`} />
  ),
}));

const payload = {
  privateBankingEnabled: true,
  isAdmin: false,
  characterId: "character-1",
  primaryCountryId: "US",
  primaryCurrency: "USD",
  centralBanks: [
    {
      currency: "USD",
      bankName: "Federal Reserve",
      countryId: "US",
      countryName: "United States",
      href: "/centralbank/usd",
      primeRate: 5.25,
      savingsApyPercent: 2.5,
      isPrimary: true,
    },
    {
      currency: "GBP",
      bankName: "Bank of England",
      countryId: "UK",
      countryName: "United Kingdom",
      href: "/centralbank/gbp",
      primeRate: 4.75,
      savingsApyPercent: 2.25,
      isPrimary: false,
    },
  ],
  privateBanks: [
    {
      corporationId: "bank-1",
      sequentialId: 17,
      name: "Continental Trust",
      countryId: "US",
      countryName: "United States",
      currency: "USD",
      operatorType: "player",
      charterType: "universal",
      depositRatePercent: 3.1,
      saverApyPercent: 4.6,
      lendingRatePercent: 7.5,
      warningBand: "green",
      confidence: 0.91,
      totalDeposits: 2_400_000,
      cashReserves: 1_200_000,
      lendableHeadroom: 900_000,
      logoUrl: "/api/logos/corporations/17",
      ceoName: "Ada CEO",
      ceoAvatarUrl: null,
      href: "/corporation/17?tab=bank",
    },
    {
      corporationId: "bank-2",
      sequentialId: 23,
      name: "Meridian Mutual",
      countryId: "UK",
      countryName: "United Kingdom",
      currency: "GBP",
      operatorType: "npp",
      charterType: "retail",
      depositRatePercent: 4.0,
      saverApyPercent: 4.0,
      lendingRatePercent: 6.0,
      warningBand: "amber",
      confidence: 0.55,
      totalDeposits: 800_000,
      cashReserves: 200_000,
      lendableHeadroom: 300_000,
      logoUrl: undefined,
      ceoName: "NPP Director",
      ceoAvatarUrl: null,
      href: "/corporation/23?tab=bank",
    },
  ],
  savings: [
    {
      currency: "USD",
      balance: 125_000,
      currentHolder: "bank-1",
      options: [
        { holder: "centralBank", label: "Federal Reserve", depositRatePercent: 2.5 },
        { holder: "bank-1", label: "Continental Trust", depositRatePercent: 3.1 },
      ],
    },
  ],
  savingsBalances: { USD: 125_000 },
  personalCash: { USD: 40_000 },
  displayFxRates: { USD: 1 },
  personalIncomeByCurrency: { USD: 50_000 },
  currentTurn: 115,
  ceoCorporations: [
    {
      id: "corp-1",
      name: "Acme Industrial",
      liquidCapital: 2_000_000,
      incomePerTurn: 80_000,
      currency: "USD",
    },
  ],
  loans: [
    {
      id: "loan-1",
      bankCorporationId: "bank-1",
      bankName: "Continental Trust",
      bankSequentialId: 17,
      currency: "USD",
      borrowerType: "corporation",
      borrowerId: "corp-1",
      borrowerName: "Acme Industrial",
      creditedTo: "corporationLiquidCapital",
      principal: 1_000_000,
      outstanding: 988_000,
      ratePercent: 7.5,
      originatedTurn: 110,
      termTurns: 12,
      status: "current",
    },
  ],
  lendingBanks: [
    {
      corporationId: "bank-1",
      sequentialId: 17,
      name: "Continental Trust",
      countryId: "US",
      countryName: "United States",
      currency: "USD",
      operatorType: "player",
      charterType: "universal",
      depositRatePercent: 3.1,
      saverApyPercent: 3.1,
      lendingRatePercent: 7.5,
      warningBand: "green",
      confidence: 0.91,
      totalDeposits: 2_400_000,
      cashReserves: 1_200_000,
      lendableHeadroom: 900_000,
      href: "/corporation/17?tab=bank",
    },
  ],
};

beforeEach(() => {
  showToast.mockClear();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => payload }));
});

function renderBankingHub() {
  return render(
    <NextIntlClientProvider locale="en" messages={english}>
      <BankingHubClient />
    </NextIntlClientProvider>
  );
}

describe("BankingHubClient", () => {
  it("shows exact SBA capacity and opens the selected corporate subsidy without a personal quote", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          ...payload,
          ceoCorporations: [
            {
              ...payload.ceoCorporations[0],
              pathId: "42",
              sba: { benchmark: 8, relief: 4, multiplier: 2, excludedLenders: ["related"] },
              sbaLine: { currency: "USD", available: 1234567, rate: 4.5, privateRate: 4 },
            },
          ],
          lendingBanks: [
            { ...payload.lendingBanks[0], corporationId: "related", name: "Excluded bank" },
            ...payload.lendingBanks,
          ],
        }),
      })
    );
    renderBankingHub();
    expect(await screen.findByText("1,234,567 USD")).toBeTruthy();
    expect(screen.getByText("Draw from SBA line").getAttribute("href")).toBe(
      "/corporation/42?tab=finance&sub=credit#sba-credit"
    );
    fireEvent.click(screen.getByText("Compare bank loans"));
    expect(await screen.findByText("Government SBA subsidy")).toBeTruthy();
    expect(screen.queryByText("Personal risk spread")).toBeNull();
    expect(screen.queryByText("Excluded bank", { exact: false })).toBeNull();
  });

  it("shows a payable loan instalment and its split to the currency unit", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          ...payload,
          loans: [{ ...payload.loans[0], outstanding: 12.49, termTurns: 1, ratePercent: 0 }],
        }),
      })
    );
    renderBankingHub();
    fireEvent.click(await screen.findByRole("tab", { name: "Your accounts" }));
    expect(screen.getByText("$12.49")).toBeTruthy();
    expect(screen.getByText("$12.49 P + $0.00 I")).toBeTruthy();
  });

  it("keeps bank IDs as option values without showing them in the admin picker", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...payload, isAdmin: true }) })
    );
    renderBankingHub();

    const picker = (await screen.findByLabelText("Bank to unwind")) as HTMLSelectElement;
    expect(picker.value).toBe("bank-1");
    expect(picker.options[0]?.textContent).toBe("Continental Trust (United States #17)");
    expect(picker.options[0]?.textContent).not.toContain("bank-1");
  });

  it("puts private-bank customer actions in the first screen shortcuts", async () => {
    renderBankingHub();

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Browse private banks" })).toBeTruthy()
    );

    fireEvent.click(screen.getByRole("button", { name: "Browse private banks" }));
    expect(screen.getByRole("heading", { name: "Private banks" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Deposit or borrow" }));
    expect(screen.getByRole("heading", { name: "Your accounts" })).toBeTruthy();
  });

  it("uses tabs for the commercial banking, policy, and account hierarchy", async () => {
    renderBankingHub();

    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Banking & Credit" })).toBeTruthy()
    );

    expect(screen.getByRole("tab", { name: /Private banks/ }).getAttribute("aria-selected")).toBe(
      "true"
    );
    expect(screen.getByRole("heading", { name: "Private banks" })).toBeTruthy();
    expect(screen.getByText("Continental Trust")).toBeTruthy();
    expect(screen.getByText("Player-run")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Central banks" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Deposit savings at Continental Trust" })
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Apply for a loan at Continental Trust" })
    ).toBeTruthy();
    expect(screen.getByText("Ada CEO")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Deposit savings at Continental Trust" }));
    expect(screen.getByRole("heading", { name: "Deposit with Continental Trust" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply for a loan at Continental Trust" }));
    expect(screen.getByRole("heading", { name: "Arrange private-bank credit" })).toBeTruthy();
    expect((screen.getByLabelText("Lending bank") as HTMLSelectElement).value).toBe("bank-1");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    // Hero: account balances plus the link to the player's central bank.
    expect(screen.getByText("Liquid funds")).toBeTruthy();
    expect(screen.getAllByText(/40,000/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/125,000/).length).toBeGreaterThan(0);
    const primaryLink = screen.getByRole("link", { name: /Open policy desk/ });
    expect(primaryLink.getAttribute("href")).toBe("/centralbank/usd");

    fireEvent.click(screen.getByRole("tab", { name: /Central banks/ }));
    expect(screen.getByRole("heading", { name: "Central banks" })).toBeTruthy();
    expect(screen.getByText("Bank of England")).toBeTruthy();
    expect(screen.getAllByTestId("country-flag-US").length).toBeGreaterThan(0);
    expect(screen.queryByRole("heading", { name: "Private banks" })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Your accounts" }));
    expect(screen.getByRole("heading", { name: "Your accounts" })).toBeTruthy();
    expect(screen.getByLabelText("Savings holder for USD")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Your loans" })).toBeTruthy();
    expect(screen.getByText("Acme Industrial liquid capital")).toBeTruthy();
    expect(screen.getAllByText("Continental Trust").length).toBeGreaterThan(0);
    expect(screen.queryByText(/Private-bank maximum/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Arrange private-bank loan" }));
    expect(screen.getByRole("heading", { name: "Arrange private-bank credit" })).toBeTruthy();
    expect(screen.getByText(/Private-bank maximum/)).toBeTruthy();
    expect(screen.getByText(/separate from bond issuance capacity/i)).toBeTruthy();
  });

  it("keeps the pinned action cell opaque and aligned with the row hover", async () => {
    renderBankingHub();

    const depositButton = await screen.findByRole("button", {
      name: "Deposit savings at Continental Trust",
    });
    const actionsCell = depositButton.closest("td");
    const bankRow = actionsCell?.closest("tr");
    const hoverBackground = "bg-[color-mix(in_srgb,var(--background)_40%,var(--card))]";

    expect(actionsCell?.classList.contains("bg-card")).toBe(true);
    expect(actionsCell?.classList.contains("group-hover:" + hoverBackground)).toBe(true);
    expect(bankRow?.classList.contains("hover:" + hoverBackground)).toBe(true);
    expect(actionsCell?.classList.contains("group-hover:bg-card")).toBe(false);
  });

  it("deposits from the bank table using a review modal and routes savings to that bank", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/api/character/savings/deposit") {
        return { ok: true, json: async () => ({ success: true, holderRouted: true }) };
      }
      return { ok: true, json: async () => payload };
    });
    vi.stubGlobal("fetch", fetchMock);

    renderBankingHub();
    await waitFor(() => expect(screen.getByText("Continental Trust")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Deposit savings at Continental Trust" }));
    fireEvent.change(screen.getByLabelText("Deposit amount in USD"), {
      target: { value: "500" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Deposit savings" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/character/savings/deposit",
        expect.objectContaining({
          method: "POST",
          body: expect.stringMatching(
            /^\{"currency":"USD","amount":500,"holder":"bank-1","requestId":"[^" ]+"\}$/
          ),
        })
      )
    );
  });

  it("shows domestic banks first sorted by deposit size and lets players toggle all countries", async () => {
    const domesticSortedPayload = {
      ...payload,
      privateBanks: [
        {
          ...payload.privateBanks[0],
          corporationId: "bank-us-small",
          name: "Small State Bank",
          saverApyPercent: 8.5,
          lendingRatePercent: 8.5,
          totalDeposits: 500_000,
        },
        {
          ...payload.privateBanks[0],
          corporationId: "bank-us-large",
          name: "Continental Trust",
          saverApyPercent: 4.6,
          totalDeposits: 2_400_000,
        },
        payload.privateBanks[1],
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => domesticSortedPayload })
    );

    renderBankingHub();
    await waitFor(() => expect(screen.getByText("Continental Trust")).toBeTruthy());

    // Foreign bank (Meridian Mutual, UK) is hidden by default when player is in US.
    expect(screen.queryByText("Meridian Mutual")).toBeNull();
    expect(
      screen.getByRole("button", { name: "United States (2)" }).getAttribute("aria-pressed")
    ).toBe("true");
    expect(screen.getByText("2 of 3 chartered")).toBeTruthy();

    const bankRows = () =>
      screen
        .getAllByRole("row")
        .filter(
          (row) =>
            row.textContent?.includes("Mutual") ||
            row.textContent?.includes("Trust") ||
            row.textContent?.includes("Small State Bank")
        );

    // Default sort is Deposits descending (Continental Trust $2.4M ahead of Small State Bank $500K even though Small State Bank has higher APY).
    expect(bankRows()).toHaveLength(2);
    expect(bankRows()[0].textContent).toContain("Continental Trust");
    expect(bankRows()[1].textContent).toContain("Small State Bank");
    expect(bankRows()[0].textContent).toContain("4.60%");
    expect(bankRows()[0].textContent).not.toContain("3.10%");

    // Estimated personal rate renders next to the posted base rate.
    expect(screen.getAllByText(/Est\. yours/).length).toBe(2);
    expect(screen.getByText(/Est\. yours 9\.00%/)).toBeTruthy();

    // Health column shows the published score.
    expect(screen.getAllByText("91").length).toBeGreaterThan(0);

    // Switching to All countries reveals foreign banks and keeps sorting working.
    fireEvent.click(screen.getByRole("button", { name: "All countries (3)" }));
    expect(screen.getByText("Meridian Mutual")).toBeTruthy();
    expect(bankRows()).toHaveLength(3);
    expect(bankRows()[0].textContent).toContain("Continental Trust");

    fireEvent.click(screen.getByRole("button", { name: /Savings APY/ }));
    expect(bankRows()[0].textContent).toContain("Small State Bank");

    fireEvent.click(screen.getByRole("button", { name: /Loan rate/ }));
    expect(bankRows()[0].textContent).toContain("Meridian Mutual");

    fireEvent.click(screen.getByRole("button", { name: /Health/ }));
    expect(bankRows()[0].textContent).toContain("Continental Trust");
  });

  it("shows a one-click toggle to all countries when the player's country has no private banks", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          ...payload,
          privateBanks: [payload.privateBanks[1]], // Only UK bank while player is US
        }),
      })
    );

    renderBankingHub();
    await waitFor(() =>
      expect(screen.getByText("No chartered banks in United States yet")).toBeTruthy()
    );
    expect(screen.queryByText("Meridian Mutual")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show all countries (1)" }));
    expect(screen.getByText("Meridian Mutual")).toBeTruthy();
  });

  it("lets a player withdraw from savings held at a private bank", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/api/character/savings/withdraw") {
        return {
          ok: true,
          json: async () => ({ success: true, currency: "USD", amount: 250 }),
        };
      }
      return { ok: true, json: async () => payload };
    });
    vi.stubGlobal("fetch", fetchMock);

    renderBankingHub();
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Banking & Credit" })).toBeTruthy()
    );
    fireEvent.click(screen.getByRole("tab", { name: "Your accounts" }));

    fireEvent.change(screen.getByLabelText("Withdrawal amount in USD"), {
      target: { value: "250" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Withdraw USD savings" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/character/savings/withdraw",
        expect.objectContaining({
          method: "POST",
          body: expect.stringMatching(/^\{"currency":"USD","amount":250,"requestId":"[^" ]+"\}$/),
        })
      )
    );
  });

  it.each([true, false])(
    "closes a completed deposit before a delayed refresh (holder routed=%s)",
    async (holderRouted) => {
      let reads = 0;
      let finishRefresh!: () => void;
      const pending = new Promise<void>((resolve) => {
        finishRefresh = resolve;
      });
      const fetchMock = vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/banking/hub" && ++reads > 1) await pending;
        if (url === "/api/character/savings/deposit")
          return {
            ok: true,
            json: async () => ({
              success: true,
              holderRouted,
              holderError: "Bank no longer accepts deposits",
            }),
          };
        return { ok: true, json: async () => payload };
      });
      vi.stubGlobal("fetch", fetchMock);
      renderBankingHub();
      await waitFor(() => expect(screen.getByText("Continental Trust")).toBeTruthy());
      fireEvent.click(screen.getByRole("button", { name: "Deposit savings at Continental Trust" }));
      fireEvent.change(screen.getByLabelText("Deposit amount in USD"), {
        target: { value: "500" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Deposit savings" }));
      try {
        await waitFor(() => expect(reads).toBe(2));
        await waitFor(() =>
          expect(
            screen.queryByRole("dialog", { name: "Deposit with Continental Trust" })
          ).toBeNull()
        );
        expect(
          fetchMock.mock.calls.filter(([url]) => url === "/api/character/savings/deposit")
        ).toHaveLength(1);
        expect(showToast).toHaveBeenCalledWith(
          expect.stringContaining(holderRouted ? "Deposited" : "could not route"),
          holderRouted ? "success" : "error"
        );
      } finally {
        finishRefresh();
      }
    }
  );

  it("shows a recovery message and releases the holder selector when delivery fails", async () => {
    let attempts = 0;
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/api/character/savings-holder") {
        attempts++;
        if (attempts === 1) throw new TypeError("Network request failed");
        return { ok: true, json: async () => ({ success: true }) };
      }
      return { ok: true, json: async () => payload };
    });
    vi.stubGlobal("fetch", fetchMock);
    renderBankingHub();
    await waitFor(() => expect(screen.getByRole("tab", { name: "Your accounts" })).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: "Your accounts" }));
    fireEvent.change(screen.getByLabelText("Savings holder for USD"), {
      target: { value: "centralBank" },
    });
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith(
        "Could not move savings. Check your connection and try again.",
        "error"
      )
    );
    expect((screen.getByLabelText("Savings holder for USD") as HTMLSelectElement).disabled).toBe(
      false
    );
    expect(attempts).toBe(1);
    fireEvent.change(screen.getByLabelText("Savings holder for USD"), {
      target: { value: "centralBank" },
    });
    await waitFor(() =>
      expect(showToast).toHaveBeenCalledWith("Savings holder updated", "success")
    );
    expect(attempts).toBe(2);
  });

  it("keeps private banking surfaces hidden behind the feature flag", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ ...payload, privateBankingEnabled: false }),
      })
    );

    renderBankingHub();
    await waitFor(() => expect(screen.getByText("Bank of England")).toBeTruthy());

    expect(screen.queryByRole("tab", { name: /Private banks/ })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Your accounts" })).toBeNull();
  });
});
