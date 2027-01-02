/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi } from "vitest";
import { render as rtlRender, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import corporations from "@/../messages/en/corporations.json";
import CeoOperationsTable from "./CeoOperationsTable";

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
    onCapacity: vi.fn().mockResolvedValue({ ok: true }),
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

describe("CeoOperationsTable: selected sites", () => {
  const plants = { ...baseCorporation, plantsMode: true } as never;
  const sites = [
    sector({ _id: "s1", stateName: "California" }),
    sector({ _id: "s2", stateName: "Texas", stateId: "TX" }),
  ] as never;

  it("counts what a pause reaches, then pauses only the checked sites", async () => {
    const capacity = { action: "mothball", eligibleCount: 1, lockedCount: 1, changedCount: 1 };
    const onCapacity = vi.fn().mockResolvedValue({ ok: true, capacity });
    renderTable({ corporation: plants, sectors: sites, onCapacity });
    expect(screen.queryByRole("button", { name: "Mothball" })).toBeNull();

    fireEvent.click(screen.getByLabelText("Select Texas Energy"));
    expect(screen.getByText("1 site selected")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change strategy" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Abandon sites" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mothball" }));
    expect(
      await screen.findByText("1 site for sale or still being financed stays as it is.", {
        exact: false,
      })
    ).toBeTruthy();
    expect(onCapacity).toHaveBeenCalledWith(["s2"], "mothball", true);

    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("Mothballed 1 site")).toBeTruthy();
    expect(onCapacity).toHaveBeenLastCalledWith(["s2"], "mothball", false);
  });

  it("says so when none of the checked sites can be restarted", async () => {
    const capacity = { action: "reactivate", eligibleCount: 0, lockedCount: 0, changedCount: 0 };
    const onCapacity = vi.fn().mockResolvedValue({ ok: true, capacity });
    renderTable({ corporation: plants, sectors: sites, onCapacity });
    fireEvent.click(screen.getByLabelText("Select Texas Energy"));
    fireEvent.click(screen.getByRole("button", { name: "Reactivate" }));
    expect(await screen.findByText("None of these sites is paused.")).toBeTruthy();
    expect(onCapacity).toHaveBeenCalledTimes(1);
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
      target: { value: "5" },
    });
    await waitFor(() => expect(onSetPricing).toHaveBeenCalledWith("s1", 5));
  });

  it("shows a target the menu does not list, and what a supplier is worth", () => {
    renderTable({ sectors: [sector({ pricingPosture: 0.07, companyWorth: 2400 })] as never });
    const menu = screen.getByLabelText("Pricing, California Energy") as HTMLSelectElement;
    expect(menu.value).toBe("7");
    expect(document.body.textContent).toContain("to the company");
  });

  it("shows the error from a rejected lever", async () => {
    renderTable({ onSetWage: vi.fn().mockResolvedValue({ ok: false, error: "Union floor" }) });
    const input = screen.getByLabelText("Wage level, California Energy");
    fireEvent.change(input, { target: { value: "0.9" } });
    fireEvent.blur(input);
    expect(await screen.findByText("Union floor")).toBeTruthy();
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
