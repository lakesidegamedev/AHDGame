/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BondListing } from "../types";
import { countBonds, selectBondPage, type BondListingQuery } from "@/lib/bonds/listing";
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

const INITIAL_QUERY: BondListingQuery = {
  type: "corporate",
  showDefaulted: false,
  availableOnly: false,
  search: "",
  sort: "yield",
  sortDir: "desc",
  page: 1,
  pageSize: 10,
};

/** Stands in for BondsPanel: the route filters and pages, the table renders. */
function Harness({
  bonds,
  totalOutstanding,
  onTradeSuccess,
}: {
  bonds: BondListing[];
  totalOutstanding?: number;
  onTradeSuccess?: () => void;
}) {
  const [query, setQuery] = useState<BondListingQuery>(INITIAL_QUERY);
  const update = (next: Partial<BondListingQuery>) =>
    setQuery((current) => ({ ...current, ...next, page: next.page ?? 1 }));
  const page = selectBondPage(bonds, query);
  return (
    <BondTable
      bonds={page.bonds}
      totalOutstanding={totalOutstanding}
      counts={countBonds(bonds)}
      pagination={{
        page: page.page,
        pageSize: page.pageSize,
        totalCount: page.totalCount,
        totalPages: page.totalPages,
        sortField: query.sort,
        sortDir: query.sortDir,
        search: query.search,
        type: query.type,
        showDefaulted: query.showDefaulted,
        availableOnly: query.availableOnly,
        onPageChange: (next) => setQuery((current) => ({ ...current, page: next })),
        onSortChange: (sort, sortDir) => update({ sort, sortDir }),
        onSearchChange: (search) => update({ search }),
        onTypeChange: (type) => update({ type }),
        onShowDefaultedChange: (showDefaulted) => update({ showDefaulted }),
        onAvailableOnlyChange: (availableOnly) => update({ availableOnly }),
      }}
      onTradeSuccess={onTradeSuccess}
    />
  );
}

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

    render(<Harness bonds={bonds} totalOutstanding={2_000_000} />);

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

    render(<Harness bonds={bonds} onTradeSuccess={onTradeSuccess} />);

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

  it("keeps a six-figure yield from widening the row past a phone screen", () => {
    render(
      <Harness
        bonds={[
          bondRow({ _id: "s-deep", corporationName: "Deep Discount", yieldToMaturity: 91476.2 }),
        ]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Sovereign (1)" }));
    expect(screen.getByText(">9,999%")).toBeTruthy();
    expect(screen.queryByText("91,476.20%")).toBeNull();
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

  it("shows the currently sorted column on narrow screens", () => {
    const bonds = [bondRow({ _id: "sov-1", corporationName: "Greece" })];
    render(<Harness bonds={bonds} />);

    const header = (label: string) =>
      screen.getAllByRole("columnheader").find((th) => th.textContent?.includes(label));

    expect(header("Maturity")?.className).toContain("hidden");
    fireEvent.click(screen.getByRole("button", { name: /Maturity/ }));
    expect(header("Maturity")?.className).not.toContain("hidden");

    fireEvent.click(screen.getByRole("button", { name: "Available" }));
    expect(header("Available")?.className).not.toContain("hidden");

    fireEvent.click(screen.getByRole("button", { name: /Holders/ }));
    expect(header("Holders")?.className).not.toContain("hidden");
  });
});
