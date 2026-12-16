/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../messages/en/profile.json";
import type { ComponentProps } from "react";
import type { CorporationDetail } from "../CorporationPageTypes";
import SharePurchaseModal from "./SharePurchaseModal";

const fx = vi.hoisted(() => ({ rates: { USD: 1, GBP: 1 } as Record<string, number> | null }));
vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    toDisplay: (n: number) => n,
    toInternal: (n: number) => n,
    toInternalFrom: (n: number) => n,
    toLocalOf: (n: number) => n,
    inputSymbol: "$",
    formatAmount: (n: number) => String(n),
    formatPrice: (n: number) => String(n),
    formatPriceOrder: (n: number) => String(n),
    forexRates: fx.rates,
    forexSpreadStrengths: {},
    ratesLoading: false,
  }),
}));
vi.mock("@/hooks/useWorldFlags", () => ({ useWorldFlags: () => ({ euroMonetaryUnion: false }) }));

function corporation(overrides: Partial<CorporationDetail> = {}): CorporationDetail {
  return {
    _id: "target",
    name: "Target",
    type: "manufacturing",
    typeLabel: "Manufacturing",
    countryId: "US",
    currentTurn: 200,
    headquartersState: "CA",
    headquartersStateName: "California",
    liquidCapital: 0,
    liquidCurrencyCode: "USD",
    marketingBudget: 0,
    ceoSalary: 0,
    marketingStrength: 0,
    logisticsBudget: 0,
    logisticsStrength: 0,
    rdBudget: 0,
    rdScore: 0,
    marketCapitalization: 1_000_000,
    sharePrice: 1,
    totalShares: 1_000_000,
    publicFloat: 500_000,
    shareholders: [],
    dividendRate: 0,
    lastDividendChange: null,
    lastShareIssuance: null,
    ceoVacant: false,
    pendingCeoCharacterId: null,
    createdAt: "2026-01-01",
    ceoShareWindow: {
      capShares: 100_000,
      acquiredShares: 0,
      reservedShares: 0,
      remainingShares: 100_000,
      freesUpInTurns: 0,
      capPercent: 10,
      windowTurns: 120,
    },
    ...overrides,
  };
}
function setup(overrides: Partial<ComponentProps<typeof SharePurchaseModal>> = {}) {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <SharePurchaseModal
        corporation={corporation()}
        corpId="target"
        myCharacterId="ceo"
        myCashOnHand={1_000_000}
        myShares={0}
        myCorporation={null}
        myOrders={[]}
        marketOrders={[]}
        isCeo
        onClose={() => {}}
        onSuccess={() => {}}
        {...overrides}
      />
    </NextIntlClientProvider>
  );
}
function enterQuantity(value: number) {
  const input = screen.getByPlaceholderText("Quantity");
  fireEvent.change(input, { target: { value: String(value) } });
  fireEvent.blur(input);
  return (input as HTMLInputElement).value;
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  fx.rates = { USD: 1, GBP: 1 };
});

it("shows the buy quote separately from the reference price", () => {
  setup({ corporation: corporation({ sharePrice: 1, marketAskPrice: 1.0025 }) });
  expect(screen.getByText("Reference price")).toBeTruthy();

  enterQuantity(1000);
  expect(screen.getByText("Price per share")).toBeTruthy();
  expect(screen.getByText("1.0025")).toBeTruthy();
});

it("shows cents and submits the exact requested market quantity", async () => {
  const request = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(Response.json({ error: "Test request" }, { status: 400 }));
  setup({ corporation: corporation({ marketAskPrice: 10.116 }) });

  enterQuantity(5);
  expect(screen.getByText("Total cost").nextElementSibling?.textContent).toBe("50.58");
  fireEvent.click(screen.getByRole("button", { name: "Buy shares" }));

  await waitFor(() => expect(screen.getByText("Test request")).toBeTruthy());
  expect(request).toHaveBeenCalledWith(
    "/api/corporations/target/shares/buy",
    expect.objectContaining({ body: JSON.stringify({ shares: 5, buyAsCorporation: false }) })
  );
});

it.each([-5, 0, 999_999_999])(
  "keeps invalid market buy input %s and blocks submission",
  (value) => {
    setup({ isCeo: false, myCashOnHand: 500 });
    expect(enterQuantity(value)).toBe(String(value));
    expect(screen.getByRole("button", { name: "Buy shares" })).toHaveProperty("disabled", true);
    expect(screen.getByPlaceholderText("Quantity").getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByText("After purchase")).toBeNull();
  }
);

