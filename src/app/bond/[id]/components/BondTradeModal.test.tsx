/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BondTradeModal } from "./BondTradeModal";
import type { BondDetail, BondUserContext } from "./bondTypes";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (n: number) => String(n),
    formatPrice: (n: number) => String(n),
    formatFull: (n: number) => String(n),
    forexRates: { CAD: 1 },
    forexSpreadStrengths: undefined,
    ratesLoading: false,
    toInternalFrom: (n: number) => n,
  }),
}));

vi.mock("@/hooks/useWorldFlags", () => ({
  useWorldFlags: () => ({ euroMonetaryUnion: undefined }),
}));

vi.mock("@/lib/characterStatsSync", () => ({ requestCharacterStatsRefetch: vi.fn() }));

vi.mock("@/lib/observability/actionBreadcrumb", () => ({ trackAction: vi.fn() }));

function makeBond(overrides: Partial<BondDetail> = {}): BondDetail {
  return {
    _id: "6b114f2f0ee304cd1ab888ef",
    issuerType: "corporation",
    countryId: "CA",
    currencyCode: "CAD",
    corporationId: "6b114a9c0ee304cd1ab888b5",
    corporationName: "Cats & Dogs",
    faceValue: 1_000,
    pricePerUnit: 100,
    bidPricePerUnit: 98,
    askPricePerUnit: 100,
    couponRate: 2.5,
    maturityTurns: 48,
    maturityLabel: "4 years",
    issuedAtTurn: 600,
    maturityTurn: 648,
    turnsRemaining: 48,
    turnsElapsed: 0,
    marketPrice: 0.1,
    totalIssued: 1_000,
    totalUnits: 1_000,
    publicFloat: 500,
    heldUnits: 0,
    publicFloatPercentage: 50,
    defaulted: false,
    defaultedAtTurn: null,
    matured: false,
    annualCouponPerUnit: 25,
    perTurnCoupon: 0.5,
    totalInterestPaid: 0,
    currentTurn: 648,
    yieldToMaturity: 2.5,
    ...overrides,
  };
}

function makeUserContext(overrides: Partial<BondUserContext> = {}): BondUserContext {
  return {
    isCeo: true,
    myCharacterId: "6b114a9c0ee304cd1ab888b5",
    myCashOnHand: 1_000_000,
    myBondUnits: 0,
    myCorporation: null,
    investmentBank: {
      id: "6b114f2f0ee304cd1ab888ef",
      name: "Red Star",
      liquidCapital: 1_000_000,
      liquidCapitalLocal: 1_000_000,
      liquidCurrencyCode: "CAD",
      bondUnits: 0,
    },
    currencyBalances: { personal: { CAD: 1_000_000 } },
    homeCurrency: "CAD",
    autoConvertEnabled: true,
    ...overrides,
  };
}

function show(account: "Personally" | "Investment bank", userContext = makeUserContext()) {
  render(
    <BondTradeModal
      bond={makeBond()}
      bondId="6b114f2f0ee304cd1ab888ef"
      userContext={userContext}
      onClose={() => {}}
      onSuccess={() => {}}
    />
  );
  fireEvent.click(screen.getByRole("button", { name: new RegExp(account) }));
}

function unitsInput() {
  return screen.getByLabelText("Units to buy") as HTMLInputElement;
}

describe("BondTradeModal public float limit", () => {
  afterEach(cleanup);

  it("shows the available float and clamps an investment bank buy to it", () => {
    show("Investment bank");
    expect(screen.getByText("500 in float")).toBeTruthy();

    fireEvent.change(unitsInput(), { target: { value: "900" } });
    fireEvent.blur(unitsInput());

    expect(unitsInput().value).toBe("500");
  });

  it("blocks an investment bank buy above the float", () => {
    show("Investment bank");

    fireEvent.change(unitsInput(), { target: { value: "900" } });

    expect(screen.getByText("Only 500 units available in float.")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Buy 900 Units" }) as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it("keeps the character buy limited to the float", () => {
    show("Personally");

    fireEvent.change(unitsInput(), { target: { value: "900" } });

    expect(screen.getByText("Only 500 units available in float.")).toBeTruthy();
    fireEvent.blur(unitsInput());
    expect(unitsInput().value).toBe("500");
  });
});
