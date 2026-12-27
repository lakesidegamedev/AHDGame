/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi } from "vitest";
import { render as rtlRender, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import corporations from "@/../messages/en/corporations.json";
import CeoOperationsTable from "./CeoOperationsTable";

// The bulk wage control reads its copy through next-intl.
const render = (ui: React.ReactElement) =>
  rtlRender(
    <NextIntlClientProvider locale="en" messages={corporations}>
      {ui}
    </NextIntlClientProvider>
  );

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({ formatAmount: (n: number) => `$${n}`, toInternalFrom: (n: number) => n }),
}));
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("next/image", () => ({ default: () => null }));

const baseCorporation = {
  _id: "c1",
  countryId: "US",
  liquidCurrencyCode: "USD",
  labourEnabled: true,
};
const corporation = baseCorporation as never;

function sector(overrides: Record<string, unknown> = {}) {
  return {
    _id: "s1",
    stateId: "CA",
    stateName: "California",
    countryId: "US",
    sectorType: "energy",
    sectorLabel: "Energy",
    revenue: 1000,
    financialRevenue: 1000,
    profit: 100,
    workers: 10,
    effectiveProfitMargin: 10,
    targetGrowthRate: 4,
    currentGrowthRate: 4,
    currentGrowthCost: 50,
    productionPolicy: 0,
    productionPolicyLevel: 0,
    pricingPosture: null,
    wageLevel: 1,
    ...overrides,
  };
}

function renderTable(props: Partial<Parameters<typeof CeoOperationsTable>[0]> = {}) {
  const handlers = {
    onSavePolicy: vi.fn().mockResolvedValue({ ok: true }),
    onSetPricing: vi.fn().mockResolvedValue({ ok: true }),
    onSetWage: vi.fn().mockResolvedValue({ ok: true }),
    onBulkOperations: vi.fn().mockResolvedValue({ ok: true, matchedCount: 1 }),
    onSectorGrowth: vi.fn().mockResolvedValue({ ok: true }),
  };
  render(
    <CeoOperationsTable
      corporation={corporation}
      sectors={[sector()] as never}
      corpId="c1"
      {...handlers}
      {...props}
    />
  );
  return { ...handlers, ...props };
}

function openBulkBar() {
  const toggle = screen.queryByRole("button", { name: "Bulk edit" });
  if (toggle) fireEvent.click(toggle);
}

function bulkBar() {
  return screen.getByLabelText("Bulk action").closest("div")!.parentElement!;
}

