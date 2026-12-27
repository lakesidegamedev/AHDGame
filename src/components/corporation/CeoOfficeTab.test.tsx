/**
 * @vitest-environment happy-dom
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import CeoOfficeTab from "./CeoOfficeTab";
import type { CorporationDetail, Financials } from "./CorporationPageTypes";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (n: number) => `$${Math.round(n)}`,
    formatFull: (n: number) => `$${n}`,
    formatPrice: (n: number) => `$${n}`,
    formatPriceOrder: (n: number) => `$${n}`,
    formatAmountChip: (n: number) => `$${n}`,
    formatListingPrice: (n: number) => `$${n}`,
    toInternalFrom: (n: number) => n,
  }),
}));
vi.mock("@/components/time/GameMonthTime", () => ({ GameMonthTime: () => null }));
vi.mock("./groups/GroupSupplyOffice", () => ({
  GroupSupplyOffice: () => <div data-testid="group-supply-office" />,
}));
vi.mock("./InternalSupplyPanel", () => ({
  default: () => <div data-testid="internal-supply-policy" />,
}));
vi.mock("./ceo/CeoSupplyContractsPanel", () => ({
  default: () => <div data-testid="supply-contracts" />,
}));
vi.mock("./AutopilotCard", () => ({
  AutopilotCard: () => <div data-testid="autopilot-card" />,
}));
vi.mock("./IndustrialRelationsSection", () => ({
  default: () => <div data-testid="industrial-relations" />,
}));
vi.mock("./ceo/CeoGovernancePanel", () => ({
  default: () => <div data-testid="ceo-governance" />,
}));
vi.mock("./ceo/CeoOperationsTable", () => ({
  default: () => <div data-testid="ceo-operations" />,
}));

function makeCorp(overrides: Partial<CorporationDetail> = {}): CorporationDetail {
  return {
    _id: "c1",
    countryId: "US",
    liquidCurrencyCode: "USD",
    liquidCapital: 100_000,
    marketingBudget: 240,
    logisticsBudget: 0,
    rdBudget: 0,
    ceoSalary: 0,
    marketingStrength: 0,
    logisticsStrength: 0,
    rdScore: 0,
    secondaryType: null,
    type: "retail",
    isPrivate: false,
    countryOwnerId: undefined,
    dividendRate: 5,
    totalShares: 1_000_000,
    canManageAcquisitions: true,
    supplyAgreementsEnabled: true,
    shareBuybackMode: "instant",
    escrowFundingPerTurn: 0,
    shareEscrowBalance: 0,
    operatingReserveBalance: 0,
    operatingReserveFundingPerTurn: 0,
    ...overrides,
  } as CorporationDetail;
}

const financials = {
  totalRevenue: 100_000,
  maintenanceCosts: 0,
  laborCosts: 0,
  growthCosts: 0,
  marketingCosts: 240,
  logisticsCosts: 0,
  rdCosts: 0,
  ceoSalaryCost: 0,
  pensionContributionCost: 0,
  pensionTopUpCost: 0,
  pensionSchemesInDeficit: 0,
  regulatoryBurden: 0,
  operatingCosts: 240,
  operatingIncome: 99_760,
  federalTax: 0,
  stateTax: 0,
  federalTaxByCountry: {},
  bondInterestCost: 0,
  bondCouponIncome: 0,
  governmentBondSubsidy: 0,
  imfFacilityInterestPaidDaily: 0,
  imfFacilityInterestReceivedDaily: 0,
  dividendIncomeReceived: 0,
  income: 99_760,
  effectiveDividendRate: 5,
} as Financials;

describe("CeoOfficeTab: sub-tabs, decoupled saves, and state resync", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (String(url).includes("/board")) {
          return { ok: true, json: async () => ({ boardChairSeat: null, board: [] }) };
        }
        return { ok: true, json: async () => ({ success: true }) };
      })
    );
  });

  it("renders only Desk on ceo, collapsed Policy rows on ceo-policies, and categorized Corporate Actions on ceo-actions", () => {
    const props = {
      corporation: makeCorp(),
      financials,
      sectors: [],
      corpId: "c1",
      currentTurn: 10,
      onRefresh: vi.fn(),
      myCashOnHand: 0,
    };

    const { rerender } = render(<CeoOfficeTab {...props} activeSection="ceo" />);
    expect(screen.getByTestId("ceo-operations")).toBeTruthy();
    expect(screen.queryByTestId("ceo-governance")).toBeNull();
    expect(screen.queryByTestId("supply-contracts")).toBeNull();

    rerender(<CeoOfficeTab {...props} activeSection="ceo-policies" />);
    // Every policy row starts collapsed so the table stays scannable.
    expect(screen.getByText("Internal supply")).toBeTruthy();
    expect(screen.getByText("Direct supply contracts")).toBeTruthy();
    expect(screen.getByText("Operating reserve")).toBeTruthy();
    expect(screen.getByText("Buyback escrow")).toBeTruthy();
    expect(screen.getByText("Industrial relations")).toBeTruthy();
    expect(screen.queryByTestId("internal-supply-policy")).toBeNull();
    expect(screen.queryByTestId("ceo-operations")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Edit: Internal supply" }));
    expect(screen.getByTestId("internal-supply-policy")).toBeTruthy();

    rerender(
      <CeoOfficeTab
        {...props}
        activeSection="ceo-actions"
        treasuryExtras={<div data-testid="treasury-extras" />}
      />
    );
    expect(screen.getByText("Equity & capital")).toBeTruthy();
    expect(screen.getByText("Stock split / Reverse split")).toBeTruthy();
    expect(screen.getByText("M&A & structure")).toBeTruthy();
    expect(screen.getByText("Mergers & acquisitions")).toBeTruthy();
    expect(screen.getByText("Name, logo, banner & industry focus")).toBeTruthy();
    expect(screen.getByTestId("treasury-extras")).toBeTruthy();
    expect(screen.getByTestId("ceo-governance")).toBeTruthy();
    expect(screen.queryByTestId("ceo-operations")).toBeNull();
  });

  it("posts only budget fields when saving budgets and shows inline feedback", async () => {
    render(
      <CeoOfficeTab
        activeSection="ceo"
        corporation={makeCorp()}
        financials={financials}
        sectors={[]}
        corpId="c1"
        currentTurn={10}
        onRefresh={vi.fn()}
        myCashOnHand={0}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Save budgets" }));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "/api/corporations/c1/settings",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            marketingBudget: 240,
            logisticsBudget: 0,
            rdBudget: 0,
          }),
        })
      )
    );
    expect(await screen.findByText("Budgets saved.")).toBeTruthy();
  });

  it("posts only buyback fields when saving buyback settings", async () => {
    render(
      <CeoOfficeTab
        activeSection="ceo-policies"
        corporation={makeCorp()}
        financials={financials}
        sectors={[]}
        corpId="c1"
        currentTurn={10}
        onRefresh={vi.fn()}
        myCashOnHand={0}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit: Buyback escrow" }));
    fireEvent.click(screen.getByRole("radio", { name: "Escrow" }));
    fireEvent.click(screen.getByRole("button", { name: "Save buyback settings" }));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "/api/corporations/c1/settings",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            shareBuybackMode: "escrow",
            escrowFundingPerTurn: 0,
          }),
        })
      )
    );
    expect(await screen.findByText("Buyback settings saved.")).toBeTruthy();
  });

  it("resyncs clean budget fields when corporation props refresh without clobbering dirty drafts", () => {
    const props = {
      activeSection: "ceo" as const,
      financials,
      sectors: [],
      corpId: "c1",
      currentTurn: 10,
      onRefresh: vi.fn(),
      myCashOnHand: 0,
    };
    const { rerender } = render(<CeoOfficeTab {...props} corporation={makeCorp()} />);
    const marketing = screen.getByLabelText("Marketing budget /turn") as HTMLInputElement;
    const logistics = screen.getByLabelText("Logistics budget /turn") as HTMLInputElement;

    // Dirty logistics draft: 50/turn = 1200/day.
    fireEvent.focus(logistics);
    fireEvent.change(logistics, { target: { value: "50" } });
    fireEvent.blur(logistics);

    // Server updates both marketing (240 -> 480) and logistics (0 -> 960).
    rerender(
      <CeoOfficeTab
        {...props}
        corporation={makeCorp({ marketingBudget: 480, logisticsBudget: 960 })}
      />
    );

    expect(marketing.value).toBe("20"); // 480/24 synced because it was clean
    expect(logistics.value).toBe("50"); // kept user's dirty draft
  });
});
