/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BondListing } from "../types";
import { BondTable } from "./BondTable";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (n: number) => `$${n}`,
    formatPrice: (n: number) => `$${n}`,
    toInternalFrom: (n: number) => n,
  }),
}));

vi.mock("@/contexts/RegisteredCountriesContext", () => ({
  useActivePreset: () => "modern",
}));

vi.mock("@/app/bond/[id]/components/BondTradeModal", () => ({
  BondTradeModal: ({
    bond,
    initialSide,
    onClose,
    onSuccess,
  }: {
    bond: { corporationName: string; maturityLabel: string };
    initialSide?: string;
    onClose: () => void;
    onSuccess: () => void;
  }) => (
    <div data-testid="bond-trade-modal">
      <span>
        {initialSide}:{bond.corporationName}:{bond.maturityLabel}
      </span>
      <button type="button" onClick={onSuccess}>
        Confirm Mock Trade
      </button>
      <button type="button" onClick={onClose}>
        Close Mock Modal
      </button>
    </div>
  ),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function bondRow(
  over: Partial<BondListing> & Pick<BondListing, "_id" | "corporationName">
): BondListing {
  return {
    issuerType: "sovereign",
    countryId: "US",
    currencyCode: "USD",
    corporationId: "corp-1",
    pricePerUnit: 100,
    couponRate: 5,
    maturityLabel: "10 Year",
    maturityTurns: 480,
    turnsRemaining: 120,
    marketPrice: 1,
    totalIssued: 1_000_000,
    publicFloat: 500,
    totalUnits: 1000,
    totalUnitsHeld: 500,
    defaulted: false,
    holders: 3,
    yieldToMaturity: 5.5,
    sovereignRisk: { creditRating: "AAA", crisisState: "normal", lastDefaultTurn: null },
    ...over,
  };
}

describe("BondTable server paging", () => {
  it("renders the supplied page and hands the controls to the panel", () => {
    const onTypeChange = vi.fn();
    const onPageChange = vi.fn();
    const onSortChange = vi.fn();
    render(
      <BondTable
        bonds={[bondRow({ _id: "page-row", corporationName: "Greece" })]}
        serverPagination={{
          page: 1,
          pageSize: 10,
          totalCount: 120,
          totalPages: 12,
          counts: {
            corpActive: 90,
            corpDefaulted: 0,
            sovActive: 120,
            sovDefaulted: 1,
            totalActive: 210,
            totalDefaulted: 1,
          },
          typeFilter: "sovereign",
          includeDefaulted: false,
          availableOnly: false,
          search: "",
          sortField: "yield",
          sortDir: "desc",
          onPageChange,
          onTypeChange,
          onToggleAvailableOnly: vi.fn(),
          onToggleDefaulted: vi.fn(),
          onSearchChange: vi.fn(),
          onSortChange,
        }}
      />
    );

    expect(screen.getByText("Greece")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sovereign (120)" })).toBeTruthy();
    expect(screen.getByText(/Page 1 \/ 12/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Corporate (90)" }));
    expect(onTypeChange).toHaveBeenCalledWith("corporate");

    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(onPageChange).toHaveBeenCalledWith(2);

    fireEvent.click(screen.getByRole("button", { name: /Holders/ }));
    expect(onSortChange).toHaveBeenCalledWith("holders", "desc");
  });
});

describe("BondTable", () => {
  it("hides defaulted bonds by default and reveals them when Show defaulted is toggled", () => {
    const bonds: BondListing[] = [
      bondRow({ _id: "s-active", corporationName: "Greece", yieldToMaturity: 6.2 }),
      bondRow({
        _id: "s-default",
        corporationName: "Japan",
        defaulted: true,
        yieldToMaturity: 91449.6,
      }),
    ];

    render(<BondTable bonds={bonds} totalOutstanding={2_000_000} />);

    fireEvent.click(screen.getByRole("button", { name: "Sovereign (1)" }));
    expect(screen.getByText("Greece")).toBeTruthy();
    expect(screen.queryByText("Japan")).toBeNull();
    expect(screen.getByText(/1 active issue · 1 defaulted hidden/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show defaulted (1)" }));
    expect(screen.getByText("Japan")).toBeTruthy();
    expect(screen.getByText("Greece")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sovereign (2)" })).toBeTruthy();
  });

  it("opens the inline trade modal from Buy without resetting pagination and calls onTradeSuccess", async () => {
    const bonds: BondListing[] = Array.from({ length: 12 }, (_, idx) =>
      bondRow({
        _id: `sov-${idx + 1}`,
        corporationName: `Issuer ${idx + 1}`,
        yieldToMaturity: 20 - idx,
      })
    );

    const onTradeSuccess = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          bond: {
            _id: "sov-11",
            corporationName: "Issuer 11",
            maturityLabel: "10 Year",
          },
          user: {
            myCharacterId: "char-1",
            autoConvertEnabled: true,
          },
        }),
      }))
    );

    render(<BondTable bonds={bonds} onTradeSuccess={onTradeSuccess} />);

    fireEvent.click(screen.getByRole("button", { name: "Sovereign (12)" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Page 2 / 2")).toBeTruthy();
    expect(screen.getByText("Issuer 11")).toBeTruthy();

    fireEvent.click(screen.getAllByRole("button", { name: "Buy" })[0]);

    const modal = await screen.findByTestId("bond-trade-modal");
    expect(modal.textContent).toContain("buy:Issuer 11:10 Year");

    fireEvent.click(screen.getByRole("button", { name: "Confirm Mock Trade" }));

    await waitFor(() => expect(onTradeSuccess).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("bond-trade-modal")).toBeNull();
    expect(screen.getByText("Page 2 / 2")).toBeTruthy();
    expect(screen.getByText("Order completed for Issuer 11 (Series 10 Year).")).toBeTruthy();
  });

  it("positions the sr-only Action column header relatively so it stays clipped in the table scroller", () => {
    render(
      <BondTable
        bonds={[bondRow({ _id: "b1", corporationName: "Acme Corp", issuerType: "corporation" })]}
      />
    );
    const sr = screen.getByText("Action", { selector: "th .sr-only" });
    expect(sr.closest("th")?.className.split(" ")).toContain("relative");
  });
});