describe("holding bucket sale selection", () => {
  it("shows purchase age and caps a personal sale to the selected bucket", () => {
    setup({
      myShares: 12,
      myCorporation: { id: "other", name: "Other company", liquidCapital: 1000 },
      isCeo: true,
      corporation: corporation({
        shareholders: [
          {
            characterId: "ceo",
            name: "Synthetic holder",
            shares: 12,
            holdingTerms: {
              longTermShares: 7,
              longTermCostBasisAnchor: 14,
              shortTermLots: [{ acquiredTurn: 190, shares: 5, costBasisAnchor: 15 }],
            },
          },
          { corporationId: "other", name: "Other company", shares: 20 },
        ],
      }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Sell" }));
    expect(screen.getByRole("button", { name: /Personally\s+12 shares/ })).toBeTruthy();
    expect(screen.getByText(/7 available in selected holding/)).toBeTruthy();
    expect(screen.getByText(/Capital Gains Tax for your income group/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Short Term Holdings/ }));
    expect(screen.getByText(/Bought on turn 190.*38 turns/)).toBeTruthy();
    expect(screen.getByText(/subject to Income Tax/)).toBeTruthy();
    expect(screen.getByText(/5 available in selected holding/)).toBeTruthy();
    expect(enterQuantity(9)).toBe("9");
    expect(
      screen.getByText(/selected holding contains only 5|selected holding contains 5/i)
    ).toBeTruthy();
    expect(screen.queryByText(/Selling all.*remaining/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Long Term Holdings/ }));
    expect(enterQuantity(9)).toBe("9");
    fireEvent.click(screen.getByRole("button", { name: "Limit Order" }));
    fireEvent.click(screen.getByRole("button", { name: "Sell order" }));
    expect(screen.getByRole("button", { name: /Personally\s+12 shares/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Other company/ }));
    expect(enterQuantity(3)).toBe("3");
    expect(screen.getByText("Shares remaining after fill").parentElement?.textContent).toContain(
      "17"
    );
  });
});

describe("personal CEO market purchases", () => {
  const buyButton = () => screen.getByRole("button", { name: "Buy shares" });

  it("rejects a first purchase above the allowance even with no history", () => {
    setup();
    expect(enterQuantity(100_001)).toBe("100001");
    expect(buyButton()).toHaveProperty("disabled", true);
    expect(screen.getByText(/allows 100,000 more shares/)).toBeTruthy();
    expect(enterQuantity(100_000)).toBe("100000");
    expect(buyButton()).toHaveProperty("disabled", false);
  });
  it("shows filled and reserved shares separately and rejects orders above the remainder", () => {
    const corp = corporation();
    setup({
      corporation: corporation({
        ceoShareWindow: {
          ...corp.ceoShareWindow!,
          acquiredShares: 40_000,
          reservedShares: 35_000,
          remainingShares: 25_000,
        },
      }),
    });
    expect(screen.getByText(/35,000 reserved/)).toBeTruthy();
    expect(enterQuantity(25_001)).toBe("25001");
    expect(buyButton()).toHaveProperty("disabled", true);
  });
  it("keeps the allowance when foreign exchange rates are missing", () => {
    fx.rates = null;
    setup({ myCurrencyBalances: { GBP: 1_000_000 }, myHomeCurrency: "USD" });
    fireEvent.click(screen.getByRole("button", { name: "$0.00" }));
    fireEvent.click(screen.getByText("GBP"));
    expect(enterQuantity(200_000)).toBe("200000");
    expect(buyButton()).toHaveProperty("disabled", true);
    expect(screen.getByText(/allows 100,000 more shares/)).toBeTruthy();
  });
  it.each(["corporation", "bank"] as const)(
    "bypasses the personal cap for %s purchases",
    (mode) => {
      setup({
        myCorporation: {
          id: "buyer",
          name: "Buyer",
          liquidCapital: 1_000_000,
          liquidCurrencyCode: "USD",
          isInvestmentBank: true,
        },
      });
      fireEvent.click(screen.getByText(mode === "bank" ? "Investment bank" : "Buyer"));
      expect(enterQuantity(200_000)).toBe("200000");
    }
  );
  it.each([{ isPrivate: true }, { ceoVacant: true }])(
    "ignores a stale window for an exempt corporation: %j",
    (overrides) => {
      setup({ corporation: corporation(overrides) });
      expect(enterQuantity(200_000)).toBe("200000");
      expect(screen.queryByText(/CEO purchase limit/)).toBeNull();
    }
  );
  it("still obeys affordability and float", () => {
    setup({ myCashOnHand: 500, corporation: corporation({ publicFloat: 300 }) });
    expect(enterQuantity(200_000)).toBe("200000");
    expect(buyButton()).toHaveProperty("disabled", true);
    expect(screen.getByText(/Only 300 shares are available/)).toBeTruthy();
  });
  it("still obeys affordability below the allowance", () => {
    setup({ myCashOnHand: 500 });
    expect(enterQuantity(501)).toBe("501");
    expect(buyButton()).toHaveProperty("disabled", true);
    expect(screen.getByText(/You can afford up to 500 shares/)).toBeTruthy();
    expect(enterQuantity(500)).toBe("500");
    expect(buyButton()).toHaveProperty("disabled", false);
  });
  it("does not cap a non-CEO", () => {
    setup({ isCeo: false });
    expect(enterQuantity(200_000)).toBe("200000");
    expect(screen.queryByText(/CEO purchase limit/)).toBeNull();
  });
});

describe("at-market buy limit notices", () => {
  const noFloat = /No shares are for sale on the market right now/;
  const ceoFull = /You have reached your CEO buying limit for this window/;
  const bank = {
    id: "buyer",
    name: "Buyer",
    liquidCapital: 1_000_000,
    liquidCurrencyCode: "USD",
    isInvestmentBank: true,
  };
  function fullWindow(overrides: Partial<CorporationDetail> = {}) {
    const corp = corporation();
    return corporation({
      ceoShareWindow: { ...corp.ceoShareWindow!, reservedShares: 100_000, remainingShares: 0 },
      ...overrides,
    });
  }

  it("explains an empty float and points to a limit order", () => {
    setup({ isCeo: false, corporation: corporation({ publicFloat: 0 }) });
    expect(screen.getByText(noFloat)).toBeTruthy();
    expect(screen.queryByText(ceoFull)).toBeNull();
  });
  it("uses bank cash for the investment bank balance and affordability", () => {
    setup({
      myCorporation: { ...bank, liquidCapital: 10, bankCashReserves: 100, bankCurrency: "USD" },
    });
    fireEvent.click(screen.getByText("Investment bank"));
    expect(screen.getByText("100", { selector: "div" })).toBeTruthy();
    enterQuantity(50);
    expect(screen.getByRole("button", { name: "Buy shares" })).toHaveProperty("disabled", false);
    enterQuantity(101);
    expect(screen.getByRole("button", { name: "Buy shares" })).toHaveProperty("disabled", true);
  });
  it("does not show the empty float notice to an investment bank", () => {
    setup({ myCorporation: bank, corporation: corporation({ publicFloat: 0 }) });
    fireEvent.click(screen.getByText("Investment bank"));
    expect(screen.queryByText(noFloat)).toBeNull();
  });
  it("explains a used-up CEO window", () => {
    setup({ corporation: fullWindow() });
    expect(screen.getByText(ceoFull)).toBeTruthy();
    expect(screen.queryByText(noFloat)).toBeNull();
  });
  it("prefers the CEO notice when the float is also empty", () => {
    setup({ corporation: fullWindow({ publicFloat: 0 }) });
    expect(screen.getByText(ceoFull)).toBeTruthy();
    expect(screen.queryByText(noFloat)).toBeNull();
  });
  it("drops the CEO notice when buying for a company", () => {
    setup({ myCorporation: bank, corporation: fullWindow() });
    fireEvent.click(screen.getByText("Buyer"));
    expect(screen.queryByText(ceoFull)).toBeNull();
  });
  it("shows no notice with float and allowance left", () => {
    setup();
    expect(screen.queryByText(noFloat)).toBeNull();
    expect(screen.queryByText(ceoFull)).toBeNull();
  });
});

it.each(["-5", "1.5", "1e6", "9007199254740992"])(
  "retains and rejects invalid limit quantity %s",
  (raw) => {
    setup({ isCeo: false });
    fireEvent.click(screen.getByRole("button", { name: "Limit Order" }));
    const input = screen.getByPlaceholderText("Quantity");
    fireEvent.change(input, { target: { value: raw } });
    fireEvent.blur(input);
    expect(input).toHaveProperty("value", raw);
    expect(screen.getByText("Enter a whole number of shares greater than zero.")).toBeTruthy();
    expect(screen.queryByText(/Fills immediately:/)).toBeNull();
  }
);