describe("CeoOperationsTable: streamlined bulk bar", () => {
  it("hides bulk bar until Bulk edit is opened or a row is selected", () => {
    renderTable();
    expect(screen.queryByLabelText("Bulk action")).toBeNull();
    openBulkBar();
    expect(screen.getByLabelText("Bulk action")).toBeTruthy();
  });

  it("bulk growth previews, then applies on confirm, for the chosen sector group", async () => {
    const onBulkOperations = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        matchedCount: 1,
        growth: {
          targetGrowthRate: 8,
          projectedTotalCostPerTurn: 2400,
          currentTotalCostPerTurn: 1200,
          costDeltaPerTurn: 1200,
        },
      })
      .mockResolvedValueOnce({ ok: true, matchedCount: 1 });
    renderTable({ onBulkOperations });

    openBulkBar();
    fireEvent.change(screen.getByLabelText("Bulk scope"), { target: { value: "US::energy" } });
    fireEvent.change(screen.getByLabelText("Bulk action"), { target: { value: "growth" } });
    fireEvent.change(screen.getByLabelText("Bulk growth target"), { target: { value: "8" } });
    fireEvent.click(within(bulkBar()).getByText("Set growth"));
    await waitFor(() =>
      expect(onBulkOperations).toHaveBeenCalledWith("US", "energy", {
        targetGrowthRate: 8,
        preview: true,
      })
    );

    expect(await screen.findByText(/about \$100\/turn once ramped, now \$50/)).toBeTruthy();
    fireEvent.click(screen.getByText("Confirm"));
    await waitFor(() =>
      expect(onBulkOperations).toHaveBeenLastCalledWith("US", "energy", { targetGrowthRate: 8 })
    );
  });

  it("bulk output applies directly to every sector in the country by default", async () => {
    const { onBulkOperations } = renderTable();
    openBulkBar();
    fireEvent.change(screen.getByLabelText("Bulk action"), { target: { value: "output" } });
    fireEvent.change(screen.getByLabelText("Bulk output target"), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: /Set output/ }));
    await waitFor(() =>
      expect(onBulkOperations).toHaveBeenCalledWith("US", null, { productionPolicy: 12 })
    );
    expect(await screen.findByText("Output target +12% on 1 sectors")).toBeTruthy();
  });

  it("bulk market price is one menu that applies directly, with no preview", async () => {
    const { onBulkOperations } = renderTable();
    openBulkBar();
    const menu = screen.getByLabelText("Bulk market price");
    expect(
      within(menu)
        .getAllByRole("option")
        .map((o) => (o as HTMLOptionElement).value)
    ).toEqual(["auto", "-0.2", "-0.1", "-0.05", "0", "0.05", "0.1", "0.2"]);
    expect(within(bulkBar()).queryByRole("button", { name: "-10%" })).toBeNull();

    fireEvent.change(menu, { target: { value: "-0.1" } });
    fireEvent.click(screen.getByRole("button", { name: /Set price/ }));
    await waitFor(() =>
      expect(onBulkOperations).toHaveBeenCalledWith("US", null, { pricingPosture: -0.1 })
    );
    expect(await screen.findByText("Market price -10% on 1 sectors")).toBeTruthy();
    expect(screen.queryByText("Confirm")).toBeNull();

    fireEvent.change(menu, { target: { value: "auto" } });
    fireEvent.click(screen.getByRole("button", { name: /Set price/ }));
    await waitFor(() =>
      expect(onBulkOperations).toHaveBeenLastCalledWith("US", null, { pricingPosture: null })
    );
  });

  it("targets explicit checked rows via sectorIds for bulk actions", async () => {
    const onBulkOperations = vi.fn().mockResolvedValue({ ok: true, matchedCount: 1 });
    renderTable({
      onBulkOperations,
      sectors: [
        sector({ _id: "s1", stateName: "California" }),
        sector({ _id: "s2", stateName: "Texas", stateId: "TX" }),
      ] as never,
    });

    fireEvent.click(screen.getByLabelText("Select Texas Energy"));
    expect(screen.getByText("Target: 1 selected")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Clear/ })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Change strategy" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Abandon sites" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Bulk market price"), { target: { value: "0.05" } });
    fireEvent.click(screen.getByRole("button", { name: "Set price (1)" }));

    await waitFor(() =>
      expect(onBulkOperations).toHaveBeenCalledWith(null, null, {
        sectorIds: ["s2"],
        pricingPosture: 0.05,
      })
    );
  });

  it("offers a scope per country when the corporation spans several", () => {
    render(
      <CeoOperationsTable
        corporation={corporation}
        sectors={
          [
            sector(),
            sector({
              _id: "s2",
              stateId: "DB",
              stateName: "Dongbei",
              countryId: "CN",
              sectorType: "technology",
              sectorLabel: "Technology",
            }),
          ] as never
        }
        corpId="c1"
        onSavePolicy={vi.fn()}
        onSetPricing={vi.fn()}
        onSetWage={vi.fn()}
        onBulkOperations={vi.fn()}
        onSectorGrowth={vi.fn()}
      />
    );
    openBulkBar();
    const options = within(screen.getByLabelText("Bulk scope"))
      .getAllByRole("option")
      .map((o) => (o as HTMLOptionElement).value);
    expect(options).toEqual(["US::*", "US::energy", "CN::*", "CN::technology"]);
  });
});

describe("CeoOperationsTable: per-sector levers & compact plants", () => {
  it("renders compact Plants and non-red 100% internal Run / placed readings", () => {
    renderTable({
      corporation: { ...baseCorporation, plantsMode: true } as never,
      sectors: [
        sector({
          _id: "s-int",
          stateName: "Montana",
          sectorType: "agriculture",
          sectorLabel: "Agriculture",
          plantCount: 13850,
          capacityUnits: 1385000,
          producedUnits: 1385000,
          fillRate: 0,
          fillRateBand: "low",
          ownSiteShare: 1,
        }),
      ] as never,
    });
    expect(screen.getByText("13,850")).toBeTruthy();
    expect(screen.getByText("100% int")).toBeTruthy();
    expect(screen.queryByText("Sold 0%")).toBeNull();
    expect(screen.getByRole("link", { name: "Build" })).toBeTruthy();
  });

  it("commits an output target on Enter", async () => {
    const { onSavePolicy } = renderTable();
    const input = screen.getByLabelText("Output target, California Energy");
    fireEvent.change(input, { target: { value: "5" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.blur(input);
    await waitFor(() => expect(onSavePolicy).toHaveBeenCalledWith("s1", 5));
    expect(await screen.findByText("Output target +5%")).toBeTruthy();
  });

  it("clamps an out-of-range output target to ±25", async () => {
    const { onSavePolicy } = renderTable();
    const input = screen.getByLabelText("Output target, California Energy");
    fireEvent.change(input, { target: { value: "90" } });
    fireEvent.blur(input);
    await waitFor(() => expect(onSavePolicy).toHaveBeenCalledWith("s1", 25));
  });

  it("sets pricing for one sector from its row", async () => {
    const { onSetPricing } = renderTable();
    fireEvent.change(screen.getByLabelText("Pricing, California Energy"), {
      target: { value: "0.05" },
    });
    await waitFor(() => expect(onSetPricing).toHaveBeenCalledWith("s1", 0.05));
  });

  it("shows the error from a rejected lever", async () => {
    renderTable({ onSetWage: vi.fn().mockResolvedValue({ ok: false, error: "Union floor" }) });
    const input = screen.getByLabelText("Wage level, California Energy");
    fireEvent.change(input, { target: { value: "0.9" } });
    fireEvent.blur(input);
    expect(await screen.findByText("Union floor")).toBeTruthy();
  });

  it("keeps bulk market price available when the payload has no per-sector pricing data", () => {
    render(
      <CeoOperationsTable
        corporation={corporation}
        sectors={[sector({ pricingPosture: undefined, wageLevel: undefined })] as never}
        corpId="c1"
        onSavePolicy={vi.fn()}
        onSetPricing={vi.fn()}
        onSetWage={vi.fn()}
        onBulkOperations={vi.fn()}
        onSectorGrowth={vi.fn()}
      />
    );
    expect(screen.queryByLabelText("Pricing, California Energy")).toBeNull();
    openBulkBar();
    expect(screen.getByLabelText("Bulk market price")).toBeTruthy();
  });

  it("previews a sector's growth target, then applies it on confirm", async () => {
    const onSectorGrowth = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        projectedCostPerTurn: 4800,
        currentCostPerTurn: 1200,
        costDeltaPerTurn: 3600,
      })
      .mockResolvedValueOnce({ ok: true });
    renderTable({ onSectorGrowth });
    const row = screen.getByLabelText("Growth target, California Energy").closest("tr")!;
    fireEvent.change(screen.getByLabelText("Growth target, California Energy"), {
      target: { value: "6" },
    });
    fireEvent.click(within(row).getByText("Set growth"));
    await waitFor(() =>
      expect(onSectorGrowth).toHaveBeenCalledWith(
        "s1",
        6,
        expect.objectContaining({ preview: true })
      )
    );
    expect(
      await screen.findByText(/about \$200\/turn once ramped, now \$50\/turn \(\+\$150\)/)
    ).toBeTruthy();
    fireEvent.click(screen.getByText("Confirm"));
    await waitFor(() => expect(onSectorGrowth).toHaveBeenLastCalledWith("s1", 6));
  });
  it("shows the Margin column when sorting by margin", () => {
    renderTable();
    const marginHeader = () =>
      screen.getByRole("button", { name: /Margin/ }).closest("th") as HTMLElement;
    expect(marginHeader().className).toContain("hidden");
    fireEvent.click(screen.getByRole("button", { name: /Margin/ }));
    expect(marginHeader().className).not.toContain("hidden");
    const marginCell = screen
      .getAllByRole("cell")
      .find((cell) => cell.textContent?.includes("10.0%"));
    expect(marginCell?.className).not.toContain("hidden");
  });
});
